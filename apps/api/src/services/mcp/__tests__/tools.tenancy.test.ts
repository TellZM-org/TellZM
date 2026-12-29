import { describe, it, expect, vi, beforeEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { noteRightAsked } from "../../../lib/right-asked.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

/**
 * Security — every MCP tool module must refuse ids from another workspace
 * (spec 078, T071).
 *
 * The MCP connection is bound to ONE workspace (`connection.workspaceId`).
 * The generic gate (`assertMcpAccess`) only checks the CALLER (workspace MCP
 * switch, role capability, revoked tools, scope) — never whether the row a
 * tool was handed belongs to that workspace. The pages / spaces / space-media
 * families are covered by `mcp-server-pages-tenancy.test.ts` and
 * `mcp-space-tools-tenancy.test.ts`; this file covers EVERY other module.
 *
 * For each module: one READ tool and one WRITE tool (the most destructive
 * available) that take the id of an existing row. The attack connects as
 * world.b's owner (bound to B's workspace) and addresses a row seeded in A —
 * the call must refuse, leak nothing (a unique secret is planted in A's rows),
 * and leave A's row unchanged. The SAME call made by A's owner against A's own
 * row must still succeed (the guard must not over-reject). Modules whose tools
 * take no row id of their own (audit has no write tools; diagram-folders has
 * no read-by-id tool) note that in the case list.
 *
 * No MCP tool takes an explicit workspace id argument — every workspace id in
 * the tool layer comes from the connection — so there is no separate
 * "foreign workspace id" case to run (verified by grep across tools/*.tools.ts).
 */

// The diagram services sign thumbnail URLs (feature work in flight); the
// signing key derives from ENCRYPTION_KEY (hex). Env-only pin — same pattern
// as the THUMBNAIL_DIR pin in __tests__/setup.ts.
if (!process.env["ENCRYPTION_KEY"]) {
  process.env["ENCRYPTION_KEY"] = "aa".repeat(32);
}

const { hasCapabilityMock } = vi.hoisted(() => ({
  hasCapabilityMock: vi.fn(async (): Promise<boolean> => true),
}));

vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return {
    ...actual,
    getMcpLimits: vi.fn(async () => ({
      allowMcpConnections: true,
      maxMcpConnections: 5,
      mcpRateLimitPerMinute: 6000,
      mcpAllowWriteScopes: true,
    })),
  };
});
// The scope of a right ("own", "team") is not under test here: every caller holds it fully.
vi.mock("../../permission-resolver.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../permission-resolver.service.js")>()),
  hasCapability: async (_prisma: unknown, _userId: string, _workspaceId: string, right: string) => {
    noteRightAsked(right);
    return hasCapabilityMock();
  },
  decideScopedAccess: async () => "allowed",
}));
vi.mock("../audit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../audit.js")>();
  return { ...actual, recordInvocation: vi.fn(async () => {}) };
});
vi.mock("../../entity-snapshot/mcp-versioned-tools.js", () => ({
  maybeSnapshotAfterMcpTool: vi.fn(async () => {}),
}));

type Content = Array<{ type: string; text?: string }>;
type ToolRes = { isError?: boolean; content: Content; _meta?: { error?: { code?: string } } };
const asText = (r: ToolRes): string => r.content.find((c) => c.type === "text")?.text ?? "";
const errCode = (r: ToolRes): string | undefined => r._meta?.error?.code;

const ALL_SCOPES = [
  "tasks.read", "tasks.write",
  "projects.read", "projects.write",
  "routines.read", "routines.write",
  "datapoints.read", "datapoints.write",
  "base.read", "base.write",
  "reports.read", "reports.write",
  "gtd.read", "gtd.write",
  "pages.read", "pages.write",
  "forms.read", "forms.write",
  "calendar.read", "calendar.write",
  "apps.read", "apps.write",
  "teams.read", "teams.write",
  "diagrams.read", "diagrams.write",
  "audit.read",
  "space.read", "space.write",
];

function connectionFor(userId: string, workspaceId: string): ResolvedConnection {
  return {
    id: `conn_${workspaceId}`, userId, workspaceId, oauthClientId: "client_1",
    scopes: ALL_SCOPES, workspacePolicyMode: null, workspacePolicyIds: [],
    createdAt: new Date(), accessTokenExpiresAt: new Date(Date.now() + 3600_000), revokedAt: null,
    accessTokenHash: "h", refreshTokenHash: "r", refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
    lastUsedAt: null, label: null, resourceFilter: null, revokedTools: [], toolProfile: null,
    oauthClient: { vendor: "anthropic", name: "Claude" },
  };
}

async function connect(userId: string, workspaceId: string): Promise<Client> {
  const server = await buildMcpServer(connectionFor(userId, workspaceId), { prisma });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown>): Promise<ToolRes> =>
  (await c.callTool({ name, arguments: args })) as unknown as ToolRes;

// ─── Seeding ─────────────────────────────────────────────────────────────────

type VictimRows = {
  workspaceId: string;
  ownerId: string;
  projectId: string;
  sectionId: string;
  taskId: string;
  checklistItemId: string;
  teamId: string;
  tableId: string;
  nameFieldId: string;
  relFieldId: string;
  recordId: string;
  tagId: string;
  bucketId: string;
  roleId: string;
  roleName: string;
  gtdTableId: string;
  gtdFieldId: string;
  gtdRecordId: string;
  reportId: string;
  reportWidgetId: string;
  routineId: string;
  routineTaskId: string;
  routineRunId: string;
  routineRunTaskId: string;
  subCalendarId: string;
  calendarEventId: string;
  whiteboardFolderId: string;
  whiteboardId: string;
  pageId: string;
  page2Id: string;
  pageBlockId: string;
  pageBlockParentId: string;
  spaceId: string;
  wikiId: string;
  wikiPageId: string;
  formId: string;
  formSubmissionId: string;
  formProcessTemplateId: string;
  formProcessInstanceId: string;
  appId: string;
};

