/**
 * Data export (spec 078 T130, research R31).
 *
 * An export is an asynchronous job producing ONE archive in the object
 * store. A WORKSPACE export walks the workspace's models — the same
 * traversal the workspace-duplication cloners use (roles → members → teams
 * → projects(+sections/tasks/checklist) → tables → pages → cross-links,
 * plus the other cloner families: processes, forms, apps, calendars,
 * custom-fields, tags, workflows, whiteboards) — writing one JSON file per
 * model, each page additionally as Markdown (renderPageAsMarkdown), and
 * uploaded attachment files up to a per-file size limit. A USER export
 * covers profile, memberships and preferences.
 *
 * The archive is STREAMED to the object store (archiver → counter →
 * putObjectStream) and never built in memory. The download link is
 * short-lived (the archive is deleted seven days after completion, by the
 * daily sweep or lazily on read) and readable only by the requester (every
 * read is scoped by requestedById).
 *
 * Secrets are NEVER exported. The walk does not visit the secret-bearing
 * models at all (Integration, WebhookEndpoint, AssistantConnection,
 * OAuthClient, DataTableApi(+Key), WorkspaceFileSettings,
 * WorkspaceCaptchaSettings, PublishedPage, GuestAccount, DemoSession,
 * BaseViewShare), and every walked row is passed through a scrubber that
 * drops any column whose name matches the secret pattern (secret, token,
 * password, credential, hash, signature, apikey, privatekey) — see the
 * report of excluded columns on the task.
 */
import { Readable, Transform } from "node:stream";
import { BLOCK_LOAD_ORDER } from "../page/block-order.js";
import { ZipArchive } from "archiver";
import type { PrismaClient } from "@prisma/client";
import type { ExportJobDTO, ExportScope, ExportStatus } from "@axon/shared-types";
import { getPort } from "../../edition/registry.js";
import { dataExportQueue } from "../../lib/queues.js";
import { reportError } from "../../lib/instrument.js";
import { maskHeaderSecrets } from "../../lib/workflow/header-secrets.js";
import {
  diskConfig,
  systemDefaultConfig,
  putObjectStream,
  getObjectStream,
  deleteObject,
  type StorageConfig,
} from "../storage/object-store.js";
import { readAttachmentBytes } from "../file-upload.service.js";
import { renderPageAsMarkdown } from "../page/page-render.service.js";
import { withAbsoluteFileUrls } from "../../lib/stored-file-address.js";

/** The archive link is short-lived: the file is deleted seven days after completion. */
const ARCHIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Per-file limit for uploaded files included in a workspace archive (matches the default upload policy). */
export const EXPORT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/**
 * Total size of uploaded files in one archive. Files are added oldest first
 * until the budget is used; the rest are named in manifest.json. Read per
 * call so an operator can change it without a release (EXPORT_MAX_TOTAL_FILE_BYTES).
 */
const DEFAULT_MAX_TOTAL_FILE_BYTES = 2 * 1024 * 1024 * 1024;
function maxTotalFileBytes(): number {
  const raw = Number(process.env["EXPORT_MAX_TOTAL_FILE_BYTES"]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_TOTAL_FILE_BYTES;
}

/** A RUNNING job older than this is failed by the sweep instead of locking the target forever. */
const RUNNING_STALE_MS = 24 * 60 * 60 * 1000;

type ServiceError = { error: "NOT_FOUND" | "FORBIDDEN" | "EXPORT_IN_PROGRESS"; message: string };
type ServiceOk<T> = { data: T };
type Result<T> = ServiceOk<T> | ServiceError;

/**
 * Archives always go to the system store (system default S3, else local
 * disk) — never to a workspace's BYO bucket: the archive is a
 * platform-generated copy of the requester's own data, not workspace
 * content, and a USER export has no workspace to resolve a bucket from.
 */
function archiveConfig(): StorageConfig {
  return systemDefaultConfig() ?? diskConfig();
}

// ─── Secrets: what never leaves the database ─────────────────────────────────

const SECRET_KEY_PATTERN =
  /(secret|token|password|credential|hash|signature|apikey|api_key|privatekey|privkey)/i;

function scrubRows(rows: unknown[]): unknown[] {
  return rows.map((row) => {
    if (!row || typeof row !== "object") return row;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (SECRET_KEY_PATTERN.test(key)) continue;
      out[key] = typeof value === "bigint" ? Number(value) : value;
    }
    return withAbsoluteFileUrls(out);
  });
}

// ─── Starting a job ──────────────────────────────────────────────────────────

