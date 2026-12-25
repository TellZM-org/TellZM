/**
 * T121 (spec 078) — soft-delete purge worker tests.
 *
 * The list of soft-deletable models is DERIVED from
 * packages/db/prisma/schema.prisma at runtime (every model with a `deletedAt`
 * column) and asserted against the expected set — the schema is the authority:
 * when a model gains or loses a `deletedAt` column this test fails and the
 * worker's model list must follow.
 *
 * Behaviour under test (data-model.md "Purge worker", task T132):
 *   - a row deleted 31 days ago, after the cut-over, is purged (30-day window)
 *   - a row deleted before the cut-over keeps the 90-day window (R29: nothing
 *     recoverable today is purged early)
 *   - an attachment's stored file is deleted with its row (storage service)
 *   - a company with billing history is anonymised, not deleted; its billing
 *     rows remain (T132)
 *   - users are never purged (data-model step 5 — this overrides T121's
 *     "for each … is purged" for the User row)
 *   - a failure on one model is reported and does not stop the others
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path, { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "../../__tests__/setup.js";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import { prisma as workerPrisma } from "@axon/db";
import { deletePagesWithKeptOriginals, deleteWorkspacesWithKeptOriginals } from "../../services/page/page-block-legacy.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const CUT_OVER_KEY = "purge_cutover_at";
const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "packages",
  "db",
  "prisma",
  "schema.prisma",
);

// The storage service freezes LOCAL_UPLOAD_DIR in a module constant at import
// time, so the env must be set BEFORE the worker module (which imports it) is
// first loaded in this process.
const TEST_UPLOAD_DIR = path.join(os.tmpdir(), `axon-purge-test-${process.pid}`);
process.env["LOCAL_UPLOAD_DIR"] = TEST_UPLOAD_DIR;
const { runSoftDeletePurgeNow } = await import("../soft-delete-purge.worker.js");

/**
 * Every model in the schema that carries a `deletedAt` column. This list is
 * the authority the worker's purge coverage is measured against (T121).
 */
function parseSoftDeletableModels(schemaSrc: string): string[] {
  const models: string[] = [];
  let current: string | null = null;
  for (const line of schemaSrc.split("\n")) {
    const modelStart = line.match(/^model (\w+)/);
    if (modelStart) {
      current = modelStart[1] ?? null;
      continue;
    }
    if (current && /^\s+deletedAt\s/.test(line)) {
      models.push(current);
      current = null;
    }
  }
  return models;
}

const SOFT_DELETABLE_MODELS = parseSoftDeletableModels(await readFile(SCHEMA_PATH, "utf8"));

/** The expected soft-deletable set (37 by the research count). Sorted — the
 * schema file's order must not matter. */
const EXPECTED_SOFT_DELETABLE = [
  "App",
  "AppInstanceRecord",
  "Attachment",
  "BaseField",
  "BaseRecord",
  "BaseTable",
  "BaseTableRule",
  "BaseView",
  "CalendarEvent",
  "ChecklistItem",
  "Comment",
  "Company",
  "DataTableApi",
  "DiagramFolder",
  "Form",
  "Formula",
  "FormProcessComment",
  "OptionSource",
  "Page",
  "PageComment",
  "PageTemplate",
  "ProcessInstanceDraftTemplate",
  "Project",
  "Report",
  "ReportWidget",
  "Routine",
  "RoutineRun",
  "RoutineTask",
  "Section",
  "Space",
  "SpaceComment",
  "SubCalendar",
  "Task",
  "User",
  "Whiteboard",
  "WhiteboardFolder",
  "Workspace",
].sort();

type BaseFixtures = {
  companyId: string;
  userId: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  routineId: string;
  reportId: string;
  baseTableId: string;
  baseRecordId: string;
  pageId: string;
  formId: string;
  formProcessTemplateId: string;
  formProcessInstanceId: string;
  appId: string;
  subCalendarId: string;
};

/** Live parents shared by every per-model row. None of these are soft-deleted,
 * so the purge must leave them (and the rows attached to them) alone unless
 * the row's own deletedAt is due. */