async function seedVictimRows(wsId: string, ownerId: string, secret: string): Promise<VictimRows> {
  const project = await prisma.project.create({
    data: { workspaceId: wsId, name: `Project ${secret}`, slug: `pr-${secret}`, updatedAt: new Date() },
  });
  const section = await prisma.section.create({
    data: { projectId: project.id, name: `Section ${secret}`, sortOrder: 0 },
  });
  const task = await prisma.task.create({
    data: { projectId: project.id, workspaceId: wsId, title: `Task ${secret}`, status: "todo", creatorId: ownerId },
  });
  const checklistItem = await prisma.checklistItem.create({
    data: { taskId: task.id, title: `Check ${secret}`, sortOrder: 0 },
  });
  const team = await prisma.team.create({
    data: { workspaceId: wsId, name: `Team ${secret}` },
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: `Table ${secret}`, createdById: ownerId, updatedAt: new Date() },
  });
  const nameField = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
  });
  const relField = await prisma.baseField.create({
    data: {
      tableId: table.id, name: "Rel", type: "relation", position: 1,
      config: { type: "relation", targetTableId: table.id, cardinality: "single" } as Prisma.InputJsonValue,
    },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: nameField.id } });
  const tag = await prisma.tag.create({
    data: { workspaceId: wsId, name: `Tag ${secret}`, color: "#7C6FF7" },
  });
  const bucket = await prisma.bucket.create({
    data: { userId: ownerId, name: `Bucket ${secret}`, sortOrder: 0 },
  });
  const role = await prisma.workspaceRole.create({
    data: { workspaceId: wsId, name: `Custom ${secret}`, isBuiltIn: false, capabilities: {} as Prisma.InputJsonValue },
  });
  const record = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: ownerId, values: { [nameField.id]: secret } as Prisma.InputJsonValue },
  });

  const gtdTable = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "GTD", createdById: ownerId, updatedAt: new Date(), isSystemGtd: true },
  });
  const gtdField = await prisma.baseField.create({
    data: { tableId: gtdTable.id, name: "Title", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
  });
  await prisma.baseTable.update({ where: { id: gtdTable.id }, data: { primaryFieldId: gtdField.id } });
  const gtdRecord = await prisma.baseRecord.create({
    data: { tableId: gtdTable.id, createdById: ownerId, values: { [gtdField.id]: secret } as Prisma.InputJsonValue },
  });

  const report = await prisma.report.create({
    data: { workspaceId: wsId, name: `Report ${secret}`, createdById: ownerId },
  });
  const reportWidget = await prisma.reportWidget.create({
    data: {
      reportId: report.id, title: "W", widgetType: "NUMBER_TILE",
      config: { sourceKind: "projects", metric: "task_count", timeRange: { preset: "last_30_days" } } as Prisma.InputJsonValue,
    },
  });

  const routine = await prisma.routine.create({
    data: {
      workspaceId: wsId, creatorId: ownerId, name: `Routine ${secret}`,
      frequency: "WEEKLY", startDate: new Date(),
    },
  });
  const routineTask = await prisma.routineTask.create({
    data: { routineId: routine.id, title: `Step ${secret}` },
  });
  const routineRun = await prisma.routineRun.create({
    data: { routineId: routine.id, status: "PENDING", scheduledAt: new Date() },
  });
  const routineRunTask = await prisma.routineRunTask.create({
    data: { runId: routineRun.id, routineTaskId: routineTask.id },
  });

  const subCalendar = await prisma.subCalendar.create({
    data: {
      workspaceId: wsId, createdById: ownerId, name: `Calendar ${secret}`,
      color: "#7C6FF7", scope: "WORKSPACE",
    },
  });
  const calendarEvent = await prisma.calendarEvent.create({
    data: {
      subCalendarId: subCalendar.id, createdById: ownerId, title: `Event ${secret}`,
      startDate: new Date("2026-12-11"),
    },
  });

  const whiteboardFolder = await prisma.whiteboardFolder.create({
    data: { workspaceId: wsId, name: `Folder ${secret}`, ownerId },
  });
  const whiteboard = await prisma.whiteboard.create({
    data: { workspaceId: wsId, title: `Board ${secret}`, ownerId },
  });

  const page = await prisma.page.create({
    data: { workspaceId: wsId, title: `Page ${secret}`, ownerId },
  });
  const page2 = await prisma.page.create({
    data: { workspaceId: wsId, title: `Page2 ${secret}`, ownerId },
  });
  const pageBlockParent = await prisma.pageBlock.create({
    data: { pageId: page.id, type: "paragraph", position: 0, createdById: ownerId },
  });
  const pageBlock = await prisma.pageBlock.create({
    data: { pageId: page.id, type: "paragraph", position: 1, parentBlockId: pageBlockParent.id, createdById: ownerId },
  });
  const space = await prisma.space.create({
    data: { workspaceId: wsId, tableId: table.id, name: `Space ${secret}`, slug: `sp-${secret}`, createdById: ownerId },
  });
  const wiki = await prisma.wiki.create({
    data: { workspaceId: wsId, name: `Wiki ${secret}`, homePageId: page.id, createdById: ownerId },
  });
  const wikiPage = await prisma.wikiPage.create({
    data: { wikiId: wiki.id, pageId: page.id, sortOrder: 0 },
  });

  const form = await prisma.form.create({
    data: {
      workspaceId: wsId, slug: `form-${secret}`, name: `Form ${secret}`,
      tableId: table.id, fields: [] as Prisma.InputJsonValue,
      fieldMappings: [] as Prisma.InputJsonValue, createdById: ownerId, status: "published",
    },
  });
  const formSubmission = await prisma.formSubmission.create({
    data: {
      formId: form.id, values: { name: secret } as Prisma.InputJsonValue,
      targetType: "form", targetId: form.id,
    },
  });

  const template = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: wsId, name: `Process ${secret}`, status: "PUBLISHED",
      triggerFormId: form.id, triggerFormRef: "trigger", masterTableId: table.id,
      nodes: [
        { ref: "trigger", formId: form.id, label: "Trigger", ownerResolver: { type: "user", userId: ownerId } },
        { ref: "review", formId: form.id, label: "Review", ownerResolver: { type: "user", userId: ownerId } },
      ] as Prisma.InputJsonValue,
      edges: [
        { fromRef: "trigger", toRef: "review", trigger: "on_submit", kind: "forward" },
      ] as Prisma.InputJsonValue,
      createdById: ownerId,
    },
  });
  const instance = await prisma.formProcessInstance.create({
    data: {
      templateId: template.id, workspaceId: wsId, masterRecordId: record.id,
      triggeredById: ownerId, status: "ACTIVE",
      activeNodeRefs: ["trigger"] as unknown as Prisma.InputJsonValue,
      nodeStates: [
        { ref: "trigger", status: "active", currentRevision: 0, submissions: [] },
        { ref: "review", status: "pending", currentRevision: 0, submissions: [] },
      ] as unknown as Prisma.InputJsonValue,
    },
  });

  const app = await prisma.app.create({
    data: { workspaceId: wsId, slug: `app-${secret}`, name: `App ${secret}`, color: "#7C6FF7", createdById: ownerId },
  });

  return {
    workspaceId: wsId, ownerId,
    projectId: project.id, sectionId: section.id, taskId: task.id,
    checklistItemId: checklistItem.id, teamId: team.id,
    tableId: table.id, nameFieldId: nameField.id, relFieldId: relField.id, recordId: record.id,
    tagId: tag.id, bucketId: bucket.id, roleId: role.id, roleName: role.name,
    gtdTableId: gtdTable.id, gtdFieldId: gtdField.id, gtdRecordId: gtdRecord.id,
    reportId: report.id, reportWidgetId: reportWidget.id,
    routineId: routine.id, routineTaskId: routineTask.id,
    routineRunId: routineRun.id, routineRunTaskId: routineRunTask.id,
    subCalendarId: subCalendar.id, calendarEventId: calendarEvent.id,
    whiteboardFolderId: whiteboardFolder.id, whiteboardId: whiteboard.id,
    pageId: page.id, page2Id: page2.id, pageBlockId: pageBlock.id,
    pageBlockParentId: pageBlockParent.id, spaceId: space.id,
    wikiId: wiki.id, wikiPageId: wikiPage.id,
    formId: form.id, formSubmissionId: formSubmission.id,
    formProcessTemplateId: template.id, formProcessInstanceId: instance.id,
    appId: app.id,
  };
}

// ─── Case table ──────────────────────────────────────────────────────────────

type Victim = VictimRows;
type World = { a: Victim; bUser: string; bWs: string; secret: string; memberId: string };

type Case = {
  module: string;
  tool: string;
  kind: "read" | "write";
  /** Args addressing A's rows — sent by B's connection; must refuse. */
  attack: (v: Victim) => Record<string, unknown>;
  /** The same call on the caller's OWN rows — sent by A's owner; must succeed. */
  control: (v: Victim, memberId: string) => Record<string, unknown>;
  /** True if A's data was modified/created/deleted by the attack call, or a
   *  foreign id landed in an attacker-owned row. */
  tampered: (v: Victim, secret: string, bws: string) => Promise<boolean>;
};