/**
 * One QUEUED or RUNNING job per requester and target (data-model.md). There
 * is no unique index (no migration in this task's scope), so the rule is
 * kept by this check — the window between check and insert is the race the
 * worker's atomic claim below absorbs.
 */
async function assertNoRunningJob(
  prisma: PrismaClient,
  requestedById: string,
  targetId: string,
): Promise<ServiceError | null> {
  const running = await prisma.dataExportJob.findFirst({
    where: { requestedById, targetId, status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true },
  });
  if (running) {
    return {
      error: "EXPORT_IN_PROGRESS",
      message: "An export for this target is already queued or running; wait for it to finish",
    };
  }
  return null;
}

async function startExport(
  prisma: PrismaClient,
  requestedById: string,
  scope: ExportScope,
  targetId: string,
): Promise<Result<{ jobId: string }>> {
  const conflict = await assertNoRunningJob(prisma, requestedById, targetId);
  if (conflict) return conflict;
  const job = await prisma.dataExportJob.create({
    data: { scope, targetId, requestedById, status: "QUEUED" },
  });
  await dataExportQueue.add(
    "data-export",
    { jobId: job.id },
    { jobId: job.id, removeOnComplete: 100, removeOnFail: 100 },
  );
  return { data: { jobId: job.id } };
}

/** POST /users/me/export — the caller's own personal export. */
export async function startUserExport(
  prisma: PrismaClient,
  requesterId: string,
): Promise<Result<{ jobId: string }>> {
  return startExport(prisma, requesterId, "USER", requesterId);
}

/**
 * POST /workspaces/:workspaceId/export — owner or admin of a non-deleted
 * workspace. A non-member gets the same 404 as a missing workspace.
 */
export async function startWorkspaceExport(
  prisma: PrismaClient,
  requesterId: string,
  workspaceId: string,
): Promise<Result<{ jobId: string }>> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace || workspace.deletedAt) {
    return { error: "NOT_FOUND", message: "Workspace not found" };
  }
  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId: requesterId, isActive: true },
  });
  if (!membership) return { error: "NOT_FOUND", message: "Workspace not found" };
  if (membership.role !== "OWNER" && membership.role !== "ADMIN") {
    return { error: "FORBIDDEN", message: "Requires a workspace OWNER or ADMIN" };
  }
  return startExport(prisma, requesterId, "WORKSPACE", workspaceId);
}

// ─── Reading a job ───────────────────────────────────────────────────────────

function jobToDTO(job: {
  id: string;
  scope: ExportScope;
  targetId: string;
  status: ExportStatus;
  objectKey: string | null;
  sizeBytes: bigint | null;
  error: string | null;
  createdAt: Date;
  completedAt: Date | null;
  expiresAt: Date | null;
}): ExportJobDTO {
  const expired = job.expiresAt ? job.expiresAt.getTime() <= Date.now() : false;
  return {
    id: job.id,
    scope: job.scope,
    targetId: job.targetId,
    status: job.status === "DONE" && expired ? "EXPIRED" : job.status,
    sizeBytes: job.sizeBytes === null ? null : Number(job.sizeBytes),
    error: job.error,
    createdAt: job.createdAt.toISOString(),
    completedAt: job.completedAt?.toISOString() ?? null,
    expiresAt: job.expiresAt?.toISOString() ?? null,
    downloadUrl:
      job.status === "DONE" && !expired && job.objectKey ? `/exports/${job.id}/download` : null,
  };
}

/**
 * GET /exports/:jobId — requester-only: the job is looked up by id AND
 * requestedById, so a second user gets the same 404 as a missing job. A
 * DONE job past its expiry is expired lazily on read (archive deleted,
 * status EXPIRED) — the daily sweep does the same for unread jobs.
 */
export async function getExportJob(
  prisma: PrismaClient,
  requesterId: string,
  jobId: string,
): Promise<Result<ExportJobDTO>> {
  const job = await prisma.dataExportJob.findFirst({
    where: { id: jobId, requestedById: requesterId },
  });
  if (!job) return { error: "NOT_FOUND", message: "Export job not found" };
  if (job.status === "DONE" && job.expiresAt && job.expiresAt.getTime() <= Date.now()) {
    if (job.objectKey) await deleteObject(archiveConfig(), job.objectKey);
    const updated = await prisma.dataExportJob.update({
      where: { id: job.id },
      data: { status: "EXPIRED", objectKey: null },
    });
    return { data: jobToDTO(updated) };
  }
  return { data: jobToDTO(job) };
}

