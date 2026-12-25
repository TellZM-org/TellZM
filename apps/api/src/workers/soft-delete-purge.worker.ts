import { unlink } from "node:fs/promises";
import { prisma } from "@axon/db";
import { reportError } from "../lib/instrument.js";
import { createWorker } from "../lib/worker-factory.js";
import { isOwnInstallation } from "../services/installation.service.js";
import {
  countKeptOriginalsDue,
  deleteExpiredKeptOriginals,
  deleteKeptOriginalsOfMissingPages,
  deletePagesWithKeptOriginals,
  deleteWorkspacesWithKeptOriginals,
  pageIdsWithDescendants,
} from "../services/page/page-block-legacy.service.js";
import { countExpiredSnapshots, deleteExpiredSnapshots } from "../services/reports/snapshots/retention.service.js";
import {
  PURGE_CUTOVER_KEY,
  PURGE_DAYS_AFTER_CUTOVER,
  PURGE_DAYS_BEFORE_CUTOVER,
  readPurgeCutOver,
} from "../lib/soft-delete-retention.js";
import {
  deleteObject,
  resolveLocalPath,
  s3ConfigFromSettings,
  systemDefaultConfig,
} from "../services/storage/object-store.js";

/**
 * Soft-delete purge worker (spec 078 T132, data-model.md "Purge worker").
 *
 * Nightly hard delete of every soft-deleted row once its retention window
 * ends. The window is anchored on `purge_cutover_at` (SystemSettings, set on
 * first run): items deleted AFTER the cut-over are purged 30 days after their
 * deletion, items deleted BEFORE it keep the original 90-day window (R29 —
 * nothing recoverable when the window shrank is purged early).
 *
 * Order (data-model.md "Purge worker") — leaves first, then containers, then
 * workspaces by hard delete, then companies with no remaining workspace, and
 * users NEVER (they are anonymised at closure, not purged). Every delete is
 * scoped by the retention window; a failure on one model is reported and does
 * not stop the others.
 *
 * Stored files: attachments' objects are deleted through the storage service
 * (system default S3, local disk, or the workspace's BYO bucket — same
 * three-branch resolution as file-upload.service.ts). Best-effort: the row is
 * the source of truth, as at upload-delete time.
 *
 * Kept originals of page blocks (`PageBlockLegacy`, spec 079 T054): deleted
 * with their page, in the transaction that permanently deletes it (the Page
 * step and the workspace step), and at the end of every run by their own two
 * rules — saved more than 30 days ago, or their page is gone. Report mode
 * counts them and deletes none. See page-block-legacy.service.ts.
 *
 * Saved figures of reports (`ReportSnapshot`, spec 084) go after two years.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const ATTACHMENT_BATCH_SIZE = 500;
const ATTACHMENT_MAX_BATCHES = 50;
const WORKSPACES_PER_RUN = 100;
const ANONYMISED_COMPANY_NAME = "Deleted company";

const SYS_KEY_PREFIX = "sys:";
const LOCAL_KEY_PREFIX = "local:";

/** The shared retention filter: deleted after the cut-over and older than 30
 * days, OR older than 90 days regardless of the cut-over. */
type RetentionWhere = { OR: Array<{ deletedAt: { gte?: Date; lt?: Date } }> };

export type PurgeFailure = { model: string; message: string };
export type PurgeResult = {
  mode: PurgeMode;
  purged: number;
  counts: Record<string, number>;
  failures: PurgeFailure[];
  cutOverAt: string;
};

type PurgeStep = {
  model: string;
  /** `also`: rows of other tables deleted in the same transaction (a page's kept originals), counted under their own name. */
  del: (where: RetentionWhere) => Promise<{ count: number; also?: Record<string, number> }>;
  count: (where: RetentionWhere) => Promise<number>;
};