const CASES: Case[] = [
  // ── tasks ──────────────────────────────────────────────────────────────────
  { module: "tasks", tool: "get_task", kind: "read",
    attack: (v) => ({ taskId: v.taskId }),
    control: (v) => ({ taskId: v.taskId }),
    tampered: async () => false },
  { module: "tasks", tool: "delete_task", kind: "write",
    attack: (v) => ({ taskId: v.taskId }),
    control: (v) => ({ taskId: v.taskId }),
    tampered: async (v) => (await prisma.task.findUniqueOrThrow({ where: { id: v.taskId } })).deletedAt !== null },

  // ── projects ───────────────────────────────────────────────────────────────
  { module: "projects", tool: "get_project", kind: "read",
    attack: (v) => ({ projectId: v.projectId }),
    control: (v) => ({ projectId: v.projectId }),
    tampered: async () => false },
  { module: "projects", tool: "add_project_member", kind: "write",
    attack: (v) => ({ projectId: v.projectId, userId: "cnope000000000000000000" }),
    control: (v, memberId) => ({ projectId: v.projectId, userId: memberId }),
    tampered: async (v) => (await prisma.projectMember.count({ where: { projectId: v.projectId } })) !== 0 },

  // ── base (dynamic data tables) ─────────────────────────────────────────────
  { module: "base", tool: "get_base_record", kind: "read",
    attack: (v) => ({ recordId: v.recordId }),
    control: (v) => ({ recordId: v.recordId }),
    tampered: async () => false },
  { module: "base", tool: "delete_base_record", kind: "write",
    attack: (v) => ({ recordId: v.recordId }),
    control: (v) => ({ recordId: v.recordId }),
    tampered: async (v) => (await prisma.baseRecord.findUniqueOrThrow({ where: { id: v.recordId } })).deletedAt !== null },

  // ── reports ────────────────────────────────────────────────────────────────
  { module: "reports", tool: "get_report", kind: "read",
    attack: (v) => ({ reportId: v.reportId }),
    control: (v) => ({ reportId: v.reportId }),
    tampered: async () => false },
  { module: "reports", tool: "update_report", kind: "write",
    attack: (v) => ({ reportId: v.reportId, name: "defaced" }),
    control: (v) => ({ reportId: v.reportId, name: "mine" }),
    tampered: async (v, secret) => (await prisma.report.findUniqueOrThrow({ where: { id: v.reportId } })).name !== `Report ${secret}` },

  // ── routines ───────────────────────────────────────────────────────────────
  { module: "routines", tool: "get_routine", kind: "read",
    attack: (v) => ({ routineId: v.routineId }),
    control: (v) => ({ routineId: v.routineId }),
    tampered: async () => false },
  { module: "routines", tool: "update_routine", kind: "write",
    attack: (v) => ({ routineId: v.routineId, name: "defaced" }),
    control: (v) => ({ routineId: v.routineId, name: "mine" }),
    tampered: async (v) => (await prisma.routine.findUniqueOrThrow({ where: { id: v.routineId } })).name === "defaced" },

  // ── datapoints ─────────────────────────────────────────────────────────────
  { module: "datapoints", tool: "get_routine_task_values", kind: "read",
    attack: (v) => ({ routineTaskId: v.routineTaskId }),
    control: (v) => ({ routineTaskId: v.routineTaskId }),
    tampered: async () => false },
  { module: "datapoints", tool: "submit_routine_task_value", kind: "write",
    attack: (v) => ({ routineTaskId: v.routineTaskId, value: 42 }),
    control: (v) => ({ routineTaskId: v.routineTaskId, value: 7 }),
    tampered: async (v) => (await prisma.routineRunTask.findUniqueOrThrow({ where: { id: v.routineRunTaskId } })).isCompleted },

  // ── calendar ───────────────────────────────────────────────────────────────
  { module: "calendar", tool: "list_calendar_events", kind: "read",
    attack: (v) => ({ subCalendarId: v.subCalendarId }),
    control: (v) => ({ subCalendarId: v.subCalendarId }),
    tampered: async () => false },
  { module: "calendar", tool: "delete_sub_calendar", kind: "write",
    attack: (v) => ({ subCalendarId: v.subCalendarId }),
    control: (v) => ({ subCalendarId: v.subCalendarId }),
    tampered: async (v) => (await prisma.subCalendar.findUniqueOrThrow({ where: { id: v.subCalendarId } })).deletedAt !== null },

  // ── diagrams ───────────────────────────────────────────────────────────────
  { module: "diagrams", tool: "get_whiteboard", kind: "read",
    attack: (v) => ({ whiteboardId: v.whiteboardId }),
    control: (v) => ({ whiteboardId: v.whiteboardId }),
    tampered: async () => false },
  { module: "diagrams", tool: "delete_whiteboard", kind: "write",
    attack: (v) => ({ whiteboardId: v.whiteboardId }),
    control: (v) => ({ whiteboardId: v.whiteboardId }),
    tampered: async (v) => (await prisma.whiteboard.findUniqueOrThrow({ where: { id: v.whiteboardId } })).deletedAt !== null },

  // ── diagram-folders (no read tool takes a row id; the destructive write is the case) ──
  { module: "diagram-folders", tool: "delete_diagram_folder", kind: "write",
    attack: (v) => ({ kind: "whiteboard", folderId: v.whiteboardFolderId }),
    control: (v) => ({ kind: "whiteboard", folderId: v.whiteboardFolderId }),
    tampered: async (v) => (await prisma.whiteboardFolder.findUniqueOrThrow({ where: { id: v.whiteboardFolderId } })).deletedAt !== null },

  // ── wiki ───────────────────────────────────────────────────────────────────
  { module: "wiki", tool: "get_wiki", kind: "read",
    attack: (v) => ({ wikiId: v.wikiId }),
    control: (v) => ({ wikiId: v.wikiId }),
    tampered: async () => false },
  { module: "wiki", tool: "delete_wiki", kind: "write",
    attack: (v) => ({ wikiId: v.wikiId }),
    control: (v) => ({ wikiId: v.wikiId }),
    tampered: async (v) => (await prisma.wiki.findUnique({ where: { id: v.wikiId } })) === null },

  // ── gtd ────────────────────────────────────────────────────────────────────
  { module: "gtd", tool: "get_gtd_item", kind: "read",
    attack: (v) => ({ itemId: v.gtdRecordId }),
    control: (v) => ({ itemId: v.gtdRecordId }),
    tampered: async () => false },
  { module: "gtd", tool: "delete_gtd_item", kind: "write",
    attack: (v) => ({ itemId: v.gtdRecordId }),
    control: (v) => ({ itemId: v.gtdRecordId }),
    tampered: async (v) => (await prisma.baseRecord.findUniqueOrThrow({ where: { id: v.gtdRecordId } })).deletedAt !== null },

  // ── form ───────────────────────────────────────────────────────────────────
  { module: "form", tool: "forms_get", kind: "read",
    attack: (v) => ({ form_id: v.formId }),
    control: (v) => ({ form_id: v.formId }),
    tampered: async () => false },
  { module: "form", tool: "forms_delete", kind: "write",
    attack: (v) => ({ form_id: v.formId }),
    control: (v) => ({ form_id: v.formId }),
    tampered: async (v) => (await prisma.form.findUniqueOrThrow({ where: { id: v.formId } })).deletedAt !== null },

  // ── form-process ───────────────────────────────────────────────────────────
  { module: "form-process", tool: "get_form_process_instance", kind: "read",
    attack: (v) => ({ instance_id: v.formProcessInstanceId }),
    control: (v) => ({ instance_id: v.formProcessInstanceId }),
    tampered: async () => false },
  { module: "form-process", tool: "cancel_form_process_instance", kind: "write",
    attack: (v) => ({ instance_id: v.formProcessInstanceId }),
    control: (v) => ({ instance_id: v.formProcessInstanceId }),
    tampered: async (v) => (await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: v.formProcessInstanceId } })).status !== "ACTIVE" },

  // ── process ────────────────────────────────────────────────────────────────
  { module: "process", tool: "get_task_guidance", kind: "read",
    attack: (v) => ({ taskId: v.taskId }),
    control: (v) => ({ taskId: v.taskId }),
    tampered: async () => false },
  { module: "process", tool: "flag_checklist_item", kind: "write",
    attack: (v) => ({ itemId: v.checklistItemId, reason: "confusing" }),
    control: (v) => ({ itemId: v.checklistItemId, reason: "unclear" }),
    tampered: async (v) => {
      const item = await prisma.checklistItem.findUniqueOrThrow({ where: { id: v.checklistItemId } });
      const flags = await prisma.checklistFeedbackFlag.count({ where: { checklistItemId: v.checklistItemId } });
      return item.flagCount !== 0 || flags !== 0;
    } },

  // ── apps ───────────────────────────────────────────────────────────────────
  { module: "apps", tool: "get_app", kind: "read",
    attack: (v) => ({ appId: v.appId }),
    control: (v) => ({ appId: v.appId }),
    tampered: async () => false },
  { module: "apps", tool: "delete_app", kind: "write",
    attack: (v) => ({ appId: v.appId }),
    control: (v) => ({ appId: v.appId }),
    tampered: async (v) => (await prisma.app.findUniqueOrThrow({ where: { id: v.appId } })).deletedAt !== null },

  // ── audit (read-only module — no write tools exist) ────────────────────────
  { module: "audit", tool: "list_record_activity", kind: "read",
    attack: (v) => ({ recordId: v.recordId }),
    control: (v) => ({ recordId: v.recordId }),
    tampered: async () => false },

  // ── teams ──────────────────────────────────────────────────────────────────
  { module: "teams", tool: "get_team", kind: "read",
    attack: (v) => ({ teamId: v.teamId }),
    control: (v) => ({ teamId: v.teamId }),
    tampered: async () => false },
  { module: "teams", tool: "delete_team", kind: "write",
    attack: (v) => ({ teamId: v.teamId }),
    control: (v) => ({ teamId: v.teamId }),
    tampered: async (v) => (await prisma.team.findUnique({ where: { id: v.teamId } })) === null },

  // ── versions ───────────────────────────────────────────────────────────────
  { module: "versions", tool: "list_entity_versions", kind: "read",
    attack: (v) => ({ entityType: "PAGE", entityId: v.pageId }),
    control: (v) => ({ entityType: "PAGE", entityId: v.pageId }),
    tampered: async () => false },
  { module: "versions", tool: "create_entity_checkpoint", kind: "write",
    attack: (v) => ({ entityType: "PAGE", entityId: v.pageId, label: "pwned" }),
    control: (v) => ({ entityType: "PAGE", entityId: v.pageId, label: "mine" }),
    tampered: async (v) => (await prisma.entitySnapshot.count({ where: { entityId: v.pageId } })) !== 0 },

  // ── workspace ──────────────────────────────────────────────────────────────
  { module: "workspace", tool: "list_sections", kind: "read",
    attack: (v) => ({ projectId: v.projectId }),
    control: (v) => ({ projectId: v.projectId }),
    tampered: async () => false },
  { module: "workspace", tool: "update_section", kind: "write",
    attack: (v) => ({ sectionId: v.sectionId, name: "defaced" }),
    control: (v) => ({ sectionId: v.sectionId, name: "mine" }),
    tampered: async (v) => (await prisma.section.findUniqueOrThrow({ where: { id: v.sectionId } })).name === "defaced" },

  // ── Part 1: foreign ids written into an attacker-owned row ────────────────
  // (B's own rows seeded via seedVictimRows(world.b…) — `attackerRows`/`bws`
  // module variables set in beforeEach. The attack passes an id that belongs
  // to workspace A into a row of B; the row must never reference A.)
  { module: "projects", tool: "create_project", kind: "write",
    attack: (v) => ({ name: "pwned", teamId: v.teamId }),
    control: (v) => ({ name: "mine", teamId: v.teamId }),
    tampered: async (v, _secret, bws) =>
      (await prisma.project.findFirst({ where: { workspaceId: bws, teamId: v.teamId } })) !== null },
  { module: "projects", tool: "create_section", kind: "write",
    attack: (v) => ({ projectId: attackerRows.projectId, name: "pwned", teamId: v.teamId }),  // B's own project, A's team
    control: (v) => ({ projectId: v.projectId, name: "mine", teamId: v.teamId }),
    tampered: async (v) =>
      (await prisma.section.findFirst({ where: { projectId: attackerRows.projectId, teamId: v.teamId } })) !== null },
  { module: "projects", tool: "add_project_member", kind: "write",
    attack: () => ({ projectId: attackerRows.projectId, userId: aMemberId }),
    control: (v) => ({ projectId: v.projectId, userId: aMemberId }),
    tampered: async () =>
      (await prisma.projectMember.findFirst({ where: { projectId: attackerRows.projectId, userId: aMemberId } })) !== null },
  { module: "form-process", tool: "transition_form_process_instance", kind: "write",
    attack: (v) => ({ instance_id: attackerRows.formProcessInstanceId, node_ref: "trigger", action: "submit", submission_id: v.formSubmissionId }),
    control: (v) => ({ instance_id: v.formProcessInstanceId, node_ref: "trigger", action: "submit", submission_id: v.formSubmissionId }),
    tampered: async (v) => {
      const inst = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: attackerRows.formProcessInstanceId } });
      return JSON.stringify([inst.completedNodes, inst.transitionLog, inst.nodeStates]).includes(v.formSubmissionId);
    } },
  { module: "form", tool: "submissions_submit", kind: "write",
    attack: (v) => ({ form_id: attackerRows.formId, values: {}, source_entity_type: "project", source_entity_id: v.projectId }),
    control: (v) => ({ form_id: v.formId, values: {}, source_entity_type: "project", source_entity_id: v.projectId }),
    tampered: async (v) =>
      (await prisma.formSubmission.findFirst({ where: { formId: attackerRows.formId, sourceEntityId: v.projectId } })) !== null },
  { module: "base", tool: "manage_record_links", kind: "write",
    attack: (v) => ({ action: "create", recordId: attackerRows.recordId, fieldId: v.nameFieldId, targetRecordId: attackerRows.recordId }),
    control: (v) => ({ action: "create", recordId: v.recordId, fieldId: v.nameFieldId, targetRecordId: v.recordId }),
    tampered: async (v) =>
      (await prisma.baseRecordLink.count({ where: { fieldId: v.nameFieldId } })) !== 0 },
  { module: "wiki", tool: "add_wiki_page", kind: "write",
    attack: () => ({ wikiId: attackerRows.wikiId, pageId: attackerRows.pageId, expertOwnerId: aMemberId }),
    control: (v) => ({ wikiId: v.wikiId, pageId: v.page2Id, expertOwnerId: aMemberId }),
    tampered: async () =>
      (await prisma.wikiPage.findFirst({ where: { wikiId: attackerRows.wikiId, expertOwnerId: aMemberId } })) !== null },

  // ── Part 3 (c): move_page re-parents into another workspace's tree ────────
  { module: "pages", tool: "move_page", kind: "write",
    attack: (v) => ({ pageId: attackerRows.pageId, parentPageId: v.pageId }),
    control: (v) => ({ pageId: v.page2Id, parentPageId: v.pageId }),
    tampered: async (v) =>
      (await prisma.page.findUniqueOrThrow({ where: { id: attackerRows.pageId } })).parentPageId === v.pageId },
];