async function seedBase(): Promise<BaseFixtures> {
  const n = randomUUID().slice(0, 8);
  // Company.effectivePlanKey defaults to "FREE" with an FK to BillingPlan.
  await prisma.billingPlan.upsert({
    where: { key: "FREE" },
    update: {},
    create: { key: "FREE", name: "Free", isFree: true, limits: {} },
  });
  const company = await prisma.company.create({
    data: { name: `PurgeCo-${n}`, slug: `purge-co-${n}` },
  });
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${n}`, email: `purge-${n}@test.local`, name: "Purge Tester" },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Purge WS", slug: `purge-ws-${n}`, companyId: company.id },
  });
  const project = await prisma.project.create({
    data: { workspaceId: workspace.id, name: "Purge Project", slug: `purge-proj-${n}` },
  });
  const task = await prisma.task.create({
    data: {
      projectId: project.id,
      workspaceId: workspace.id,
      title: "Purge Task",
      status: "TODO",
      creatorId: user.id,
    },
  });
  const routine = await prisma.routine.create({
    data: {
      workspaceId: workspace.id,
      creatorId: user.id,
      name: "Purge Routine",
      frequency: "DAILY",
      startDate: new Date(),
    },
  });
  const report = await prisma.report.create({
    data: { workspaceId: workspace.id, name: "Purge Report", createdById: user.id },
  });
  const baseTable = await prisma.baseTable.create({
    data: { workspaceId: workspace.id, name: "Purge Table", createdById: user.id },
  });
  const baseRecord = await prisma.baseRecord.create({
    data: { tableId: baseTable.id, values: {}, createdById: user.id },
  });
  const page = await prisma.page.create({
    data: { workspaceId: workspace.id, ownerId: user.id, title: "Purge Page" },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: workspace.id,
      slug: `purge-form-${n}`,
      name: "Purge Form",
      tableId: baseTable.id,
      fields: [],
      fieldMappings: {},
      createdById: user.id,
    },
  });
  const formProcessTemplate = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: workspace.id,
      name: "Purge Process",
      triggerFormId: form.id,
      triggerFormRef: "trigger",
      masterTableId: baseTable.id,
      nodes: [],
      edges: [],
      createdById: user.id,
    },
  });
  const formProcessInstance = await prisma.formProcessInstance.create({
    data: {
      templateId: formProcessTemplate.id,
      workspaceId: workspace.id,
      masterRecordId: baseRecord.id,
      triggeredById: user.id,
    },
  });
  const app = await prisma.app.create({
    data: {
      workspaceId: workspace.id,
      slug: `purge-app-${n}`,
      name: "Purge App",
      color: "#7C6FF7",
      createdById: user.id,
    },
  });
  const subCalendar = await prisma.subCalendar.create({
    data: {
      workspaceId: workspace.id,
      createdById: user.id,
      name: "Purge Cal",
      color: "#34D399",
    },
  });
  return {
    companyId: company.id,
    userId: user.id,
    workspaceId: workspace.id,
    projectId: project.id,
    taskId: task.id,
    routineId: routine.id,
    reportId: report.id,
    baseTableId: baseTable.id,
    baseRecordId: baseRecord.id,
    pageId: page.id,
    formId: form.id,
    formProcessTemplateId: formProcessTemplate.id,
    formProcessInstanceId: formProcessInstance.id,
    appId: app.id,
    subCalendarId: subCalendar.id,
  };
}

async function setCutOver(at: Date | null): Promise<void> {
  if (at === null) {
    await prisma.systemSettings.deleteMany({ where: { key: CUT_OVER_KEY } });
    return;
  }
  await prisma.systemSettings.upsert({
    where: { key: CUT_OVER_KEY },
    update: { value: at.toISOString() },
    create: { key: CUT_OVER_KEY, value: at.toISOString() },
  });
}

async function rowExists(model: string, id: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT COUNT(*)::int AS count FROM "${model}" WHERE id = $1`,
    id,
  );
  return (rows[0]?.count ?? 0) > 0;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

type SoftDeletedRow = { id: string; filePath: string | null };

/**
 * Create one soft-deleted row of `model`, attached to the LIVE fixtures (never
 * to another soft-deleted row, so no cascade can remove it behind the worker's
 * back). Returns the row id and, for attachments on local storage, the file
 * path that must disappear with the row.
 */