/**
 * `SOFT_DELETE_PURGE_MODE=report` makes a run count what is due and delete
 * nothing — no row, no stored file, no company change. Read per run. It is
 * meant for the first runs after this worker reaches an environment: the
 * worker now covers every soft-deletable model, workspaces and companies,
 * and a permanent delete cannot be taken back.
 */
export type PurgeMode = "delete" | "report";
function purgeMode(): PurgeMode {
  return process.env["SOFT_DELETE_PURGE_MODE"] === "report" ? "report" : "delete";
}

function retentionWhere(cutOver: Date, now: Date): RetentionWhere {
  return {
    OR: [
      { deletedAt: { gte: cutOver, lt: new Date(now.getTime() - PURGE_DAYS_AFTER_CUTOVER * DAY_MS) } },
      { deletedAt: { lt: new Date(now.getTime() - PURGE_DAYS_BEFORE_CUTOVER * DAY_MS) } },
    ],
  };
}

/** The release timestamp for R29, recorded on first run. Items soft-deleted
 * before it keep the 90-day window. A self-hosted installation never promised
 * 90 days, so its cut-over is the start of time: 30 days for everything, as
 * its trash says (`daysUntilPurge`). */
async function resolveCutOver(): Promise<Date> {
  const recorded = await readPurgeCutOver(prisma);
  if (recorded) return recorded;
  const now = isOwnInstallation() ? new Date(0) : new Date();
  await prisma.systemSettings.upsert({
    where: { key: PURGE_CUTOVER_KEY },
    update: {},
    create: { key: PURGE_CUTOVER_KEY, value: now.toISOString() },
  });
  return now;
}

function recordFailure(
  model: string,
  err: unknown,
  failures: PurgeFailure[],
): void {
  const message = err instanceof Error ? err.message : String(err);
  failures.push({ model, message });
  // eslint-disable-next-line no-console
  console.error(`[soft-delete-purge] purge of ${model} failed:`, err);
  try {
    reportError(err instanceof Error ? err : new Error(message), {
      tags: { worker: "soft-delete-purge", model },
    });
  } catch {
    // reporting must never break the sweep
  }
}

async function runStep(
  step: PurgeStep,
  where: RetentionWhere,
  counts: Record<string, number>,
  failures: PurgeFailure[],
  mode: PurgeMode,
): Promise<void> {
  try {
    const out = mode === "report" ? { count: await step.count(where) } : await step.del(where);
    if (out.count > 0) counts[step.model] = (counts[step.model] ?? 0) + out.count;
    for (const [model, n] of Object.entries(out.also ?? {})) if (n > 0) counts[model] = (counts[model] ?? 0) + n;
  } catch (err) {
    recordFailure(step.model, err, failures);
  }
}

const LEAF_STEPS: PurgeStep[] = [
  { model: "Comment", del: (w) => prisma.comment.deleteMany({ where: w }), count: (w) => prisma.comment.count({ where: w }) },
  { model: "ChecklistItem", del: (w) => prisma.checklistItem.deleteMany({ where: w }), count: (w) => prisma.checklistItem.count({ where: w }) },
  { model: "ReportWidget", del: (w) => prisma.reportWidget.deleteMany({ where: w }), count: (w) => prisma.reportWidget.count({ where: w }) },
  { model: "RoutineRun", del: (w) => prisma.routineRun.deleteMany({ where: w }), count: (w) => prisma.routineRun.count({ where: w }) },
  { model: "RoutineTask", del: (w) => prisma.routineTask.deleteMany({ where: w }), count: (w) => prisma.routineTask.count({ where: w }) },
  { model: "FormProcessComment", del: (w) => prisma.formProcessComment.deleteMany({ where: w }), count: (w) => prisma.formProcessComment.count({ where: w }) },
  { model: "CalendarEvent", del: (w) => prisma.calendarEvent.deleteMany({ where: w }), count: (w) => prisma.calendarEvent.count({ where: w }) },
  { model: "AppInstanceRecord", del: (w) => prisma.appInstanceRecord.deleteMany({ where: w }), count: (w) => prisma.appInstanceRecord.count({ where: w }) },
];