/**
 * The download itself — GET /exports/:jobId/download streams the archive
 * from the store. Requester-only by the same id + requestedById lookup, and
 * refused (same 404) once the job is not a live DONE job.
 */
export async function downloadArchive(
  prisma: PrismaClient,
  requesterId: string,
  jobId: string,
): Promise<ServiceError | { stream: Readable; fileName: string }> {
  const job = await prisma.dataExportJob.findFirst({
    where: { id: jobId, requestedById: requesterId },
  });
  const missing: ServiceError = { error: "NOT_FOUND", message: "Export job not found" };
  if (!job || job.status !== "DONE" || !job.objectKey) return missing;
  if (job.expiresAt && job.expiresAt.getTime() <= Date.now()) return missing;
  // The archive holds the whole workspace. The right to it is checked again
  // at download time, not only when the job was started: someone removed
  // from the workspace, or no longer an owner or admin, must not keep seven
  // days of access to a copy of it.
  if (job.scope === "WORKSPACE") {
    const membership = await prisma.workspaceMember.findFirst({
      where: {
        workspaceId: job.targetId,
        userId: requesterId,
        isActive: true,
        role: { in: ["OWNER", "ADMIN"] },
        workspace: { deletedAt: null },
      },
      select: { id: true },
    });
    if (!membership) return missing;
  }
  const stream = await getObjectStream(archiveConfig(), job.objectKey);
  if (!stream) return missing;
  return { stream, fileName: `tellzm-export-${job.id}.zip` };
}

// ─── The walk ────────────────────────────────────────────────────────────────

type ModelFile = {
  file: string;
  read: (prisma: PrismaClient) => Promise<unknown[]>;
};

/** A model with too many rows for memory: read page by page, in the order of the ids. */
type LargeModelFile = {
  file: string;
  readPage: (prisma: PrismaClient, afterId: string, take: number) => Promise<Array<{ id: string }>>;
};

const EXPORT_PAGE_SIZE = 500;

/**
 * One JSON file per model, in the workspace-duplication traversal order:
 * roles → members → teams → projects → tables → pages → cross-links, then
 * the remaining cloner families. Soft-deleted rows (deletedAt) and archived
 * calendars are left out, matching the cloners' queries.
 */
function workspaceModelFiles(workspaceId: string): ModelFile[] {
  const notDeleted = { workspaceId, deletedAt: null };
  return [
    { file: "roles.json", read: (p) => p.workspaceRole.findMany({ where: { workspaceId } }) },
    { file: "members.json", read: (p) => p.workspaceMember.findMany({ where: { workspaceId } }) },
    { file: "teams.json", read: (p) => p.team.findMany({ where: { workspaceId } }) },
    { file: "team-members.json", read: (p) => p.teamMember.findMany({ where: { team: { workspaceId } } }) },
    { file: "projects.json", read: (p) => p.project.findMany({ where: notDeleted }) },
    {
      file: "sections.json",
      read: (p) => p.section.findMany({ where: { project: notDeleted } }),
    },
    { file: "tasks.json", read: (p) => p.task.findMany({ where: notDeleted }) },
    {
      file: "checklist-items.json",
      read: (p) => p.checklistItem.findMany({ where: { task: notDeleted } }),
    },
    { file: "tables.json", read: (p) => p.baseTable.findMany({ where: notDeleted }) },
    {
      file: "base-fields.json",
      read: (p) => p.baseField.findMany({ where: { table: notDeleted } }),
    },
    {
      file: "base-records.json",
      read: (p) => p.baseRecord.findMany({ where: { table: notDeleted, deletedAt: null } }),
    },
    {
      file: "cross-links.json",
      read: (p) =>
        p.crossEntityLink.findMany({ where: { record: { table: notDeleted } } }),
    },
    { file: "pages.json", read: (p) => p.page.findMany({ where: notDeleted }) },
    {
      file: "page-blocks.json",
      read: (p) =>
        p.pageBlock.findMany({ where: { page: notDeleted }, orderBy: BLOCK_LOAD_ORDER }),
    },
    { file: "processes.json", read: (p) => p.processTemplate.findMany({ where: { workspaceId } }) },
    { file: "forms.json", read: (p) => p.form.findMany({ where: notDeleted }) },
    {
      file: "form-submissions.json",
      read: (p) => p.formSubmission.findMany({ where: { form: notDeleted } }),
    },
    { file: "apps.json", read: (p) => p.app.findMany({ where: notDeleted }) },
    {
      file: "app-components.json",
      read: (p) => p.appComponent.findMany({ where: { app: notDeleted } }),
    },
    {
      file: "app-wires.json",
      read: (p) => p.appWire.findMany({ where: { app: notDeleted } }),
    },
    {
      file: "sub-calendars.json",
      read: (p) => p.subCalendar.findMany({ where: { workspaceId, isArchived: false } }),
    },
    {
      file: "calendar-events.json",
      read: (p) =>
        p.calendarEvent.findMany({ where: { subCalendar: { workspaceId, isArchived: false } } }),
    },
    {
      file: "custom-fields.json",
      read: (p) => p.customField.findMany({ where: { project: notDeleted } }),
    },
    {
      file: "custom-field-values.json",
      read: (p) => p.customFieldValue.findMany({ where: { field: { project: notDeleted } } }),
    },
    { file: "tags.json", read: (p) => p.tag.findMany({ where: { workspaceId } }) },
    {
      file: "task-tags.json",
      read: (p) => p.taskTag.findMany({ where: { tag: { workspaceId } } }),
    },
    { file: "workflows.json", read: (p) => p.workflow.findMany({ where: { workspaceId } }) },
    {
      file: "workflow-rules.json",
      // Header values of web calls are secrets: the export carries them masked, never sealed (T126 item 2).
      read: async (p) =>
        (await p.workflowRule.findMany({ where: { workflow: { workspaceId } } })).map((row) => ({
          ...row,
          steps: maskHeaderSecrets(row.steps),
        })),
    },
    { file: "whiteboards.json", read: (p) => p.whiteboard.findMany({ where: notDeleted }) },
    { file: "attachments.json", read: (p) => p.attachment.findMany({ where: notDeleted }) },
    { file: "reports.json", read: (p) => p.report.findMany({ where: notDeleted }) },
    { file: "report-widgets.json", read: (p) => p.reportWidget.findMany({ where: { report: notDeleted } }) },
    { file: "report-schedules.json", read: (p) => p.reportSchedule.findMany({ where: { report: notDeleted } }) },
  ];
}