async function createSoftDeleted(
  model: string,
  deletedAt: Date,
  tag: string,
): Promise<SoftDeletedRow> {
  const f = fixtures;
  const uid = () => randomUUID().slice(0, 8);
  switch (model) {
    case "User":
      return {
        id: (
          await prisma.user.create({
            data: { clerkId: `clerk_${tag}`, email: `${tag}@test.local`, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Workspace":
      return {
        id: (
          await prisma.workspace.create({
            data: { name: tag, slug: `ws-${tag}`, companyId: f.companyId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Company":
      return {
        id: (
          await prisma.company.create({ data: { name: tag, slug: `co-${tag}`, deletedAt } })
        ).id,
        filePath: null,
      };
    case "Project":
      return {
        id: (
          await prisma.project.create({
            data: { workspaceId: f.workspaceId, name: tag, slug: `proj-${tag}`, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Section":
      return {
        id: (
          await prisma.section.create({ data: { projectId: f.projectId, name: tag, deletedAt } })
        ).id,
        filePath: null,
      };
    case "Task":
      return {
        id: (
          await prisma.task.create({
            data: {
              projectId: f.projectId,
              workspaceId: f.workspaceId,
              title: tag,
              status: "TODO",
              creatorId: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "ChecklistItem":
      return {
        id: (
          await prisma.checklistItem.create({
            data: { taskId: f.taskId, title: tag, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Comment":
      return {
        id: (
          await prisma.comment.create({
            data: { taskId: f.taskId, authorId: f.userId, body: { text: tag }, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Attachment": {
      const filePath = path.join(TEST_UPLOAD_DIR, `${tag}.txt`);
      await writeFile(filePath, "purge me");
      return {
        id: (
          await prisma.attachment.create({
            data: {
              workspaceId: f.workspaceId,
              name: `${tag}.txt`,
              url: `local:${tag}.txt`,
              mimeType: "text/plain",
              sizeBytes: 8,
              storageKey: `local:${tag}.txt`,
              uploadedBy: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath,
      };
    }
    case "Routine":
      return {
        id: (
          await prisma.routine.create({
            data: {
              workspaceId: f.workspaceId,
              creatorId: f.userId,
              name: tag,
              frequency: "DAILY",
              startDate: new Date(),
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "RoutineTask":
      return {
        id: (
          await prisma.routineTask.create({
            data: { routineId: f.routineId, title: tag, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "RoutineRun":
      return {
        id: (
          await prisma.routineRun.create({
            data: { routineId: f.routineId, scheduledAt: new Date(), deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "BaseTable":
      return {
        id: (
          await prisma.baseTable.create({
            data: { workspaceId: f.workspaceId, name: tag, createdById: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "BaseTableRule":
      return {
        id: (
          await prisma.baseTableRule.create({
            data: {
              tableId: f.baseTableId,
              workspaceId: f.workspaceId,
              name: tag,
              trigger: "created",
              conditions: [],
              actions: [],
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "BaseField":
      return {
        id: (
          await prisma.baseField.create({
            data: {
              tableId: f.baseTableId,
              name: tag,
              type: "text",
              config: {},
              position: 0,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "BaseRecord":
      return {
        id: (
          await prisma.baseRecord.create({
            data: { tableId: f.baseTableId, values: {}, createdById: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "BaseView":
      return {
        id: (
          await prisma.baseView.create({
            data: {
              workspaceId: f.workspaceId,
              sourceKind: "table",
              sourceId: f.baseTableId,
              name: tag,
              type: "grid",
              config: {},
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "Report":
      return {
        id: (
          await prisma.report.create({
            data: { workspaceId: f.workspaceId, name: tag, createdById: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "ReportWidget":
      return {
        id: (
          await prisma.reportWidget.create({
            data: { reportId: f.reportId, title: tag, widgetType: "count", config: {}, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Space": {
      // Space.tableId is globally unique — each space gets its own live table.
      const table = await prisma.baseTable.create({
        data: { workspaceId: f.workspaceId, name: `space-tbl-${tag}`, createdById: f.userId },
      });
      return {
        id: (
          await prisma.space.create({
            data: {
              workspaceId: f.workspaceId,
              tableId: table.id,
              name: tag,
              slug: `space-${tag}`,
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    }
    case "SpaceComment":
      return {
        id: (
          await prisma.spaceComment.create({
            data: { entryId: f.baseRecordId, authorId: f.userId, content: {}, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Page":
      return {
        id: (
          await prisma.page.create({
            data: { workspaceId: f.workspaceId, ownerId: f.userId, title: tag, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "PageComment":
      return {
        id: (
          await prisma.pageComment.create({
            data: { pageId: f.pageId, authorId: f.userId, content: {}, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "PageTemplate":
      return {
        id: (
          await prisma.pageTemplate.create({
            data: { name: tag, authorId: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Form":
      return {
        id: (
          await prisma.form.create({
            data: {
              workspaceId: f.workspaceId,
              slug: `form-${tag}`,
              name: tag,
              tableId: f.baseTableId,
              fields: [],
              fieldMappings: {},
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "OptionSource":
      return {
        id: (
          await prisma.optionSource.create({
            data: { workspaceId: f.workspaceId, name: tag, type: "static", createdById: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "FormProcessComment":
      return {
        id: (
          await prisma.formProcessComment.create({
            data: { instanceId: f.formProcessInstanceId, authorId: f.userId, content: {}, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "ProcessInstanceDraftTemplate":
      return {
        id: (
          await prisma.processInstanceDraftTemplate.create({
            data: {
              workspaceId: f.workspaceId,
              sourceTemplateId: f.formProcessTemplateId,
              name: tag,
              values: {},
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "SubCalendar":
      return {
        id: (
          await prisma.subCalendar.create({
            data: {
              workspaceId: f.workspaceId,
              createdById: f.userId,
              name: tag,
              color: "#7C6FF7",
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "CalendarEvent":
      return {
        id: (
          await prisma.calendarEvent.create({
            data: {
              subCalendarId: f.subCalendarId,
              createdById: f.userId,
              title: tag,
              startDate: deletedAt,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "App":
      return {
        id: (
          await prisma.app.create({
            data: {
              workspaceId: f.workspaceId,
              slug: `app-${tag}`,
              name: tag,
              color: "#7C6FF7",
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "AppInstanceRecord":
      return {
        id: (
          await prisma.appInstanceRecord.create({
            data: { appId: f.appId, name: tag, createdById: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "Whiteboard":
      return {
        id: (
          await prisma.whiteboard.create({
            data: { workspaceId: f.workspaceId, title: tag, ownerId: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "DiagramFolder":
      return {
        id: (
          await prisma.diagramFolder.create({
            data: { workspaceId: f.workspaceId, name: tag, ownerId: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "WhiteboardFolder":
      return {
        id: (
          await prisma.whiteboardFolder.create({
            data: { workspaceId: f.workspaceId, name: tag, ownerId: f.userId, deletedAt },
          })
        ).id,
        filePath: null,
      };
    case "DataTableApi":
      return {
        id: (
          await prisma.dataTableApi.create({
            data: {
              workspaceId: f.workspaceId,
              tableId: f.baseTableId,
              name: tag,
              token: `tok-${tag}`,
              accessMode: "read",
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    case "Formula":
      return {
        id: (
          await prisma.formula.create({
            data: {
              workspaceId: f.workspaceId,
              name: tag,
              slug: `formula-${tag}`,
              template: "{{ 1 + 1 }}",
              token: `ftok-${tag}`,
              ownerId: f.userId,
              createdById: f.userId,
              deletedAt,
            },
          })
        ).id,
        filePath: null,
      };
    default:
      throw new Error(`no fixture for soft-deletable model ${model}`);
  }
}

// Populated per test by seedBase(); createSoftDeleted reads it.
let fixtures: BaseFixtures;

beforeEach(async () => {
  // The shared setup's resetDb truncates the tenancy roots; BillingEvent is
  // not in its list. BillingPlan is deliberately NOT truncated: the plan
  // catalog (FREE, PRO, … with their real limits) is seeded by a migration,
  // and wiping it here broke every later suite in the same run that needs a
  // plan (seen 2026-12-12: four account-closure cases failed after this file).
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "BillingEvent" RESTART IDENTITY CASCADE`);
  await prisma.systemSettings.deleteMany({ where: { key: CUT_OVER_KEY } });
  await mkdir(TEST_UPLOAD_DIR, { recursive: true });
  fixtures = await seedBase();
});

describe("soft-delete purge worker", () => {
  it("the schema's soft-deletable models are exactly the expected 37", () => {
    expect(
      SOFT_DELETABLE_MODELS.sort(),
      "packages/db/prisma/schema.prisma gained or lost a deletedAt column — update the purge worker's model list",
    ).toEqual(EXPECTED_SOFT_DELETABLE);
  });

  it("purges a row deleted 31 days ago after the cut-over and keeps a pre-cut-over row until day 90, for every soft-deletable model", async () => {
    const now = Date.now();
    // 45 days ago: the due row (31d) was deleted AFTER it, the stale row (60d) BEFORE it.
    await setCutOver(new Date(now - 45 * DAY_MS));

    const rows: Array<{ model: string; due: SoftDeletedRow; pre: SoftDeletedRow }> = [];
    for (const model of EXPECTED_SOFT_DELETABLE) {
      // User is soft-deletable in the schema but NEVER purged (data-model step
      // 5, which overrides T121's literal "for each … is purged"); it has its
      // own dedicated test below.
      if (model === "User") continue;
      rows.push({
        model,
        due: await createSoftDeleted(model, new Date(now - 31 * DAY_MS), `due-${model}-${randomUUID().slice(0, 8)}`),
        pre: await createSoftDeleted(model, new Date(now - 60 * DAY_MS), `pre-${model}-${randomUUID().slice(0, 8)}`),
      });
    }

    const result = await runSoftDeletePurgeNow();

    for (const { model, due, pre } of rows) {
      expect(
        await rowExists(model, due.id),
        `${model}: a row deleted 31 days ago, after the cut-over, must be purged`,
      ).toBe(false);
      expect(
        await rowExists(model, pre.id),
        `${model}: a row deleted before the cut-over must stay until day 90`,
      ).toBe(true);
    }

    // The attachment's stored file goes with its row (storage service).
    const attachmentRow = rows.find((r) => r.model === "Attachment");
    expect(attachmentRow).toBeDefined();
    expect(
      await fileExists(attachmentRow!.due.filePath!),
      "the purged attachment's stored file must be deleted",
    ).toBe(false);
    expect(
      await fileExists(attachmentRow!.pre.filePath!),
      "the surviving attachment's stored file must stay",
    ).toBe(true);

    expect(result.failures).toEqual([]);
  });

  it("never purges users, however old their soft delete is", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const due = await createSoftDeleted("User", new Date(now - 31 * DAY_MS), `udue-${randomUUID().slice(0, 8)}`);
    const ancient = await prisma.user.create({
      data: {
        clerkId: `clerk_${randomUUID().slice(0, 8)}`,
        email: `ancient-${randomUUID().slice(0, 8)}@test.local`,
        deletedAt: new Date(now - 365 * DAY_MS),
      },
    });

    await runSoftDeletePurgeNow();

    expect(await rowExists("User", due.id), "users are never hard-deleted").toBe(true);
    expect(await rowExists("User", ancient.id), "users are never hard-deleted").toBe(true);
  });

  // Cloud: rows deleted under the old 90-day promise keep it. A self-hosted installation never made that
  // promise, so its first run records the cut-over at the start of time (spec 081, third proof walk).
  it.skipIf(!HAS_CLOUD_TREE)("on first run sets purge_cutover_at so existing soft-deleted rows keep their 90-day window", async () => {
    const now = Date.now();
    await setCutOver(null); // no cut-over stored yet
    const recent = await createSoftDeleted("Comment", new Date(now - 31 * DAY_MS), `r1-${randomUUID().slice(0, 8)}`);
    const stale = await createSoftDeleted("Comment", new Date(now - 91 * DAY_MS), `r2-${randomUUID().slice(0, 8)}`);

    await runSoftDeletePurgeNow();

    const stored = await prisma.systemSettings.findUnique({ where: { key: CUT_OVER_KEY } });
    expect(stored, "first run must record purge_cutover_at in SystemSettings").not.toBeNull();
    expect(typeof stored!.value).toBe("string");
    expect(
      await rowExists("Comment", recent.id),
      "a row deleted 31 days ago is BEFORE the first-run cut-over → stays until day 90",
    ).toBe(true);
    expect(
      await rowExists("Comment", stale.id),
      "a row deleted 91 days ago is past the 90-day window even before the cut-over",
    ).toBe(false);
  });

  it.skipIf(HAS_CLOUD_TREE)("on a self-hosted installation the first run gives every row 30 days, as the screens say", async () => {
    const now = Date.now();
    await setCutOver(null);
    const recent = await createSoftDeleted("Comment", new Date(now - 31 * DAY_MS), `c1-${randomUUID().slice(0, 8)}`);
    const young = await createSoftDeleted("Comment", new Date(now - 29 * DAY_MS), `c2-${randomUUID().slice(0, 8)}`);

    await runSoftDeletePurgeNow();

    const stored = await prisma.systemSettings.findUnique({ where: { key: CUT_OVER_KEY } });
    expect(stored, "first run must record purge_cutover_at").not.toBeNull();
    expect(new Date(String(stored!.value)).getTime()).toBe(0);
    expect(await rowExists("Comment", recent.id), "deleted 31 days ago: gone").toBe(false);
    expect(await rowExists("Comment", young.id), "deleted 29 days ago: kept").toBe(true);
  });

  it("anonymises a company with billing history: name and slug replaced, members removed, billing rows remain", async () => {
    const now = Date.now();
    const n = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: { name: "BillingCo", slug: `billing-co-${n}`, deletedAt: new Date(now - 31 * DAY_MS) },
    });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: fixtures.userId },
    });
    const sub = await prisma.subscription.create({
      data: {
        companyId: company.id,
        planKey: "PRO",
        interval: "MONTH",
        currency: "USD",
        quantity: 3,
        // Ended: a company whose subscription is still live is not touched
        // (see "leaves a due company with a live subscription untouched").
        status: "CANCELED",
        endedAt: new Date(now - 40 * DAY_MS),
        stripeCustomerId: `cus_${n}`,
        stripeSubscriptionId: `sub_${n}`,
        stripeSubscriptionItemId: `si_${n}`,
        stripePriceId: `price_${n}`,
        currentPeriodEnd: new Date(now + 30 * DAY_MS),
      },
    });
    const event = await prisma.billingEvent.create({
      data: { id: `evt_${n}`, type: "invoice.paid", livemode: false, companyId: company.id },
    });
    const audit = await prisma.billingAuditLog.create({
      data: { companyId: company.id, actorType: "SYSTEM", action: "plan.changed" },
    });

    await setCutOver(new Date(now - 45 * DAY_MS));
    await runSoftDeletePurgeNow();

    const after = await prisma.company.findUnique({ where: { id: company.id } });
    expect(after, "a company with billing history is never deleted").not.toBeNull();
    expect(after!.name, "the company name must be replaced").not.toBe("BillingCo");
    expect(after!.slug, "the company slug must be replaced").not.toBe(`billing-co-${n}`);
    expect(await prisma.companyMember.count({ where: { companyId: company.id } })).toBe(0);
    expect(await prisma.subscription.count({ where: { id: sub.id } }), "billing rows remain").toBe(1);
    expect(await prisma.billingEvent.count({ where: { id: event.id } }), "billing rows remain").toBe(1);
    expect(await prisma.billingAuditLog.count({ where: { id: audit.id } }), "billing rows remain").toBe(1);
  });

  it("hard-deletes a due company with no billing history and no remaining workspace", async () => {
    const now = Date.now();
    const n = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: { name: "BareCo", slug: `bare-co-${n}`, deletedAt: new Date(now - 31 * DAY_MS) },
    });
    await setCutOver(new Date(now - 45 * DAY_MS));

    await runSoftDeletePurgeNow();

    expect(await rowExists("Company", company.id)).toBe(false);
  });

  it("leaves a due company that still has a workspace untouched", async () => {
    const now = Date.now();
    const n = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: { name: "LiveCo", slug: `live-co-${n}`, deletedAt: new Date(now - 31 * DAY_MS) },
    });
    await prisma.workspace.create({
      data: { name: "Still here", slug: `live-ws-${n}`, companyId: company.id },
    });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: fixtures.userId },
    });
    await setCutOver(new Date(now - 45 * DAY_MS));

    await runSoftDeletePurgeNow();

    const after = await prisma.company.findUnique({ where: { id: company.id } });
    expect(after, "a company with a remaining workspace is not purged").not.toBeNull();
    expect(after!.name).toBe("LiveCo");
    expect(await prisma.companyMember.count({ where: { companyId: company.id } })).toBe(1);
  });

  it("reports a failing model and still purges the others", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const dueComment = await createSoftDeleted("Comment", new Date(now - 31 * DAY_MS), `fc-${randomUUID().slice(0, 8)}`);
    const dueItem = await createSoftDeleted("ChecklistItem", new Date(now - 31 * DAY_MS), `fi-${randomUUID().slice(0, 8)}`);

    // The worker uses the @axon/db singleton, not setup.ts's client — the spy
    // must sit on the instance the sweep actually calls.
    const spy = vi.spyOn(workerPrisma.comment, "deleteMany").mockRejectedValue(new Error("simulated failure"));
    try {
      const result = await runSoftDeletePurgeNow();
      expect(result.failures.map((x) => x.model)).toContain("Comment");
      expect(
        await rowExists("Comment", dueComment.id),
        "the failed model's row is not purged",
      ).toBe(true);
      expect(
        await rowExists("ChecklistItem", dueItem.id),
        "a failure on one model must not stop the others",
      ).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

// ─── Review additions (orchestrator, 2026-12-12) ─────────────────────────────
// Each case below failed against the first version of the worker.
describe("soft-delete purge worker — files, paying companies and report mode", () => {
  async function liveAttachment(data: { taskId?: string; workspaceId?: string }, tag: string) {
    const filePath = path.join(TEST_UPLOAD_DIR, `${tag}.txt`);
    await writeFile(filePath, "stored bytes");
    const row = await prisma.attachment.create({
      data: {
        ...data,
        name: `${tag}.txt`,
        url: `local:${tag}.txt`,
        mimeType: "text/plain",
        sizeBytes: 12,
        storageKey: `local:${tag}.txt`,
        uploadedBy: fixtures.userId,
      },
    });
    return { row, filePath };
  }

  it("removes the stored file of an attachment that goes with a purged task", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const task = await prisma.task.create({
      data: {
        workspaceId: fixtures.workspaceId,
        projectId: fixtures.projectId,
        title: "deleted with a file",
        status: "TODO",
        creatorId: fixtures.userId,
        deletedAt: new Date(now - 31 * DAY_MS),
      },
    });
    // The attachment itself was never soft-deleted: it disappears only
    // because the task's permanent delete cascades to it.
    const { row, filePath } = await liveAttachment({ taskId: task.id, workspaceId: fixtures.workspaceId }, `tf-${randomUUID().slice(0, 8)}`);

    await runSoftDeletePurgeNow();

    expect(await rowExists("Task", task.id)).toBe(false);
    expect(await rowExists("Attachment", row.id)).toBe(false);
    expect(await fileExists(filePath), "the file must not stay in the store without a row").toBe(false);
  });

  it("removes the stored files of a purged workspace, including files attached to no task", async () => {
    const now = Date.now();
    const n = randomUUID().slice(0, 8);
    await setCutOver(new Date(now - 45 * DAY_MS));
    const ws = await prisma.workspace.create({
      data: {
        name: `gone-${n}`,
        slug: `gone-${n}`,
        companyId: fixtures.companyId,
        deletedAt: new Date(now - 31 * DAY_MS),
      },
    });
    const { row, filePath } = await liveAttachment({ workspaceId: ws.id }, `wf-${n}`);
    const other = await liveAttachment({ workspaceId: fixtures.workspaceId }, `keep-${n}`);

    await runSoftDeletePurgeNow();

    expect(await rowExists("Workspace", ws.id)).toBe(false);
    expect(await rowExists("Attachment", row.id)).toBe(false);
    expect(await fileExists(filePath)).toBe(false);
    expect(await rowExists("Attachment", other.row.id), "a live workspace's file row stays").toBe(true);
    expect(await fileExists(other.filePath), "a live workspace's file stays").toBe(true);
  });

  it("leaves a due company with a live subscription untouched and reports it", async () => {
    const now = Date.now();
    const n = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: { name: "StillPaying", slug: `still-paying-${n}`, deletedAt: new Date(now - 31 * DAY_MS) },
    });
    await prisma.companyMember.create({ data: { companyId: company.id, userId: fixtures.userId } });
    await prisma.subscription.create({
      data: {
        companyId: company.id,
        planKey: "PRO",
        interval: "MONTH",
        currency: "USD",
        quantity: 1,
        status: "ACTIVE",
        stripeCustomerId: `cus_${n}`,
        stripeSubscriptionId: `sub_${n}`,
        stripeSubscriptionItemId: `si_${n}`,
        stripePriceId: `price_${n}`,
        currentPeriodEnd: new Date(now + 30 * DAY_MS),
      },
    });
    await setCutOver(new Date(now - 45 * DAY_MS));

    const result = await runSoftDeletePurgeNow();

    const after = await prisma.company.findUnique({ where: { id: company.id } });
    expect(after?.name).toBe("StillPaying");
    expect(await prisma.companyMember.count({ where: { companyId: company.id } })).toBe(1);
    expect(result.failures.some((x) => x.model === "Company" && /live subscription/.test(x.message))).toBe(true);
  });

  it("does not process an already-anonymised company again on the next run", async () => {
    const now = Date.now();
    const n = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: { name: "OnceOnly", slug: `once-only-${n}`, deletedAt: new Date(now - 31 * DAY_MS) },
    });
    await prisma.billingAuditLog.create({
      data: { companyId: company.id, actorType: "SYSTEM", action: "plan.changed" },
    });
    await setCutOver(new Date(now - 45 * DAY_MS));

    const first = await runSoftDeletePurgeNow();
    const second = await runSoftDeletePurgeNow();

    expect(first.counts["Company (anonymised)"]).toBe(1);
    expect(second.counts["Company (anonymised)"]).toBeUndefined();
  });

  it("SOFT_DELETE_PURGE_MODE=report counts what is due and deletes nothing, not even files", async () => {
    const now = Date.now();
    const n = randomUUID().slice(0, 8);
    await setCutOver(new Date(now - 45 * DAY_MS));
    const due = await createSoftDeleted("Comment", new Date(now - 31 * DAY_MS), `rc-${n}`);
    const dueFile = await createSoftDeleted("Attachment", new Date(now - 31 * DAY_MS), `rf-${n}`);
    const ws = await prisma.workspace.create({
      data: { name: `rw-${n}`, slug: `rw-${n}`, companyId: fixtures.companyId, deletedAt: new Date(now - 31 * DAY_MS) },
    });
    process.env["SOFT_DELETE_PURGE_MODE"] = "report";
    try {
      const result = await runSoftDeletePurgeNow();

      expect(result.mode).toBe("report");
      expect(result.counts["Comment"]).toBe(1);
      expect(result.counts["Attachment"]).toBe(1);
      expect(result.counts["Workspace"]).toBe(1);
      expect(await rowExists("Comment", due.id)).toBe(true);
      expect(await rowExists("Attachment", dueFile.id)).toBe(true);
      expect(await rowExists("Workspace", ws.id)).toBe(true);
      expect(await fileExists(path.join(TEST_UPLOAD_DIR, `rf-${n}.txt`))).toBe(true);
    } finally {
      delete process.env["SOFT_DELETE_PURGE_MODE"];
    }
  });
});

// Spec 079 T054 (R-C5): kept originals of page blocks (`PageBlockLegacy`, no
// foreign key) go 30 days after they were saved, and with their page when the
// page is permanently deleted. The worker touches no other row for them.
describe("soft-delete purge worker — kept originals of page blocks (spec 079 T054)", () => {
  async function page(data: { workspaceId?: string; deletedAt?: Date | null; parentPageId?: string } = {}) {
    return prisma.page.create({
      data: {
        workspaceId: data.workspaceId ?? fixtures.workspaceId,
        title: "Kept originals",
        ownerId: fixtures.userId,
        deletedAt: data.deletedAt ?? null,
        ...(data.parentPageId ? { parentPageId: data.parentPageId } : {}),
      },
    });
  }

  async function keptOriginal(pageId: string, savedAt: Date): Promise<string> {
    const blockId = `blk-${randomUUID()}`;
    await prisma.pageBlockLegacy.create({
      data: { blockId, pageId, row: { id: blockId, pageId, type: "paragraph", content: "old" }, savedAt },
    });
    return blockId;
  }

  async function keptExists(blockId: string): Promise<boolean> {
    return (await prisma.pageBlockLegacy.count({ where: { blockId } })) === 1;
  }

  it("a kept original saved 31 days ago is deleted; one saved 29 days ago stays, and so does its page", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const live = await page();
    const old = await keptOriginal(live.id, new Date(now - 31 * DAY_MS));
    const young = await keptOriginal(live.id, new Date(now - 29 * DAY_MS));

    const result = await runSoftDeletePurgeNow();

    expect(await keptExists(old)).toBe(false);
    expect(await keptExists(young)).toBe(true);
    expect(await rowExists("Page", live.id)).toBe(true);
    expect(result.counts["PageBlockLegacy"]).toBe(1);
  });

  it("a page permanently deleted by the purge takes its kept originals, and those of the child pages that go with it", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const parent = await page({ deletedAt: new Date(now - 31 * DAY_MS) });
    const child = await page({ parentPageId: parent.id });
    const other = await page();
    const ofParent = await keptOriginal(parent.id, new Date());
    const ofChild = await keptOriginal(child.id, new Date());
    const ofOther = await keptOriginal(other.id, new Date());

    await runSoftDeletePurgeNow();

    expect(await rowExists("Page", parent.id)).toBe(false);
    expect(await rowExists("Page", child.id)).toBe(false);
    expect(await keptExists(ofParent)).toBe(false);
    expect(await keptExists(ofChild)).toBe(false);
    expect(await keptExists(ofOther)).toBe(true);
  });

  it("a soft-deleted page that is not yet due keeps its kept originals", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const notDue = await page({ deletedAt: new Date(now - 5 * DAY_MS) });
    const kept = await keptOriginal(notDue.id, new Date());

    await runSoftDeletePurgeNow();

    expect(await rowExists("Page", notDue.id)).toBe(true);
    expect(await keptExists(kept)).toBe(true);
  });

  it("a purged workspace leaves no kept original of its pages", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const ws = await prisma.workspace.create({
      data: { name: "gone", slug: `gone-${randomUUID().slice(0, 8)}`, companyId: fixtures.companyId, deletedAt: new Date(now - 31 * DAY_MS) },
    });
    const inside = await page({ workspaceId: ws.id });
    const kept = await keptOriginal(inside.id, new Date());

    await runSoftDeletePurgeNow();

    expect(await rowExists("Workspace", ws.id)).toBe(false);
    expect(await keptExists(kept)).toBe(false);
  });

  it("a kept original whose page was permanently deleted by any other path is removed", async () => {
    const orphan = await keptOriginal(`page-${randomUUID()}`, new Date());
    const live = await page();
    const kept = await keptOriginal(live.id, new Date());

    const result = await runSoftDeletePurgeNow();

    expect(await keptExists(orphan)).toBe(false);
    expect(await keptExists(kept)).toBe(true);
    expect(result.counts["PageBlockLegacy"]).toBe(1);
  });

  it("the page and workspace deletes take the kept originals in their own transaction, without the end-of-run sweep", async () => {
    const parent = await page();
    const child = await page({ parentPageId: parent.id });
    const stays = await page();
    const ws = await prisma.workspace.create({
      data: { name: "direct", slug: `direct-${randomUUID().slice(0, 8)}`, companyId: fixtures.companyId },
    });
    const inWs = await page({ workspaceId: ws.id });
    const kept = {
      parent: await keptOriginal(parent.id, new Date()),
      child: await keptOriginal(child.id, new Date()),
      stays: await keptOriginal(stays.id, new Date()),
      inWs: await keptOriginal(inWs.id, new Date()),
    };

    const pages = await deletePagesWithKeptOriginals(workerPrisma, { id: parent.id });
    const workspaces = await deleteWorkspacesWithKeptOriginals(workerPrisma, { id: ws.id });

    expect(pages).toEqual({ pages: 1, keptOriginals: 2 });
    expect(workspaces).toEqual({ workspaces: 1, keptOriginals: 1 });
    expect(await keptExists(kept.parent)).toBe(false);
    expect(await keptExists(kept.child)).toBe(false);
    expect(await keptExists(kept.inWs)).toBe(false);
    expect(await keptExists(kept.stays)).toBe(true);
  });

  it("SOFT_DELETE_PURGE_MODE=report counts the kept originals that are due and deletes none", async () => {
    const now = Date.now();
    await setCutOver(new Date(now - 45 * DAY_MS));
    const live = await page();
    const old = await keptOriginal(live.id, new Date(now - 31 * DAY_MS));
    const orphan = await keptOriginal(`page-${randomUUID()}`, new Date());
    const due = await page({ deletedAt: new Date(now - 31 * DAY_MS) });
    const withDue = await keptOriginal(due.id, new Date());
    process.env["SOFT_DELETE_PURGE_MODE"] = "report";
    try {
      const result = await runSoftDeletePurgeNow();

      expect(result.mode).toBe("report");
      expect(result.counts["PageBlockLegacy"]).toBe(3);
      for (const id of [old, orphan, withDue]) expect(await keptExists(id)).toBe(true);
      expect(await rowExists("Page", due.id)).toBe(true);
    } finally {
      delete process.env["SOFT_DELETE_PURGE_MODE"];
    }
  });
});

afterAll(async () => {
  await rm(TEST_UPLOAD_DIR, { recursive: true, force: true });
});

describe("soft-delete purge worker — saved figures of reports (spec 084)", () => {
  const today = new Date(new Date().toISOString().slice(0, 10));
  const yearsAgo = (years: number, days: number) => {
    const day = new Date(today);
    day.setUTCFullYear(day.getUTCFullYear() - years);
    day.setUTCDate(day.getUTCDate() - days);
    return day;
  };

  async function savedReport() {
    const base = await seedBase();
    await setCutOver(new Date(Date.now() - 200 * DAY_MS));
    const report = await prisma.report.create({ data: { workspaceId: base.workspaceId, name: "R", createdById: base.userId } });
    await prisma.reportSchedule.create({ data: { reportId: report.id, nextRunAt: new Date() } });
    const old = new Date(Date.now() - 2 * DAY_MS);
    const [used, unused, fresh] = await Promise.all(
      [["a", old], ["b", old], ["c", new Date()]].map(([scopeKey, createdAt]) =>
        prisma.reportSnapshotScope.create({ data: { workspaceId: base.workspaceId, scopeKey: scopeKey as string, projectIds: [], createdAt } }),
      ),
    );
    for (const [snapshotDate, scopeId] of [[yearsAgo(2, 1), unused!.id], [yearsAgo(2, 0), used!.id]] as const) {
      await prisma.reportSnapshot.create({
        data: {
          reportId: report.id, snapshotDate,
          tiles: { create: { widgetId: "w", title: "T", widgetType: "NUMBER_TILE", config: {}, gridX: 0, gridY: 0, gridW: 1, gridH: 1, settingsKey: "k", status: "ok", scopeId } },
        },
      });
    }
    return { report, scopes: [used!.id, fresh!.id].sort() };
  }

  it("deletes days more than two years ago and lists of projects that nothing uses", async () => {
    const { scopes } = await savedReport();
    expect((await runSoftDeletePurgeNow()).counts).toMatchObject({ ReportSnapshot: 1 });
    expect((await prisma.reportSnapshot.findMany()).map((s) => s.snapshotDate)).toEqual([yearsAgo(2, 0)]);
    expect((await prisma.reportSnapshotScope.findMany()).map((s) => s.id).sort()).toEqual(scopes);
  });

  it("SOFT_DELETE_PURGE_MODE=report counts them and deletes nothing", async () => {
    await savedReport();
    process.env["SOFT_DELETE_PURGE_MODE"] = "report";
    try {
      expect((await runSoftDeletePurgeNow()).counts).toMatchObject({ ReportSnapshot: 1 });
    } finally {
      delete process.env["SOFT_DELETE_PURGE_MODE"];
    }
    expect([await prisma.reportSnapshot.count(), await prisma.reportSnapshotScope.count()]).toEqual([2, 3]);
  });

  it("a report deleted for good takes its schedule and everything saved with it", async () => {
    const { report } = await savedReport();
    await prisma.report.update({ where: { id: report.id }, data: { deletedAt: new Date(Date.now() - 40 * DAY_MS) } });
    await runSoftDeletePurgeNow();
    expect([await prisma.report.count({ where: { id: report.id } }), await prisma.reportSchedule.count(), await prisma.reportSnapshot.count(), await prisma.reportSnapshotTile.count()]).toEqual([0, 0, 0, 0]);
  });
});