// ─── Tests ───────────────────────────────────────────────────────────────────

// Module-level so the module-level CASES table can close over the attacker's
// own seeded rows (set fresh in beforeEach, read only inside tests).
let attackerRows: Victim;
let aMemberId: string;
let bws: string;

describe("MCP tools are workspace-scoped (every module, cross-tenant guard)", () => {
  let world: TwoWorkspaceWorld;
  let victim: Victim;
  let attacker: Client;
  let owner: Client;
  let secret: string;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    secret = world.secret;
    aMemberId = world.a.member.id;
    victim = await seedVictimRows(world.a.workspace.id, world.a.owner.id, secret);
    bws = world.b.workspace.id;
    attackerRows = await seedVictimRows(bws, world.b.owner.id, `${secret}-b`);
    attacker = await connect(world.b.owner.id, world.b.workspace.id);
    owner = await connect(world.a.owner.id, world.a.workspace.id);
  });

  it.each(CASES)("$module/$tool (attack): B's connection is refused, leaks nothing, changes nothing", async (c) => {
    const res = await call(attacker, c.tool, c.attack(victim));

    expect(res.isError, `${c.module}/${c.tool} must refuse a foreign id — got ${asText(res).slice(0, 200)}`).toBe(true);
    expect(asText(res)).not.toContain(secret);
    expect(await c.tampered(victim, secret, bws), `${c.module}/${c.tool} modified workspace A's data`).toBe(false);
  });

  it.each(CASES)("$module/$tool (control): A's owner's SAME call on their own data still works", async (c) => {
    const res = await call(owner, c.tool, c.control(victim, world.a.member.id));
    expect(res.isError, `${c.module}/${c.tool} over-rejected its own workspace: ${asText(res).slice(0, 200)}`).toBeFalsy();
    expect(asText(res)).not.toContain("defaced");
  });

  // ── Part 2: a foreign id must answer EXACTLY what a missing id answers ────
  // (same isError, same error code, same message — no existence oracle).

  type OracleCase = { module: string; tool: string; foreignArg: (v: Victim) => string; build: (id: string) => Record<string, unknown> };

  const ORACLE_CASES: OracleCase[] = [
    { module: "gtd", tool: "get_gtd_item", foreignArg: (v) => v.gtdRecordId, build: (id) => ({ itemId: id }) },
    { module: "gtd", tool: "update_gtd_item", foreignArg: (v) => v.gtdRecordId, build: (id) => ({ itemId: id, title: "x" }) },
    { module: "gtd", tool: "delete_gtd_item", foreignArg: (v) => v.gtdRecordId, build: (id) => ({ itemId: id }) },
    { module: "gtd", tool: "toggle_gtd_checklist", foreignArg: (v) => v.gtdRecordId, build: (id) => ({ itemId: id, checklistIndex: 0 }) },
    { module: "datapoints", tool: "get_routine_task_values", foreignArg: (v) => v.routineTaskId, build: (id) => ({ routineTaskId: id }) },
    { module: "datapoints", tool: "submit_routine_task_value", foreignArg: (v) => v.routineTaskId, build: (id) => ({ routineTaskId: id, value: 1 }) },
    { module: "teams", tool: "get_team", foreignArg: (v) => v.teamId, build: (id) => ({ teamId: id }) },
    { module: "process", tool: "get_task_guidance", foreignArg: (v) => v.taskId, build: (id) => ({ taskId: id }) },
  ];

  it.each(ORACLE_CASES)("$module/$tool: a foreign id answers exactly what a missing id answers", async (c) => {
    const foreign = await call(attacker, c.tool, c.build(c.foreignArg(victim)));
    const missing = await call(attacker, c.tool, c.build("cnope000000000000000000"));

    expect(foreign.isError, `${c.tool} foreign id should error, got ${asText(foreign).slice(0, 200)}`).toBe(true);
    expect(missing.isError, `${c.tool} missing id should error, got ${asText(missing).slice(0, 200)}`).toBe(true);
    expect(errCode(foreign), `${c.tool}: foreign-id error code must equal missing-id code`).toBe(errCode(missing));
    expect(asText(foreign), `${c.tool}: foreign-id message must equal missing-id message (existence oracle)`).toBe(asText(missing));
    expect(asText(foreign)).not.toContain(secret);
  });

  // ── Part 3 (c): afterBlockId anchors must not be resolvable across tenants ──
  // A foreign anchor and a missing anchor must produce byte-identical answers
  // (the anchor only contributes position/parent — it must never be found).

  type AnchorCase = { tool: string; ownSourceArgs: () => Record<string, unknown> };

  const ANCHOR_CASES: AnchorCase[] = [
    { tool: "embed_table_view", ownSourceArgs: () => ({ tableId: attackerRows.tableId }) },
    { tool: "embed_report_widget", ownSourceArgs: () => ({ reportId: attackerRows.reportId }) },
    { tool: "embed_space_posts", ownSourceArgs: () => ({ spaceId: attackerRows.spaceId }) },
    { tool: "embed_project_tasks", ownSourceArgs: () => ({ projectId: attackerRows.projectId }) },
    { tool: "create_button_block", ownSourceArgs: () => ({ label: "Go", actions: [{ type: "create_task", config: {} }] }) },
  ];

  const stripVolatile = (text: string): string => {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const clean = (obj: unknown): unknown => {
        if (Array.isArray(obj)) return obj.map(clean);
        if (obj && typeof obj === "object") {
          const out: Record<string, unknown> = {};
          for (const [k, val] of Object.entries(obj as Record<string, unknown>)) {
            if (k === "id" || k === "createdAt" || k === "updatedAt" || k === "blockId") continue;
            out[k] = clean(val);
          }
          return out;
        }
        return obj;
      };
      return JSON.stringify(clean(parsed));
    } catch {
      return text;
    }
  };

  it.each(ANCHOR_CASES)("$tool: a foreign afterBlockId behaves exactly like a missing one", async (c) => {
    // Both runs start from an empty page B: an anchor that is not a block of
    // the page means "after the page's last block" (spec 079 R-D9), so a block
    // left by the previous case would move the answer.
    await prisma.pageBlock.deleteMany({ where: { pageId: attackerRows.pageId } });
    const withForeign = await call(attacker, c.tool, {
      pageId: attackerRows.pageId, afterBlockId: victim.pageBlockId, ...c.ownSourceArgs(),
    });
    // each call creates a block on B's page — clean between runs so the
    // "missing" run appends into an identical page
    const bBlocks = await prisma.pageBlock.findMany({ where: { pageId: attackerRows.pageId } });
    const foreignBlockIds = [victim.pageBlockId, victim.pageBlockParentId];
    expect(bBlocks.some((bl) => foreignBlockIds.includes(bl.parentBlockId ?? "")),
      `${c.tool}: a block of B's page references a foreign anchor`).toBe(false);
    await prisma.pageBlock.deleteMany({ where: { pageId: attackerRows.pageId } });

    const withMissing = await call(attacker, c.tool, {
      pageId: attackerRows.pageId, afterBlockId: "cnope000000000000000000", ...c.ownSourceArgs(),
    });

    expect(withForeign.isError, `${c.tool}: ${asText(withForeign).slice(0, 200)}`).toBe(withMissing.isError);
    expect(stripVolatile(asText(withForeign)),
      `${c.tool}: foreign anchor must answer exactly like a missing anchor`).toBe(stripVolatile(asText(withMissing)));
    expect(asText(withForeign)).not.toContain(victim.pageBlockId);
  });

  it("pages/create_button_block (control): an OWN afterBlockId still positions the new block", async () => {
    const res = await call(owner, "create_button_block", {
      pageId: victim.pageId, label: "Go", actions: [{ type: "create_task", config: {} }], afterBlockId: victim.pageBlockId,
    });
    expect(res.isError, asText(res).slice(0, 200)).toBeFalsy();
    const out = JSON.parse(asText(res)) as { position?: number };
    expect(out.position).toBe(2); // anchor (position 1) + 1
  });

  it("pages/embed_table_view (control): an OWN afterBlockId still positions the embed", async () => {
    const res = await call(owner, "embed_table_view", {
      pageId: victim.pageId, tableId: victim.tableId, afterBlockId: victim.pageBlockId,
    });
    expect(res.isError, asText(res).slice(0, 200)).toBeFalsy();
    const out = JSON.parse(asText(res)) as { position?: number; block?: { position?: number } };
    expect(out.block?.position ?? out.position).toBe(2); // anchor (position 1) + 1
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Review round (T076) — connection boundary (M2) and findings H10–H15.
//
// A connection is bound to ONE workspace; a person can be a member of several.
// A tool called through a connection for X with an id from Y (same person a
// member of both) must answer exactly what a missing id answers — the
// service-level membership checks are NOT enough (they would let the dual
// member read/write Y through X's connection, bypassing X's tool policy and
// Y's "assistants disabled" setting).
// ─────────────────────────────────────────────────────────────────────────────

const NOPE = "cnope000000000000000000";

/** Replace every long id value in an args object with the missing-id sentinel. */
function withMissingIds(args: Record<string, unknown>, ids: Record<string, unknown>): Record<string, unknown> {
  let json = JSON.stringify(args);
  for (const v of Object.values(ids)) {
    if (typeof v === "string" && v.length >= 20) json = json.split(v).join(NOPE);
  }
  return JSON.parse(json) as Record<string, unknown>;
}

describe("M2 — the connection boundary (a member of two workspaces)", () => {
  let world: TwoWorkspaceWorld;
  let victim: Victim;
  let attackerRows: Victim;
  let dualConn: Client;
  let owner: Client;
  let dualId: string;
  let secret: string;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    secret = world.secret;
    victim = await seedVictimRows(world.a.workspace.id, world.a.owner.id, secret);
    attackerRows = await seedVictimRows(world.b.workspace.id, world.b.owner.id, `${secret}-b`);
    // dual: an active OWNER of X (=A) AND an active MEMBER of Y (=B)
    const s = Math.random().toString(36).slice(2, 9);
    const dual = await prisma.user.create({ data: { clerkId: `d_${s}`, email: `dual-${s}@local`, name: "Dual" } });
    await prisma.workspaceMember.create({ data: { workspaceId: world.a.workspace.id, userId: dual.id, role: "OWNER", isActive: true } });
    await prisma.workspaceMember.create({ data: { workspaceId: world.b.workspace.id, userId: dual.id, role: "MEMBER", isActive: true } });
    dualId = dual.id;
    dualConn = await connect(dual.id, world.a.workspace.id);
    owner = await connect(world.a.owner.id, world.a.workspace.id);
  });

  type M2Case = { module: string; tool: string; ids: (r: Victim) => Record<string, unknown> };

  // One read and one write tool per module named by the reviewer.
  const M2_CASES: M2Case[] = [
    { module: "tasks", tool: "get_task", ids: (r) => ({ taskId: r.taskId }) },
    { module: "tasks", tool: "update_task", ids: (r) => ({ taskId: r.taskId, title: "x" }) },
    { module: "projects", tool: "get_project", ids: (r) => ({ projectId: r.projectId }) },
    { module: "projects", tool: "update_project", ids: (r) => ({ projectId: r.projectId, name: "x" }) },
    { module: "reports", tool: "get_report", ids: (r) => ({ reportId: r.reportId }) },
    { module: "reports", tool: "delete_report", ids: (r) => ({ reportId: r.reportId }) },
    { module: "teams", tool: "get_team", ids: (r) => ({ teamId: r.teamId }) },
    { module: "teams", tool: "update_team", ids: (r) => ({ teamId: r.teamId, name: "x" }) },
    { module: "routines", tool: "get_routine", ids: (r) => ({ routineId: r.routineId }) },
    { module: "routines", tool: "update_routine", ids: (r) => ({ routineId: r.routineId, name: "x" }) },
    { module: "process", tool: "get_task_guidance", ids: (r) => ({ taskId: r.taskId }) },
    { module: "process", tool: "update_task_guidance", ids: (r) => ({ taskId: r.taskId, recipe: null }) },
    { module: "diagrams", tool: "get_whiteboard", ids: (r) => ({ whiteboardId: r.whiteboardId }) },
    { module: "diagrams", tool: "update_whiteboard_title", ids: (r) => ({ whiteboardId: r.whiteboardId, title: "x" }) },
    { module: "diagram-folders", tool: "delete_diagram_folder", ids: (r) => ({ kind: "whiteboard", folderId: r.whiteboardFolderId }) },
  ];

  it.each(M2_CASES)("$module/$tool: an id from the OTHER workspace answers like a missing id", async (c) => {
    const foreignArgs = c.ids(attackerRows);
    const foreign = await call(dualConn, c.tool, foreignArgs);
    const missing = await call(dualConn, c.tool, withMissingIds(foreignArgs, foreignArgs));

    expect(foreign.isError, `${c.tool}: ${asText(foreign).slice(0, 160)}`).toBe(true);
    expect(missing.isError, `${c.tool}: ${asText(missing).slice(0, 160)}`).toBe(true);
    expect(errCode(foreign), `${c.tool}: foreign code must equal missing code`).toBe(errCode(missing));
    expect(asText(foreign), `${c.tool}: foreign message must equal missing message (connection-boundary bypass)`).toBe(asText(missing));
  });

  it.each(M2_CASES)("$module/$tool (control): the dual member's connection still works on X's rows", async (c) => {
    const res = await call(owner, c.tool, c.ids(victim));
    expect(res.isError, `${c.tool} over-rejected: ${asText(res).slice(0, 160)}`).toBeFalsy();
  });

  it("control: the dual member (connection for X) reads X's own rows", async () => {
    const res = await call(dualConn, "get_task", { taskId: victim.taskId });
    expect(res.isError, asText(res).slice(0, 160)).toBeFalsy();
    expect(asText(res)).toContain(victim.taskId);
  });

  // gtd list/create resolve the caller's PERSONAL workspace and ignored the
  // connection binding — they must act only when the connection's workspace
  // IS that personal workspace.

  it("gtd/list_gtd_items: the personal workspace of ANOTHER binding is not readable through X's connection", async () => {
    // give dual a personal workspace P with one GTD item
    const s = Math.random().toString(36).slice(2, 9);
    const pSecret = `PSECRET-${s}`;
    const pws = await prisma.workspace.create({
      data: { name: "Dual personal", slug: `dp-${s}`, isPersonal: true, companyId: world.a.company.id, updatedAt: new Date() },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: pws.id, userId: dualId, role: "OWNER", isActive: true } });
    const gt = await prisma.baseTable.create({ data: { workspaceId: pws.id, name: "GTD", createdById: dualId, updatedAt: new Date(), isSystemGtd: true } });
    const gf = await prisma.baseField.create({ data: { tableId: gt.id, name: "Title", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true } });
    await prisma.baseRecord.create({ data: { tableId: gt.id, createdById: dualId, values: { [gf.id]: pSecret } as Prisma.InputJsonValue } });

    const res = await call(dualConn, "list_gtd_items", {});
    const text = asText(res);
    expect(res.isError, text.slice(0, 160)).toBeFalsy();
    expect(text).not.toContain(pSecret);
    expect(text).not.toContain("GTD"); // no items from the personal workspace

    // the connection whose workspace IS the personal workspace still works
    const pConn = await connect(dualId, pws.id);
    const own = await call(pConn, "list_gtd_items", {});
    expect(own.isError, asText(own).slice(0, 160)).toBeFalsy();
    expect(asText(own)).toContain(pSecret);
  });

  it("gtd/create_gtd_item: an X-bound connection cannot plant items into the personal workspace P", async () => {
    const s = Math.random().toString(36).slice(2, 9);
    const pws = await prisma.workspace.create({
      data: { name: "Dual personal", slug: `dp2-${s}`, isPersonal: true, companyId: world.a.company.id, updatedAt: new Date() },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: pws.id, userId: dualId, role: "OWNER", isActive: true } });

    const res = await call(dualConn, "create_gtd_item", { title: "planted" });
    expect(res.isError, `create should refuse: ${asText(res).slice(0, 160)}`).toBe(true);
    const gtdRecords = await prisma.baseRecord.count({
      where: { table: { workspaceId: pws.id, isSystemGtd: true } },
    });
    expect(gtdRecords).toBe(0);

    // control: the connection bound to P creates there
    const pConn = await connect(dualId, pws.id);
    const own = await call(pConn, "create_gtd_item", { title: "mine" });
    expect(own.isError, asText(own).slice(0, 160)).toBeFalsy();
  });

  it("gtd/get_gtd_item: Y's GTD record answers like a missing id for the dual member", async () => {
    const foreign = await call(dualConn, "get_gtd_item", { itemId: attackerRows.gtdRecordId });
    const missing = await call(dualConn, "get_gtd_item", { itemId: NOPE });
    expect(errCode(foreign)).toBe(errCode(missing));
    expect(asText(foreign)).toBe(asText(missing));
  });
});