/** The user-level walk (R31): profile, memberships and preferences. */
function userModelFiles(userId: string): ModelFile[] {
  return [
    {
      file: "profile.json",
      read: async (p) => {
        const user = await p.user.findUnique({ where: { id: userId } });
        if (!user) return [];
        const { clerkId, ...rest } = user;
        return [{ ...rest, signInId: clerkId }];
      },
    },
    { file: "company-memberships.json", read: (p) => p.companyMember.findMany({ where: { userId } }) },
    { file: "workspace-memberships.json", read: (p) => p.workspaceMember.findMany({ where: { userId } }) },
    { file: "preferences.json", read: (p) => p.userPreference.findMany({ where: { userId } }) },
    ...(getPort("auth").localAccounts ? localSignInFiles(userId) : []),
  ];
}

/** What the built-in sign-in keeps about a person; never a hash, secret or code. */
function localSignInFiles(userId: string): ModelFile[] {
  return [
    {
      file: "sessions.json",
      read: (p) =>
        p.localSession.findMany({
          where: { userId },
          select: {
            id: true,
            createdAt: true,
            lastSeenAt: true,
            expiresAt: true,
            secondFactorAt: true,
            userAgent: true,
            ipAddress: true,
            endedAt: true,
            endedReason: true,
          },
        }),
    },
    {
      file: "security-events.json",
      // An address belongs to whoever acted, so it is left out of what others did to this person.
      read: async (p) => {
        const events = await p.securityEvent.findMany({
          where: { OR: [{ actorId: userId }, { subjectUserId: userId }] },
        });
        return events.map((event) => ({
          type: event.type,
          createdAt: event.createdAt,
          byThisPerson: event.actorId === userId,
          aboutThisPerson: event.subjectUserId === userId,
          ...(event.actorId === userId ? { ipAddress: event.ipAddress } : {}),
        }));
      },
    },
  ];
}

/**
 * Saved figures of reports (spec 084) with every figure in them, hidden ones too: only owners and admins can start or
 * download a workspace export, and they see all projects.
 */
