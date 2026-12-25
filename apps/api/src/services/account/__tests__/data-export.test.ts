/**
 * T120 — data-export.service (spec 078 US4, research R31).
 *
 * An export is an asynchronous job producing ONE archive in the object
 * store: one JSON file per walked model, pages additionally as Markdown,
 * uploaded files up to a size limit. A second user cannot read a job
 * (status is requester-only), and at most one job per requester + target
 * may be QUEUED or RUNNING.
 *
 * Secrets are never exported: the archive of a workspace holding an
 * integration (encrypted credentials), a webhook endpoint (signing secret)
 * and an assistant connection (token hashes) contains none of those values.
 *
 * Harness: real Prisma on the test Postgres (global-setup). The archive is
 * written through the object-store service with its disk provider, pointed
 * at a per-run temp dir (LOCAL_UPLOAD_DIR must be set before the module
 * loads — hence vi.hoisted).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { inflateRawSync } from "node:zlib";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const uploadDir = vi.hoisted(() => {
  const dir = `/tmp/axon-data-export-test-${process.pid}`;
  process.env["LOCAL_UPLOAD_DIR"] = dir;
  return dir;
});

import { prisma } from "../../../__tests__/setup.js";
import {
  startWorkspaceExport,
  startUserExport,
  getExportJob,
  processDataExportJob,
  EXPORT_MAX_ATTACHMENT_BYTES,
  downloadArchive,
} from "../data-export.service.js";
import type { ExportJobDTO } from "@axon/shared-types";
import { sealHeaderValue } from "../../../lib/workflow/header-secrets.js";

let seq = 0;
function uid(): string {
  seq += 1;
  return `${Date.now().toString(36)}${seq.toString(36)}`;
}

async function makeUser(email: string, name: string | null = "Test User") {
  return prisma.user.create({ data: { clerkId: `clerk_${uid()}`, email, name } });
}

async function makeWorkspace(ownerId: string) {
  const company = await prisma.company.create({ data: { name: `co-${uid()}`, slug: `co-${uid()}` } });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: ownerId, role: "OWNER", isActive: true },
  });
  return prisma.workspace.create({
    data: {
      name: `ws-${uid()}`,
      slug: `ws-${uid()}`,
      companyId: company.id,
      members: { create: { userId: ownerId, role: "OWNER", isActive: true } },
    },
  });
}

// ── minimal ZIP reader (no zip-reader dependency): central directory +
//    local headers + raw-deflate inflate. Enough to read what `archiver`
//    wrote (method 0 stored / method 8 deflate, no zip64). ──
function readZip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive (no EOCD)");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory");
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// The archive lives at the storage key the service chooses; the DTO carries
// only the download path (the object key is internal), so the test rebuilds
// the disk path from the documented layout.
function archivePath(job: ExportJobDTO): string {
  return join(uploadDir, "exports", `${job.id}.zip`);
}

function runJob(jobId: string): Promise<ExportJobDTO> {
  return (async () => {
    await processDataExportJob(prisma, jobId);
    const r = await getExportJob(prisma, requesterId!, jobId);
    if ("error" in r) throw new Error(r.message);
    const job = r.data;
    if (job.status === "FAILED") throw new Error(`export job failed: ${job.error}`);
    return job;
  })();
}

let requesterId: string | null = null;

beforeAll(() => {
  mkdirSync(uploadDir, { recursive: true });
});

describe("workflow header secrets in the export (T126 item 2)", () => {
  it("workflow-rules.json carries each web-call header value masked, never the sealed text", async () => {
    process.env["ENCRYPTION_KEY"] ??= "ab".repeat(32);
    const requester = await makeUser(`exp-wf-${uid()}@example.com`);
    requesterId = requester.id;
    const ws = await makeWorkspace(requester.id);
    const wf = await prisma.workflow.create({
      data: { workspaceId: ws.id, name: `WF-${uid()}`, createdById: requester.id, ownerId: requester.id },
    });
    const sealed = sealHeaderValue("token-123");
    await prisma.workflowRule.create({
      data: {
        workflowId: wf.id,
        trigger: { type: "task.created", config: {} },
        triggerType: "task.created",
        conditions: { match: "all", items: [] },
        steps: [
          {
            id: "call",
            kind: "action",
            type: "http.request",
            config: {
              method: "POST",
              url: "https://example.com/hook",
              headers: [{ name: "X-Api-Key", value: sealed }],
            },
            stopOnError: true,
          },
        ],
      },
    });

    const started = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in started) throw new Error(started.message);
    const job = await runJob(started.data.jobId);
    const zip = readZip(readFileSync(archivePath(job)));

    const text = zip.get("models/workflow-rules.json")!.toString("utf8");
    expect(text).not.toContain(sealed);
    const rows = JSON.parse(text) as Array<{
      steps: Array<{ config: { headers: Array<{ name: string; value: string }> } }>;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.steps[0]?.config.headers).toEqual([{ name: "X-Api-Key", value: "__unchanged__" }]);
  });
});

describe("workspace export (T120, R31)", () => {
  it("produces one JSON file per model, pages as Markdown and attached files", async () => {
    const requester = await makeUser(`exp-${uid()}@example.com`);
    requesterId = requester.id;
    const ws = await makeWorkspace(requester.id);

    const project = await prisma.project.create({
      data: { workspaceId: ws.id, name: "Apollo", slug: `apollo-${uid()}`, status: "ACTIVE" },
    });
    const section = await prisma.section.create({
      data: { projectId: project.id, name: "To do", sortOrder: 0 },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId: ws.id,
        projectId: project.id,
        title: "Ship the export",
        status: "TODO",
        creatorId: requester.id,
      },
    });
    await prisma.checklistItem.create({
      data: { taskId: task.id, title: "zip it", sortOrder: 0 },
    });
    const tag = await prisma.tag.create({ data: { workspaceId: ws.id, name: "urgent", color: "#F00" } });
    await prisma.taskTag.create({ data: { taskId: task.id, tagId: tag.id } });
    const page = await prisma.page.create({
      data: {
        workspaceId: ws.id,
        title: "Runbook",
        ownerId: requester.id,
        blocks: {
          create: [
            {
              type: "heading",
              props: { level: 2 },
              content: [{ type: "text", text: "Startup" }],
              position: 0,
              createdById: requester.id,
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: "UniquE-export-sentence-42" }],
              position: 1,
              createdById: requester.id,
            },
            // Spec 079: a row in any stored shape exports its text — a Tiptap node
            // (what every new row is), an object with `text`, and a plain string.
            {
              type: "paragraph",
              content: { type: "paragraph", content: [{ type: "text", text: "Canonical-export-sentence" }] },
              position: 2,
              createdById: requester.id,
            },
            { type: "paragraph", content: { text: "Object-export-sentence" }, position: 3, createdById: requester.id },
            { type: "paragraph", content: "String-export-sentence", position: 4, createdById: requester.id },
          ],
        },
      },
    });
    const table = await prisma.baseTable.create({
      data: { workspaceId: ws.id, name: `Table-${uid()}`, createdById: requester.id },
    });
    await prisma.form.create({
      data: {
        workspaceId: ws.id,
        slug: `intake-${uid()}`,
        name: `Intake-${uid()}`,
        tableId: table.id,
        fields: [],
        fieldMappings: {},
        createdById: requester.id,
      },
    });
    await prisma.workflow.create({
      data: { workspaceId: ws.id, name: `WF-${uid()}`, createdById: requester.id, ownerId: requester.id, isActive: true },
    });

    // An uploaded file, stored through the disk provider (local: prefix).
    const attBytes = Buffer.from(`attachment-payload-${uid()}`);
    mkdirSync(join(uploadDir, ws.id), { recursive: true });
    const attName = `logo-${uid()}.png`;
    writeFileSync(join(uploadDir, ws.id, attName), attBytes);
    await prisma.attachment.create({
      data: {
        workspaceId: ws.id,
        taskId: task.id,
        name: attName,
        url: `http://files.test/${attName}`,
        mimeType: "image/png",
        sizeBytes: attBytes.length,
        storageKey: `local:${ws.id}/${attName}`,
        uploadedBy: requester.id,
      },
    });
    // One over the per-file size limit — skipped by the walk, still listed.
    await prisma.attachment.create({
      data: {
        workspaceId: ws.id,
        taskId: task.id,
        name: "too-big.bin",
        url: "http://files.test/too-big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: EXPORT_MAX_ATTACHMENT_BYTES + 1,
        storageKey: `local:${ws.id}/too-big.bin`,
        uploadedBy: requester.id,
      },
    });

    const started = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in started) throw new Error(started.message);
    expect(started.data.jobId).toBeTruthy();

    const job = await runJob(started.data.jobId);
    expect(job.status).toBe("DONE");
    expect(job.downloadUrl).toBe(`/exports/${job.id}/download`);
    expect(job.sizeBytes).toBeGreaterThan(0);
    expect(job.completedAt).toBeTruthy();
    // expiresAt is seven days after completion (a short-lived link).
    if (!job.expiresAt || !job.completedAt) throw new Error("no expiresAt/completedAt");
    const span = new Date(job.expiresAt).getTime() - new Date(job.completedAt).getTime();
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    expect(span).toBeGreaterThan(sevenDays - 60 * 1000);
    expect(span).toBeLessThan(sevenDays + 60 * 1000);

    expect(existsSync(archivePath(job))).toBe(true);
    const zip = readZip(readFileSync(archivePath(job)));

    // One JSON file per walked model (the workspace-duplication traversal).
    const expectedJson = [
      "roles.json",
      "members.json",
      "teams.json",
      "team-members.json",
      "projects.json",
      "sections.json",
      "tasks.json",
      "checklist-items.json",
      "tables.json",
      "base-fields.json",
      "base-records.json",
      "cross-links.json",
      "pages.json",
      "page-blocks.json",
      "processes.json",
      "forms.json",
      "form-submissions.json",
      "apps.json",
      "app-components.json",
      "app-wires.json",
      "sub-calendars.json",
      "calendar-events.json",
      "custom-fields.json",
      "custom-field-values.json",
      "tags.json",
      "task-tags.json",
      "workflows.json",
      "workflow-rules.json",
      "whiteboards.json",
      "attachments.json",
    ];
    for (const f of expectedJson) {
      expect(zip.has(`models/${f}`), `models/${f} in archive`).toBe(true);
    }
    for (const [name] of zip) {
      if (name.startsWith("models/")) expect(name.endsWith(".json"), `${name} is JSON`).toBe(true);
    }

    const projects = JSON.parse(zip.get("models/projects.json")!.toString("utf8")) as Array<{ name: string }>;
    expect(projects.map((r) => r.name)).toContain("Apollo");
    const tasks = JSON.parse(zip.get("models/tasks.json")!.toString("utf8")) as Array<{ title: string }>;
    expect(tasks.map((r) => r.title)).toContain("Ship the export");
    const checklist = JSON.parse(zip.get("models/checklist-items.json")!.toString("utf8")) as Array<{
      title: string;
    }>;
    expect(checklist.map((r) => r.title)).toContain("zip it");

    // Pages as Markdown — rendered with their blocks.
    const mdEntry = [...zip.keys()].filter((n) => n.startsWith("pages/") && n.endsWith(".md"));
    expect(mdEntry.length).toBe(1);
    const md = zip.get(mdEntry[0]!)!.toString("utf8");
    expect(md).toContain("# Runbook");
    expect(md).toContain("## Startup");
    expect(md).toContain("UniquE-export-sentence-42");
    expect(md).toContain("Canonical-export-sentence");
    expect(md).toContain("Object-export-sentence");
    expect(md).toContain("String-export-sentence");

    // Attached files under files/ — bytes preserved; the over-limit one absent.
    const fileEntry = [...zip.keys()].filter((n) => n.startsWith("files/") && n.endsWith(attName));
    expect(fileEntry.length).toBe(1);
    expect(zip.get(fileEntry[0]!)!.equals(attBytes)).toBe(true);
    expect([...zip.keys()].filter((n) => n.includes("too-big.bin")).length).toBe(0);
  });

  it("a second user cannot read the job — status is requester-only", async () => {
    const requester = await makeUser(`exp2-${uid()}@example.com`);
    requesterId = requester.id;
    const stranger = await makeUser(`exp2-other-${uid()}@example.com`);
    const ws = await makeWorkspace(requester.id);

    const started = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in started) throw new Error(started.message);

    const own = await getExportJob(prisma, requester.id, started.data.jobId);
    expect("error" in own).toBe(false);
    const other = await getExportJob(prisma, stranger.id, started.data.jobId);
    expect("error" in other).toBe(true);
    if ("error" in other) expect(other.error).toBe("NOT_FOUND");
  });

  it("runs one job per requester and target at a time", async () => {
    const requester = await makeUser(`exp3-${uid()}@example.com`);
    requesterId = requester.id;
    const ws = await makeWorkspace(requester.id);

    const first = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in first) throw new Error(first.message);
    const second = await startWorkspaceExport(prisma, requester.id, ws.id);
    expect("error" in second).toBe(true);
    if ("error" in second) expect(second.error).toBe("EXPORT_IN_PROGRESS");

    await runJob(first.data.jobId);
    const done = await getExportJob(prisma, requester.id, first.data.jobId);
    if ("error" in done) throw new Error(done.message);
    expect(done.data.status).toBe("DONE");

    // With the previous job finished, a new one may start.
    const third = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in third) throw new Error(third.message);

    // Same rule for the user-level export.
    const u1 = await startUserExport(prisma, requester.id);
    if ("error" in u1) throw new Error(u1.message);
    const u2 = await startUserExport(prisma, requester.id);
    expect("error" in u2).toBe(true);
    if ("error" in u2) expect(u2.error).toBe("EXPORT_IN_PROGRESS");
  });

  it("the user-level export covers profile, memberships and preferences", async () => {
    const requester = await makeUser(`exp4-${uid()}@example.com`);
    requesterId = requester.id;
    const ws = await makeWorkspace(requester.id);
    await prisma.userPreference.create({
      data: { userId: requester.id, key: "appearance", value: { theme: "dark" } },
    });

    const started = await startUserExport(prisma, requester.id);
    if ("error" in started) throw new Error(started.message);
    const job = await runJob(started.data.jobId);
    expect(job.status).toBe("DONE");

    const zip = readZip(readFileSync(archivePath(job)));
    const profile = JSON.parse(zip.get("models/profile.json")!.toString("utf8")) as Array<{
      email: string;
      signInId?: string;
      clerkId?: string;
    }>;
    expect(profile.map((u) => u.email)).toContain(requester.email);
    const row = profile.find((u) => u.email === requester.email);
    expect(row?.signInId).toBe(requester.clerkId);
    expect(row).not.toHaveProperty("clerkId");
    const memberships = JSON.parse(zip.get("models/workspace-memberships.json")!.toString("utf8")) as Array<{
      workspaceId: string;
    }>;
    expect(memberships.map((m) => m.workspaceId)).toContain(ws.id);
    expect(zip.has("models/company-memberships.json")).toBe(true);
    const prefs = JSON.parse(zip.get("models/preferences.json")!.toString("utf8")) as Array<{ key: string }>;
    expect(prefs.map((p) => p.key)).toContain("appearance");
  });

  it("never exports secrets: credentials, tokens, webhook secrets and hashes are absent", async () => {
    const requester = await makeUser(`exp5-${uid()}@example.com`);
    requesterId = requester.id;
    const ws = await makeWorkspace(requester.id);

    const credentialsSecret = `sk-live-export-secret-${uid()}`;
    await prisma.integration.create({
      data: {
        workspaceId: ws.id,
        provider: "GOOGLE_SHEETS",
        name: "Sheets",
        config: {},
        credentials: { apiKey: credentialsSecret },
        createdById: requester.id,
      },
    });
    const webhookSecret = `whsec-export-secret-${uid()}`;
    await prisma.webhookEndpoint.create({
      data: { workspaceId: ws.id, name: "Inbound", secret: webhookSecret, events: ["task:created"] },
    });
    const tokenHash = `hash-export-token-${uid()}`;
    const client = await prisma.oAuthClient.create({
      data: { name: "Test client", vendor: "test", clientId: `client-${uid()}`, redirectUris: ["https://n8n.test/callback"] },
    });
    await prisma.assistantConnection.create({
      data: {
        userId: requester.id,
        workspaceId: ws.id,
        oauthClientId: client.id,
        scopes: ["read"],
        accessTokenHash: tokenHash,
        refreshTokenHash: `refresh-${uid()}`,
        accessTokenExpiresAt: new Date(Date.now() + 86400000),
      },
    });

    const started = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in started) throw new Error(started.message);
    const job = await runJob(started.data.jobId);
    expect(job.status).toBe("DONE");

    const zip = readZip(readFileSync(archivePath(job)));
    const everything = [...zip.entries()].map(([, data]) => data.toString("latin1")).join("\n");
    expect(everything).not.toContain(credentialsSecret);
    expect(everything).not.toContain(webhookSecret);
    expect(everything).not.toContain(tokenHash);
    // The token-bearing rows are not walked at all.
    expect(everything).not.toContain("Sheets");
    expect([...zip.keys()].some((n) => n.includes("integration"))).toBe(false);
  });
});

// ─── Review additions (orchestrator, 2026-12-12) ─────────────────────────────
// Each case below failed against the first version of the service.
describe("data export — review additions", () => {
  async function seedWorkspaceWithFile(sizeBytes: number) {
    const requester = await makeUser(`expx-${uid()}@example.com`);
    requesterId = requester.id;
    const ws = await makeWorkspace(requester.id);
    mkdirSync(join(uploadDir, ws.id), { recursive: true });
    const name = `doc-${uid()}.bin`;
    writeFileSync(join(uploadDir, ws.id, name), Buffer.alloc(sizeBytes, 7));
    const attachment = await prisma.attachment.create({
      data: {
        workspaceId: ws.id,
        name,
        url: `http://files.test/${name}`,
        mimeType: "application/octet-stream",
        sizeBytes,
        storageKey: `local:${ws.id}/${name}`,
        uploadedBy: requester.id,
      },
    });
    return { requester, ws, attachment, name };
  }

  it("a workspace archive can no longer be downloaded once the requester stops being an owner or admin", async () => {
    const { requester, ws } = await seedWorkspaceWithFile(16);
    const started = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in started) throw new Error(started.message);
    await runJob(started.data.jobId);

    const before = await downloadArchive(prisma, requester.id, started.data.jobId);
    expect("stream" in before).toBe(true);
    if ("stream" in before) before.stream.destroy();

    await prisma.workspaceMember.updateMany({
      where: { workspaceId: ws.id, userId: requester.id },
      data: { role: "MEMBER" },
    });
    const demoted = await downloadArchive(prisma, requester.id, started.data.jobId);
    expect("error" in demoted && demoted.error).toBe("NOT_FOUND");

    await prisma.workspaceMember.updateMany({
      where: { workspaceId: ws.id, userId: requester.id },
      data: { role: "ADMIN", isActive: false },
    });
    const removed = await downloadArchive(prisma, requester.id, started.data.jobId);
    expect("error" in removed && removed.error).toBe("NOT_FOUND");
  });

  it("a job left RUNNING by a process that died is finished when the queue runs it again", async () => {
    const { requester, ws } = await seedWorkspaceWithFile(16);
    const started = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in started) throw new Error(started.message);
    // The first attempt claimed the job and the process was killed mid-archive.
    await prisma.dataExportJob.update({
      where: { id: started.data.jobId },
      data: { status: "RUNNING" },
    });

    const job = await runJob(started.data.jobId);

    expect(job.status).toBe("DONE");
    expect(existsSync(archivePath(job))).toBe(true);
  });

  it("stops adding files at the total size budget and lists what it left out in the manifest", async () => {
    const { requester, ws, attachment, name } = await seedWorkspaceWithFile(4096);
    const second = `second-${uid()}.bin`;
    writeFileSync(join(uploadDir, ws.id, second), Buffer.alloc(4096, 9));
    const secondRow = await prisma.attachment.create({
      data: {
        workspaceId: ws.id,
        name: second,
        url: `http://files.test/${second}`,
        mimeType: "application/octet-stream",
        sizeBytes: 4096,
        storageKey: `local:${ws.id}/${second}`,
        uploadedBy: requester.id,
        createdAt: new Date(Date.now() + 1000),
      },
    });
    process.env["EXPORT_MAX_TOTAL_FILE_BYTES"] = "5000"; // room for one of the two
    try {
      const started = await startWorkspaceExport(prisma, requester.id, ws.id);
      if ("error" in started) throw new Error(started.message);
      const job = await runJob(started.data.jobId);
      const entries = readZip(readFileSync(archivePath(job)));

      const fileEntries = [...entries.keys()].filter((k) => k.startsWith("files/"));
      expect(fileEntries).toEqual([`files/${attachment.id}-${name}`]);
      const manifest = JSON.parse(entries.get("manifest.json")!.toString("utf8"));
      expect(manifest.filesIncluded).toBe(1);
      expect(manifest.filesLeftOut).toEqual([
        { id: secondRow.id, name: second, sizeBytes: 4096, reason: "total size limit reached" },
      ]);
    } finally {
      delete process.env["EXPORT_MAX_TOTAL_FILE_BYTES"];
    }
  });
});

describe("reports in the export (spec 084)", () => {
  it("carries every saved figure, read in pages, and leaves out deleted reports", async () => {
    const requester = await makeUser(`exp-rep-${uid()}@example.com`);
    requesterId = requester.id;
    const ws = await makeWorkspace(requester.id);
    const [live, gone] = await Promise.all(
      [null, new Date()].map((deletedAt) => prisma.report.create({ data: { workspaceId: ws.id, name: "R", createdById: requester.id, deletedAt } })),
    );
    await prisma.reportSchedule.create({ data: { reportId: live!.id, nextRunAt: new Date() } });
    const scope = await prisma.reportSnapshotScope.create({ data: { workspaceId: ws.id, scopeKey: "h", projectIds: ["p1"] } });
    const snapshot = await prisma.reportSnapshot.create({ data: { reportId: live!.id, snapshotDate: new Date("2026-05-04") } });
    await prisma.reportSnapshot.create({ data: { reportId: gone!.id, snapshotDate: new Date("2026-05-04") } });
    const count = 1_001;
    await prisma.reportSnapshotTile.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        snapshotId: snapshot.id, widgetId: `w${i}`, title: "T", widgetType: "NUMBER_TILE", config: {}, gridX: 0, gridY: 0, gridW: 1, gridH: 1, settingsKey: "k", status: "ok", value: i, scopeId: scope.id,
      })),
    });

    const started = await startWorkspaceExport(prisma, requester.id, ws.id);
    if ("error" in started) throw new Error(started.message);
    const zip = readZip(readFileSync(archivePath(await runJob(started.data.jobId))));
    const rows = (file: string) => JSON.parse(zip.get(`models/${file}`)!.toString("utf8")) as Array<Record<string, unknown>>;
    expect(rows("reports.json")).toHaveLength(1);
    expect(rows("report-widgets.json")).toEqual([]);
    expect(rows("report-schedules.json")).toHaveLength(1);
    expect(rows("report-snapshots.json").map((row) => row["id"])).toEqual([snapshot.id]);
    expect(new Set(rows("report-snapshot-tiles.json").map((row) => row["value"])).size).toBe(count);
    expect(rows("report-snapshot-scopes.json")).toMatchObject([{ projectIds: ["p1"] }]);
  });
});