// Containers (data-model step 2), in the stated order so no restrictive
// relation blocks a delete.
const CONTAINER_STEPS: PurgeStep[] = [
  { model: "Task", del: (w) => prisma.task.deleteMany({ where: w }), count: (w) => prisma.task.count({ where: w }) },
  { model: "Section", del: (w) => prisma.section.deleteMany({ where: w }), count: (w) => prisma.section.count({ where: w }) },
  { model: "Project", del: (w) => prisma.project.deleteMany({ where: w }), count: (w) => prisma.project.count({ where: w }) },
  { model: "Report", del: (w) => prisma.report.deleteMany({ where: w }), count: (w) => prisma.report.count({ where: w }) },
  { model: "Routine", del: (w) => prisma.routine.deleteMany({ where: w }), count: (w) => prisma.routine.count({ where: w }) },
  {
    // With the kept originals of the deleted pages and of their child pages (removed by cascade), in one transaction.
    model: "Page",
    del: async (w) => {
      const out = await deletePagesWithKeptOriginals(prisma, w);
      return { count: out.pages, also: { PageBlockLegacy: out.keptOriginals } };
    },
    count: (w) => prisma.page.count({ where: w }),
  },
  { model: "PageComment", del: (w) => prisma.pageComment.deleteMany({ where: w }), count: (w) => prisma.pageComment.count({ where: w }) },
  { model: "PageTemplate", del: (w) => prisma.pageTemplate.deleteMany({ where: w }), count: (w) => prisma.pageTemplate.count({ where: w }) },
  { model: "Form", del: (w) => prisma.form.deleteMany({ where: w }), count: (w) => prisma.form.count({ where: w }) },
  { model: "Formula", del: (w) => prisma.formula.deleteMany({ where: w }), count: (w) => prisma.formula.count({ where: w }) },
  { model: "OptionSource", del: (w) => prisma.optionSource.deleteMany({ where: w }), count: (w) => prisma.optionSource.count({ where: w }) },
  { model: "DataTableApi", del: (w) => prisma.dataTableApi.deleteMany({ where: w }), count: (w) => prisma.dataTableApi.count({ where: w }) },
  { model: "BaseTableRule", del: (w) => prisma.baseTableRule.deleteMany({ where: w }), count: (w) => prisma.baseTableRule.count({ where: w }) },
  { model: "BaseView", del: (w) => prisma.baseView.deleteMany({ where: w }), count: (w) => prisma.baseView.count({ where: w }) },
  { model: "BaseField", del: (w) => prisma.baseField.deleteMany({ where: w }), count: (w) => prisma.baseField.count({ where: w }) },
  { model: "BaseRecord", del: (w) => prisma.baseRecord.deleteMany({ where: w }), count: (w) => prisma.baseRecord.count({ where: w }) },
  { model: "BaseTable", del: (w) => prisma.baseTable.deleteMany({ where: w }), count: (w) => prisma.baseTable.count({ where: w }) },
  { model: "Space", del: (w) => prisma.space.deleteMany({ where: w }), count: (w) => prisma.space.count({ where: w }) },
  { model: "SpaceComment", del: (w) => prisma.spaceComment.deleteMany({ where: w }), count: (w) => prisma.spaceComment.count({ where: w }) },
  { model: "SubCalendar", del: (w) => prisma.subCalendar.deleteMany({ where: w }), count: (w) => prisma.subCalendar.count({ where: w }) },
  { model: "App", del: (w) => prisma.app.deleteMany({ where: w }), count: (w) => prisma.app.count({ where: w }) },
  { model: "Whiteboard", del: (w) => prisma.whiteboard.deleteMany({ where: w }), count: (w) => prisma.whiteboard.count({ where: w }) },
  { model: "DiagramFolder", del: (w) => prisma.diagramFolder.deleteMany({ where: w }), count: (w) => prisma.diagramFolder.count({ where: w }) },
  { model: "WhiteboardFolder", del: (w) => prisma.whiteboardFolder.deleteMany({ where: w }), count: (w) => prisma.whiteboardFolder.count({ where: w }) },
  {
    model: "ProcessInstanceDraftTemplate",
    del: (w) => prisma.processInstanceDraftTemplate.deleteMany({ where: w }), count: (w) => prisma.processInstanceDraftTemplate.count({ where: w }),
  },
];