function workspaceLargeModelFiles(workspaceId: string): LargeModelFile[] {
  const report = { workspaceId, deletedAt: null };
  const orderBy = { id: "asc" } as const;
  return [
    {
      file: "report-snapshots.json",
      readPage: (p, afterId, take) => p.reportSnapshot.findMany({ where: { report, id: { gt: afterId } }, orderBy, take }),
    },
    {
      file: "report-snapshot-tiles.json",
      readPage: (p, afterId, take) =>
        p.reportSnapshotTile.findMany({ where: { snapshot: { report }, id: { gt: afterId } }, orderBy, take }),
    },
    {
      file: "report-snapshot-scopes.json",
      readPage: (p, afterId, take) =>
        p.reportSnapshotScope.findMany({ where: { workspaceId, id: { gt: afterId } }, orderBy, take }),
    },
  ];
}

function safeEntryName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "file";
}

/** The archive being written. */
type ZipArchiver = ZipArchive;

async function appendModels(prisma: PrismaClient, files: ModelFile[], archive: ZipArchiver): Promise<void> {
  for (const model of files) {
    const rows = scrubRows(await model.read(prisma));
    archive.append(JSON.stringify(rows, null, 2), { name: `models/${model.file}` });
  }
}

async function* jsonOfPages(prisma: PrismaClient, model: LargeModelFile): AsyncGenerator<string> {
  let afterId = "";
  let separator = "[\n";
  for (;;) {
    const rows = await model.readPage(prisma, afterId, EXPORT_PAGE_SIZE);
    for (const row of scrubRows(rows)) {
      yield separator + JSON.stringify(row);
      separator = ",\n";
    }
    if (rows.length < EXPORT_PAGE_SIZE) break;
    afterId = rows.at(-1)!.id;
  }
  yield separator === "[\n" ? "[]" : "\n]";
}

async function appendLargeModels(prisma: PrismaClient, files: LargeModelFile[], archive: ZipArchiver): Promise<void> {
  for (const model of files) {
    await appendAndWait(archive, Readable.from(jsonOfPages(prisma, model), { objectMode: false }), `models/${model.file}`);
  }
}

async function appendPagesAsMarkdown(
  prisma: PrismaClient,
  workspaceId: string,
  archive: ZipArchiver,
): Promise<void> {
  const pages = await prisma.page.findMany({
    where: { workspaceId, deletedAt: null },
    include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
    orderBy: { createdAt: "asc" },
  });
  let index = 0;
  for (const page of pages) {
    index += 1;
    const markdown = renderPageAsMarkdown(page.title, page.blocks);
    const title = safeEntryName(page.title || "page").toLowerCase();
    archive.append(markdown, { name: `pages/${index}-${title}.md` });
  }
}

type LeftOutFile = { id: string; name: string; sizeBytes: number; reason: string };
type FilesOutcome = { included: number; leftOut: LeftOutFile[] };

/**
 * Append one entry and wait until the archiver has written it out. Without
 * the wait, `append` only queues: a loop over every attachment would read
 * all of them into memory before the first byte reaches the store.
 */
function appendAndWait(archive: ZipArchiver, body: Buffer | Readable, name: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onEntry = (entry: { name: string }) => {
      if (entry.name !== name) return;
      archive.off("entry", onEntry);
      archive.off("error", onError);
      resolve();
    };
    const onError = (err: Error) => {
      archive.off("entry", onEntry);
      archive.off("error", onError);
      reject(err);
    };
    archive.on("entry", onEntry);
    archive.on("error", onError);
    archive.append(body, { name });
  });
}