describe("Review round — H10 library whiteboard grants, H11–H15", () => {
  let world: TwoWorkspaceWorld;
  let victim: Victim;
  let attackerRows: Victim;
  let attacker: Client;
  let owner: Client;
  let secret: string;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    secret = world.secret;
    victim = await seedVictimRows(world.a.workspace.id, world.a.owner.id, secret);
    attackerRows = await seedVictimRows(world.b.workspace.id, world.b.owner.id, `${secret}-b`);
    attacker = await connect(world.b.owner.id, world.b.workspace.id);
    owner = await connect(world.a.owner.id, world.a.workspace.id);
  });

  /** connect() with a narrowed grant set — for scope-split checks. */
  const connectAs = async (userId: string, wsId: string, scopes: string[]): Promise<Client> => {
    const conn = {
      id: `conn_${wsId}_${userId.slice(0, 6)}`, userId, workspaceId: wsId, oauthClientId: "client_1",
      scopes, workspacePolicyMode: null, workspacePolicyIds: [],
      createdAt: new Date(), accessTokenExpiresAt: new Date(Date.now() + 3600_000), revokedAt: null,
      accessTokenHash: "h", refreshTokenHash: "r", refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
      lastUsedAt: null, label: null, resourceFilter: null, revokedTools: [], toolProfile: null,
      oauthClient: { vendor: "anthropic", name: "Claude" },
    } as unknown as ResolvedConnection;
    const server = await buildMcpServer(conn, { prisma });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(ct);
    return client;
  };

  // ── H10: library whiteboard grants must not match non-members ──────────────

  it("H10: a WORKSPACE grant on Y's whiteboard does not help a user who is not a member of Y", async () => {
    await prisma.whiteboardPermission.create({
      data: { whiteboardId: attackerRows.whiteboardId, subjectType: "WORKSPACE", subjectId: world.b.workspace.id, level: "EDIT", grantedById: world.b.owner.id },
    });
    // attacker (b.owner) IS a member of B — use a.user, who is NOT, as the probe
    const probe = await connect(world.a.owner.id, world.a.workspace.id);
    const res = await call(probe, "get_whiteboard", { whiteboardId: attackerRows.whiteboardId });
    expect(res.isError, `WORKSPACE grant leaked to a non-member: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("NOT_FOUND");
  });

  it("H10: a USER grant counts only while its subject is an active member of the board's workspace", async () => {
    await prisma.whiteboardPermission.create({
      data: { whiteboardId: attackerRows.whiteboardId, subjectType: "USER", subjectId: world.a.owner.id, level: "EDIT", grantedById: world.b.owner.id },
    });
    // a.owner holds the USER grant but is NOT a member of B → refused
    const probe = await connect(world.a.owner.id, world.a.workspace.id);
    const res = await call(probe, "get_whiteboard", { whiteboardId: attackerRows.whiteboardId });
    expect(res.isError, `USER grant leaked to a non-member: ${asText(res).slice(0, 160)}`).toBe(true);

    // control: a genuine active member of B holds a USER grant → works
    const s = Math.random().toString(36).slice(2, 9);
    const memberB = await prisma.user.create({ data: { clerkId: `mb_${s}`, email: `mb-${s}@local`, name: "MemberB" } });
    await prisma.workspaceMember.create({ data: { workspaceId: world.b.workspace.id, userId: memberB.id, role: "MEMBER", isActive: true } });
    await prisma.whiteboardPermission.create({
      data: { whiteboardId: attackerRows.whiteboardId, subjectType: "USER", subjectId: memberB.id, level: "VIEW", grantedById: world.b.owner.id },
    });
    const memberConn = await connect(memberB.id, world.b.workspace.id);
    const ok = await call(memberConn, "get_whiteboard", { whiteboardId: attackerRows.whiteboardId });
    expect(ok.isError, asText(ok).slice(0, 160)).toBeFalsy();
  });

  // ── H11: toggle_checklist_item has no workspace check at all ───────────────

  it("H11: toggle_checklist_item through X's connection cannot tick Y's item", async () => {
    const s = Math.random().toString(36).slice(2, 9);
    const dual = await prisma.user.create({ data: { clerkId: `h11_${s}`, email: `h11-${s}@local`, name: "H11" } });
    await prisma.workspaceMember.create({ data: { workspaceId: world.a.workspace.id, userId: dual.id, role: "OWNER", isActive: true } });
    await prisma.workspaceMember.create({ data: { workspaceId: world.b.workspace.id, userId: dual.id, role: "MEMBER", isActive: true } });
    const dualConn = await connect(dual.id, world.a.workspace.id);

    const foreign2 = await call(dualConn, "toggle_checklist_item", {
      taskId: attackerRows.taskId, itemId: attackerRows.checklistItemId, checked: true,
    });
    const missing = await call(dualConn, "toggle_checklist_item", {
      taskId: NOPE, itemId: NOPE, checked: true,
    });
    expect(foreign2.isError, `Y's item was toggled: ${asText(foreign2).slice(0, 160)}`).toBe(true);
    expect(errCode(foreign2)).toBe(errCode(missing));
    expect(asText(foreign2)).toBe(asText(missing));
    const item = await prisma.checklistItem.findUniqueOrThrow({ where: { id: attackerRows.checklistItemId } });
    expect(item.isCompleted).toBe(false);
  });

  // ── H12: manage_record_links delete/create + cross-entity links ────────────

  it("H12: manage_record_links delete cannot remove another workspace's cross-entity link by id", async () => {
    const link = await prisma.crossEntityLink.create({
      data: { recordId: victim.recordId, fieldId: victim.relFieldId, entityType: "project", entityId: victim.projectId },
    });
    const res = await call(attacker, "manage_record_links", {
      action: "delete", recordId: attackerRows.recordId, linkId: link.id,
    });
    expect(res.isError, `A's cross-entity link was deleted: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(await prisma.crossEntityLink.findUnique({ where: { id: link.id } })).not.toBeNull();
  });

  it("H12: manage_record_links create cannot reference another workspace's entity", async () => {
    const res = await call(attacker, "manage_record_links", {
      action: "create", recordId: attackerRows.recordId, fieldId: attackerRows.relFieldId,
      entityType: "project", entityId: victim.projectId,
    });
    expect(res.isError, `foreign entity linked: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("NOT_FOUND");
    const links = await prisma.crossEntityLink.count({ where: { recordId: attackerRows.recordId, entityId: victim.projectId } });
    expect(links).toBe(0);
  });

  it("H12: a base.read-only connection cannot create or delete links (write scope required)", async () => {
    const readConn = await connectAs(world.b.owner.id, world.b.workspace.id, ["base.read"]);
    const res = await call(readConn, "manage_record_links", {
      action: "create", recordId: attackerRows.recordId, fieldId: attackerRows.nameFieldId, targetRecordId: attackerRows.recordId,
    });
    expect(res.isError, `read-only connection wrote a link: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("INSUFFICIENT_SCOPE");
    const del = await call(readConn, "manage_record_links", {
      action: "delete", recordId: attackerRows.recordId, linkId: NOPE,
    });
    expect(errCode(del)).toBe("INSUFFICIENT_SCOPE");
  });

  it("H12 (control): a write-scoped connection manages its own record links", async () => {
    const res = await call(attacker, "manage_record_links", {
      action: "create", recordId: attackerRows.recordId, fieldId: attackerRows.relFieldId,
      entityType: "project", entityId: attackerRows.projectId,
    });
    expect(res.isError, asText(res).slice(0, 160)).toBeFalsy();
  });

  it("H12: create_cross_entity_link cannot reference another workspace's entity", async () => {
    const res = await call(attacker, "create_cross_entity_link", {
      recordId: attackerRows.recordId, fieldId: attackerRows.relFieldId,
      entityType: "project", entityId: victim.projectId,
    });
    expect(res.isError, `foreign entity linked: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("NOT_FOUND");
    expect(await prisma.crossEntityLink.count({ where: { entityId: victim.projectId, recordId: attackerRows.recordId } })).toBe(0);
  });

  it("H12 (control): create_cross_entity_link works for a same-workspace entity", async () => {
    const res = await call(owner, "create_cross_entity_link", {
      recordId: victim.recordId, fieldId: victim.relFieldId, entityType: "project", entityId: victim.projectId,
    });
    expect(res.isError, asText(res).slice(0, 200)).toBeFalsy();
  });

  // ── H13: add_tag_to_task tagId workspace check ─────────────────────────────

  it("H13: add_tag_to_task cannot attach another workspace's tag", async () => {
    const res = await call(attacker, "add_tag_to_task", { taskId: attackerRows.taskId, tagId: victim.tagId });
    expect(res.isError, `foreign tag attached: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("NOT_FOUND");
    expect(await prisma.taskTag.count({ where: { taskId: attackerRows.taskId, tagId: victim.tagId } })).toBe(0);
  });

  it("H13 (control): a same-workspace tag still attaches", async () => {
    const res = await call(owner, "add_tag_to_task", { taskId: victim.taskId, tagId: victim.tagId });
    expect(res.isError, asText(res).slice(0, 160)).toBeFalsy();
  });

  // ── H14: assign_to_bucket bucket ownership ─────────────────────────────────

  it("H14: assign_to_bucket cannot use another user's bucket", async () => {
    const res = await call(attacker, "assign_to_bucket", {
      bucketId: victim.bucketId, entityType: "TASK", entityId: attackerRows.taskId,
    });
    expect(res.isError, `foreign bucket accepted: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("NOT_FOUND");
    expect(await prisma.bucketAssignment.count({ where: { bucketId: victim.bucketId } })).toBe(0);
  });

  it("H14 (control): the bucket's owner assigns into it", async () => {
    const res = await call(owner, "assign_to_bucket", {
      bucketId: victim.bucketId, entityType: "TASK", entityId: victim.taskId,
    });
    expect(res.isError, asText(res).slice(0, 160)).toBeFalsy();
  });

  // ── H15: role tools need a write scope + active-member users ───────────────

  it("H15: a connection without a write scope cannot create workspace roles", async () => {
    const readConn = await connectAs(world.b.owner.id, world.b.workspace.id, ["audit.read"]);
    const res = await call(readConn, "create_workspace_role", { name: `role-${secret}` });
    expect(res.isError, `read-only connection created a role: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("INSUFFICIENT_SCOPE");
    expect(await prisma.workspaceRole.count({ where: { workspaceId: world.b.workspace.id, name: `role-${secret}` } })).toBe(0);
  });

  it("H15 (control): a write-scoped connection still creates roles", async () => {
    const res = await call(attacker, "create_workspace_role", { name: `role-${secret}` });
    expect(res.isError, asText(res).slice(0, 160)).toBeFalsy();
  });

  it("H15: add_user_to_role only accepts active members of the connection's workspace", async () => {
    const res = await call(attacker, "add_user_to_role", {
      role_name: attackerRows.roleName, user_id: world.a.member.id,
    });
    expect(res.isError, `foreign user added to role: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("NOT_FOUND");
    expect(await prisma.workspaceRoleMember.count({ where: { roleId: attackerRows.roleId, userId: world.a.member.id } })).toBe(0);
  });

  it("H15 (control): a workspace member is added to the workspace's role", async () => {
    const res = await call(owner, "add_user_to_role", { role_name: victim.roleName, user_id: world.a.member.id });
    expect(res.isError, asText(res).slice(0, 160)).toBeFalsy();
  });
});

// ── T250: assign_to_bucket / mark_notification_read need tasks.write ────────
//
// Both tools used to declare `requiredScope: null`, so a read-only connection
// (any single granted scope passes requireAnyScope) could change bucket
// assignments and notification state. Writes must require `tasks.write`
// (spec 078, T250); the read companions `list_buckets` / `list_notifications`
// stay reachable for a read-only connection.

describe("T250 — assign_to_bucket and mark_notification_read require tasks.write", () => {
  let world: TwoWorkspaceWorld;
  let rows: Victim;

  /** connect() with an explicit grant set — for the scope-split checks. */
  const connectWith = async (userId: string, wsId: string, scopes: string[]): Promise<Client> => {
    const server = await buildMcpServer({ ...connectionFor(userId, wsId), scopes }, { prisma });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(ct);
    return client;
  };

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    rows = await seedVictimRows(world.a.workspace.id, world.a.owner.id, world.secret);
  });

  it("a tasks.read-only connection cannot assign_to_bucket directly", async () => {
    const readConn = await connectWith(world.a.owner.id, world.a.workspace.id, ["tasks.read"]);
    const res = await call(readConn, "assign_to_bucket", {
      bucketId: rows.bucketId, entityType: "TASK", entityId: rows.taskId,
    });
    expect(res.isError, `read-only connection assigned a bucket: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("INSUFFICIENT_SCOPE");
    expect(await prisma.bucketAssignment.count({ where: { bucketId: rows.bucketId } })).toBe(0);
  });

  it("a tasks.read-only connection cannot assign_to_bucket through batch", async () => {
    const readConn = await connectWith(world.a.owner.id, world.a.workspace.id, ["tasks.read"]);
    const res = await call(readConn, "batch", {
      operations: [
        { tool: "assign_to_bucket", args: { bucketId: rows.bucketId, entityType: "TASK", entityId: rows.taskId } },
      ],
    });
    expect(res.isError, asText(res).slice(0, 160)).toBeFalsy();
    const body = JSON.parse(asText(res)) as { results: Array<{ tool: string; status: string; code?: string }> };
    expect(body.results[0]).toMatchObject({
      tool: "assign_to_bucket",
      status: "error",
      code: "INSUFFICIENT_SCOPE",
    });
    expect(await prisma.bucketAssignment.count({ where: { bucketId: rows.bucketId } })).toBe(0);
  });

  it("a tasks.read-only connection cannot mark_notification_read", async () => {
    const notification = await prisma.notification.create({
      data: { userId: world.a.owner.id, type: "TASK_ASSIGNED", title: `N ${world.secret}` },
    });
    const readConn = await connectWith(world.a.owner.id, world.a.workspace.id, ["tasks.read"]);
    const res = await call(readConn, "mark_notification_read", { notificationId: notification.id });
    expect(res.isError, `read-only connection marked a notification read: ${asText(res).slice(0, 160)}`).toBe(true);
    expect(errCode(res)).toBe("INSUFFICIENT_SCOPE");
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: notification.id } })).isRead).toBe(false);
  });

  it("controls: a tasks.write connection still assigns to its bucket and marks its notification read", async () => {
    const notification = await prisma.notification.create({
      data: { userId: world.a.owner.id, workspaceId: world.a.workspace.id, type: "TASK_ASSIGNED", title: `N ${world.secret}` },
    });
    const writeConn = await connectWith(world.a.owner.id, world.a.workspace.id, ["tasks.write"]);
    const assigned = await call(writeConn, "assign_to_bucket", {
      bucketId: rows.bucketId, entityType: "TASK", entityId: rows.taskId,
    });
    expect(assigned.isError, asText(assigned).slice(0, 160)).toBeFalsy();
    expect(await prisma.bucketAssignment.count({ where: { bucketId: rows.bucketId, entityId: rows.taskId } })).toBe(1);
    const marked = await call(writeConn, "mark_notification_read", { notificationId: notification.id });
    expect(marked.isError, asText(marked).slice(0, 160)).toBeFalsy();
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: notification.id } })).isRead).toBe(true);
  });

  it("controls: list_buckets and list_notifications stay reachable for a read-only connection", async () => {
    const readConn = await connectWith(world.a.owner.id, world.a.workspace.id, ["tasks.read"]);
    const buckets = await call(readConn, "list_buckets", {});
    expect(buckets.isError, asText(buckets).slice(0, 160)).toBeFalsy();
    const notifications = await call(readConn, "list_notifications", {});
    expect(notifications.isError, asText(notifications).slice(0, 160)).toBeFalsy();
  });
});