/** Same three-branch resolution as file-upload.service.ts's attachment
 * deletion: system-default object store, local disk, or the workspace's BYO
 * bucket. Best-effort — a delete failure never blocks the row's removal. */
async function deleteAttachmentStoredFile(att: {
  storageKey: string | null;
  workspaceId: string | null;
}): Promise<void> {
  const key = att.storageKey;
  if (!key) return;
  if (key.startsWith(SYS_KEY_PREFIX)) {
    const cfg = systemDefaultConfig();
    if (cfg) await deleteObject(cfg, key.slice(SYS_KEY_PREFIX.length));
    return;
  }
  if (key.startsWith(LOCAL_KEY_PREFIX)) {
    const full = resolveLocalPath(key.slice(LOCAL_KEY_PREFIX.length), process.env["LOCAL_UPLOAD_DIR"]);
    if (full) await unlink(full);
    return;
  }
  if (!att.workspaceId) return;
  const settings = await prisma.workspaceFileSettings.findUnique({
    where: { workspaceId: att.workspaceId },
  });
  if (settings) await deleteObject(s3ConfigFromSettings(settings), key);
}

/** Attachments: delete the stored file with each due row, in batches so one
 * pass never holds too many rows (data-model step 1: "attachments (and their
 * files)"). The file delete is best-effort; the row delete always follows. */
type AttachmentWhere = NonNullable<Parameters<typeof prisma.attachment.findMany>[0]>["where"];

/**
 * Delete attachment rows together with their stored files, in batches. The
 * file goes first: a row without a file is a broken link for a moment, a
 * file without a row stays in the store for ever with nothing pointing at it.
 */
async function purgeAttachmentRows(
  attachmentWhere: AttachmentWhere,
  counts: Record<string, number>,
  failures: PurgeFailure[],
  mode: PurgeMode,
): Promise<void> {
  if (mode === "report") {
    try {
      const count = await prisma.attachment.count({ where: attachmentWhere });
      if (count > 0) counts["Attachment"] = (counts["Attachment"] ?? 0) + count;
    } catch (err) {
      recordFailure("Attachment", err, failures);
    }
    return;
  }
  for (let batch = 0; batch < ATTACHMENT_MAX_BATCHES; batch++) {
    let due: Array<{ id: string; storageKey: string | null; workspaceId: string | null }>;
    try {
      due = await prisma.attachment.findMany({
        where: attachmentWhere,
        select: { id: true, storageKey: true, workspaceId: true },
        take: ATTACHMENT_BATCH_SIZE,
      });
    } catch (err) {
      recordFailure("Attachment", err, failures);
      return;
    }
    if (due.length === 0) return;
    for (const att of due) {
      try {
        await deleteAttachmentStoredFile(att);
      } catch (err) {
        console.warn(`[soft-delete-purge] stored file for attachment ${att.id} not deleted:`, err);
      }
    }
    try {
      const res = await prisma.attachment.deleteMany({ where: { id: { in: due.map((a) => a.id) } } });
      if (res.count > 0) counts["Attachment"] = (counts["Attachment"] ?? 0) + res.count;
    } catch (err) {
      recordFailure("Attachment", err, failures);
      return;
    }
    if (due.length < ATTACHMENT_BATCH_SIZE) return;
  }
}