async function appendAttachmentFiles(
  prisma: PrismaClient,
  workspaceId: string,
  archive: ZipArchiver,
): Promise<FilesOutcome> {
  const rows = await prisma.attachment.findMany({
    where: { workspaceId, deletedAt: null, storageKey: { not: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const budget = maxTotalFileBytes();
  let used = 0;
  let included = 0;
  const leftOut: LeftOutFile[] = [];
  for (const att of rows) {
    const describe = { id: att.id, name: att.name, sizeBytes: att.sizeBytes };
    if (att.sizeBytes > EXPORT_MAX_ATTACHMENT_BYTES) {
      leftOut.push({ ...describe, reason: "larger than the per-file limit" });
      continue;
    }
    if (used + att.sizeBytes > budget) {
      leftOut.push({ ...describe, reason: "total size limit reached" });
      continue;
    }
    const bytes = await readAttachmentBytes(prisma, att, { maxBytes: EXPORT_MAX_ATTACHMENT_BYTES });
    if (!bytes) {
      leftOut.push({ ...describe, reason: "not found in storage" });
      continue;
    }
    await appendAndWait(archive, bytes.body, `files/${att.id}-${safeEntryName(att.name)}`);
    used += bytes.body.length;
    included += 1;
  }
  return { included, leftOut };
}

async function writeArchive(
  prisma: PrismaClient,
  scope: ExportScope,
  targetId: string,
  cfg: StorageConfig,
  key: string,
): Promise<number> {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      cb(null, chunk);
    },
  });
  const uploaded = putObjectStream(cfg, { key, body: counter, contentType: "application/zip" }).catch(
    (err: unknown) => {
      archive.abort();
      throw err;
    },
  );
  const archiveDone = new Promise<void>((resolve, reject) => {
    archive.on("error", reject);
    archive.on("end", () => resolve());
  });
  archive.pipe(counter);

  // manifest.json is written last so that it can say what was left out.
  let files: FilesOutcome = { included: 0, leftOut: [] };
  if (scope === "WORKSPACE") {
    await appendModels(prisma, workspaceModelFiles(targetId), archive);
    await appendLargeModels(prisma, workspaceLargeModelFiles(targetId), archive);
    await appendPagesAsMarkdown(prisma, targetId, archive);
    files = await appendAttachmentFiles(prisma, targetId, archive);
  } else {
    await appendModels(prisma, userModelFiles(targetId), archive);
  }
  archive.append(
    JSON.stringify(
      {
        scope,
        targetId,
        generatedAt: new Date().toISOString(),
        filesIncluded: files.included,
        filesLeftOut: files.leftOut,
      },
      null,
      2,
    ),
    { name: "manifest.json" },
  );

  await archive.finalize();
  await archiveDone;
  await uploaded;
  return size;
}

/**
 * The worker's processor (and the test harness). The claim is atomic: the
 * row is moved QUEUED → RUNNING only while it is still QUEUED, so a job is
 * processed at most once even if BullMQ redelivers it.
 */
export async function processDataExportJob(prisma: PrismaClient, jobId: string): Promise<void> {
  const claimed = await prisma.dataExportJob.updateMany({
    // RUNNING is claimed too: the queue hands a job out again only after the
    // process that held it is gone (shutdown mid-archive, a crash), and the
    // queue job id equals this row's id, so two runs cannot overlap. Without
    // this the row stayed RUNNING and blocked a new export for a day.
    where: { id: jobId, status: { in: ["QUEUED", "RUNNING"] } },
    data: { status: "RUNNING" },
  });
  if (claimed.count === 0) return;
  try {
    const job = await prisma.dataExportJob.findUnique({ where: { id: jobId } });
    if (!job) return;
    const key = `exports/${job.id}.zip`;
    const sizeBytes = await writeArchive(prisma, job.scope, job.targetId, archiveConfig(), key);
    await prisma.dataExportJob.update({
      where: { id: job.id },
      data: {
        status: "DONE",
        objectKey: key,
        sizeBytes,
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + ARCHIVE_TTL_MS),
        error: null,
      },
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[data-export] archive build failed:", err);
    // The job is recorded as FAILED and the queue job succeeds, so the worker
    // factory never sees this error; report it here.
    reportError(err, { tags: { area: "data-export" }, extra: { jobId } });
    const message = err instanceof Error && err.message ? err.message : String(err);
    await prisma.dataExportJob.update({
      where: { id: jobId },
      data: { status: "FAILED", error: message.slice(0, 1000), completedAt: new Date() },
    });
  }
}

/**
 * The daily sweep. DONE archives past expiresAt are deleted and marked
 * EXPIRED; RUNNING jobs stuck for over a day (a worker died mid-run and
 * BullMQ cannot re-claim them) are failed so the target unlocks.
 */
export async function expireStaleExports(prisma: PrismaClient): Promise<{ expired: number; failed: number }> {
  const now = new Date();
  const cfg = archiveConfig();
  const stale = await prisma.dataExportJob.findMany({
    where: { status: "DONE", expiresAt: { lt: now } },
    select: { id: true, objectKey: true },
    take: 500,
  });
  for (const job of stale) {
    if (job.objectKey) await deleteObject(cfg, job.objectKey);
    await prisma.dataExportJob.update({
      where: { id: job.id },
      data: { status: "EXPIRED", objectKey: null },
    });
  }
  const stuck = await prisma.dataExportJob.findMany({
    where: { status: "RUNNING", createdAt: { lt: new Date(now.getTime() - RUNNING_STALE_MS) } },
    select: { id: true },
    take: 500,
  });
  for (const job of stuck) {
    await prisma.dataExportJob.update({
      where: { id: job.id },
      data: { status: "FAILED", error: "Export timed out", completedAt: now },
    });
  }
  return { expired: stale.length, failed: stuck.length };
}