/**
 * Attachments that are not due themselves but hang on a row that is: the
 * database removes them by cascade when the task, comment or project goes,
 * and a cascade knows nothing about the object store. They are purged here,
 * with their files, before their parents.
 */
function cascadedAttachmentWhere(where: RetentionWhere): AttachmentWhere {
  return {
    OR: [
      { task: where },
      { task: { project: where } },
      { comment: where },
      { comment: { task: where } },
      { comment: { task: { project: where } } },
    ],
  };
}

/**
 * Workspaces go one at a time: first every file that belongs to the
 * workspace (attached to a task or not), then the workspace row, whose
 * delete cascades through the rest.
 */
async function purgeWorkspaces(
  where: RetentionWhere,
  counts: Record<string, number>,
  failures: PurgeFailure[],
  mode: PurgeMode,
): Promise<void> {
  let due: Array<{ id: string }>;
  try {
    due = await prisma.workspace.findMany({ where, select: { id: true }, take: WORKSPACES_PER_RUN });
  } catch (err) {
    recordFailure("Workspace", err, failures);
    return;
  }
  if (mode === "report") {
    if (due.length > 0) counts["Workspace"] = (counts["Workspace"] ?? 0) + due.length;
    return;
  }
  for (const ws of due) {
    await purgeAttachmentRows(
      {
        OR: [
          { workspaceId: ws.id },
          { task: { workspaceId: ws.id } },
          { comment: { task: { workspaceId: ws.id } } },
        ],
      },
      counts,
      failures,
      mode,
    );
    try {
      // The retention condition is repeated in the delete: a workspace
      // restored since the list was read is not removed. The kept originals
      // of its pages go in the same transaction.
      const res = await deleteWorkspacesWithKeptOriginals(prisma, { AND: [{ id: ws.id }, where] });
      if (res.workspaces > 0) counts["Workspace"] = (counts["Workspace"] ?? 0) + res.workspaces;
      if (res.keptOriginals > 0) counts["PageBlockLegacy"] = (counts["PageBlockLegacy"] ?? 0) + res.keptOriginals;
    } catch (err) {
      recordFailure("Workspace", err, failures);
    }
  }
}

async function purgeCompanies(
  where: RetentionWhere,
  counts: Record<string, number>,
  failures: PurgeFailure[],
  mode: PurgeMode,
): Promise<void> {
  let companies: Array<{ id: string; name: string; slug: string }>;
  try {
    companies = await prisma.company.findMany({
      where: { AND: [where, { workspaces: { none: {} } }] },
      select: { id: true, name: true, slug: true },
    });
  } catch (err) {
    recordFailure("Company", err, failures);
    return;
  }
  for (const company of companies) {
    // Anonymised on an earlier run: the row stays (it carries the billing
    // history) and must not be rewritten and counted again every day.
    if (company.slug === `deleted-${company.id}`) continue;
    try {
      // A subscription that is still live keeps charging the card. Removing
      // the members would leave nobody able to cancel it, so the company is
      // left as it is and the run reports it until someone ends the subscription.
      const live = await prisma.subscription.count({ where: { companyId: company.id, endedAt: null } });
      if (live > 0) {
        recordFailure(
          "Company",
          new Error(`company ${company.id} is due for purge but has a live subscription; end it at the payment provider first`),
          failures,
        );
        continue;
      }
      const [subscriptions, billingEvents, billingAudits] = await Promise.all([
        prisma.subscription.count({ where: { companyId: company.id } }),
        prisma.billingEvent.count({ where: { companyId: company.id } }),
        prisma.billingAuditLog.count({ where: { companyId: company.id } }),
      ]);
      const hasBillingHistory = subscriptions + billingEvents + billingAudits > 0;
      if (mode === "report") {
        const key = hasBillingHistory ? "Company (anonymised)" : "Company";
        counts[key] = (counts[key] ?? 0) + 1;
        continue;
      }
      if (hasBillingHistory) {
        await prisma.$transaction([
          prisma.companyMember.deleteMany({ where: { companyId: company.id } }),
          prisma.company.update({
            where: { id: company.id },
            data: { name: ANONYMISED_COMPANY_NAME, slug: `deleted-${company.id}` },
          }),
        ]);
        counts["Company (anonymised)"] = (counts["Company (anonymised)"] ?? 0) + 1;
      } else {
        await prisma.company.delete({ where: { id: company.id } });
        counts["Company"] = (counts["Company"] ?? 0) + 1;
      }
    } catch (err) {
      recordFailure("Company", err, failures);
    }
  }
}

/**
 * Kept originals of page blocks by their own two rules (spec 079 T054): saved
 * more than 30 days ago, or their page is gone. Report mode counts what this
 * run would delete, the originals of the pages and workspaces it is about to
 * delete included, and deletes nothing. No other table is touched.
 */
async function purgeKeptOriginals(
  where: RetentionWhere,
  now: Date,
  counts: Record<string, number>,
  failures: PurgeFailure[],
  mode: PurgeMode,
): Promise<void> {
  try {
    let count: number;
    if (mode === "report") {
      const due = await prisma.page.findMany({ where: { OR: [where, { workspace: where }] }, select: { id: true } });
      count = await countKeptOriginalsDue(prisma, now, await pageIdsWithDescendants(prisma, due.map((p) => p.id)));
    } else {
      count = (await deleteExpiredKeptOriginals(prisma, now)) + (await deleteKeptOriginalsOfMissingPages(prisma));
    }
    if (count > 0) counts["PageBlockLegacy"] = (counts["PageBlockLegacy"] ?? 0) + count;
  } catch (err) {
    recordFailure("PageBlockLegacy", err, failures);
  }
}

/** Saved figures of reports by their own rule (spec 084): days more than two years ago. */
async function purgeReportSnapshots(
  now: Date,
  counts: Record<string, number>,
  failures: PurgeFailure[],
  mode: PurgeMode,
): Promise<void> {
  try {
    const count = await (mode === "report" ? countExpiredSnapshots(prisma, now) : deleteExpiredSnapshots(prisma, now));
    if (count > 0) counts["ReportSnapshot"] = count;
  } catch (err) {
    recordFailure("ReportSnapshot", err, failures);
  }
}

// Exported so a test or admin route can run a single pass on demand.
export async function runSoftDeletePurgeNow(): Promise<PurgeResult> {
  const now = new Date();
  const cutOver = await resolveCutOver();
  const where = retentionWhere(cutOver, now);
  const counts: Record<string, number> = {};
  const failures: PurgeFailure[] = [];

  const mode = purgeMode();

  // Files of attachments that the deletes below remove by cascade, first.
  await purgeAttachmentRows(cascadedAttachmentWhere(where), counts, failures, mode);
  for (const step of LEAF_STEPS) await runStep(step, where, counts, failures, mode);
  await purgeAttachmentRows(where, counts, failures, mode);
  for (const step of CONTAINER_STEPS) await runStep(step, where, counts, failures, mode);
  await purgeWorkspaces(where, counts, failures, mode);
  await purgeCompanies(where, counts, failures, mode);
  await purgeKeptOriginals(where, now, counts, failures, mode);
  await purgeReportSnapshots(now, counts, failures, mode);

  const purged = Object.values(counts).reduce((s, c) => s + c, 0);
  if (purged > 0 || failures.length > 0) {
    // eslint-disable-next-line no-console
    console.log(
      `[soft-delete-purge] mode=${mode} ${mode === "report" ? "due" : "purged"}=${purged} failures=${failures.length}`,
      counts,
    );
  }
  return { mode, purged, counts, failures, cutOverAt: cutOver.toISOString() };
}

const worker = createWorker("soft-delete-purge", async () => runSoftDeletePurgeNow());

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).
// The schedule stands in lib/schedules.ts.

export default worker;
