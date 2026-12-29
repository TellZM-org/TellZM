/** What the assistant may do for somebody whose role lacks a right (spec 088): nothing that the screens refuse. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import { buildMcpServer } from "../mcp-server.js";
import { collectDomainToolDefinitions, stubToolContext } from "../tool-registry.js";

vi.mock("../../workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));
vi.mock("../../../edition/entitlements.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../edition/entitlements.js")>()),
  getMcpLimits: async () => ({ allowMcpConnections: true, maxMcpConnections: 5, mcpRateLimitPerMinute: 6000, mcpAllowWriteScopes: true }),
}));

const SCOPES = [...new Set(collectDomainToolDefinitions(stubToolContext()).flatMap((tool) => tool.requiredScope ?? []))];

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

type Answer = { ok: true; data: Record<string, unknown> } | { ok: false; code: string | undefined; message: string };

async function connect(person: { id: string }, workspaceId = w.workspaceId): Promise<Client> {
  const later = new Date(Date.now() + 3_600_000);
  const connection: ResolvedConnection = {
    id: `conn_${person.id}`, userId: person.id, workspaceId, oauthClientId: "client", scopes: SCOPES, workspacePolicyMode: null,
    workspacePolicyIds: [], createdAt: new Date(), accessTokenExpiresAt: later, revokedAt: null, accessTokenHash: "a", refreshTokenHash: "r",
    refreshTokenExpiresAt: later, lastUsedAt: null, label: null, resourceFilter: null, revokedTools: [], toolProfile: null,
    oauthClient: { vendor: "other", name: "Assistant" },
  };
  const server = await buildMcpServer(connection, { prisma });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientSide);
  return client;
}

async function call(person: { id: string }, name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  const answer = (await (await connect(person)).callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
    _meta?: { error?: { code?: string; message?: string } };
  };
  if (answer.isError) return { ok: false, code: answer._meta?.error?.code, message: answer._meta?.error?.message ?? "" };
  return { ok: true, data: JSON.parse(answer.content[0]!.text) as Record<string, unknown> };
}

const setRights = (person: { roleId: string }, rights: Partial<Capabilities>, base: Capabilities = BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities) =>
  prisma.workspaceRole.update({ where: { id: person.roleId }, data: { capabilities: { ...base, view_projects: "workspace", ...rights } } });

const refused = (message: string | RegExp) => ({ ok: false, code: "FORBIDDEN", message: typeof message === "string" ? message : expect.stringMatching(message) });

describe("the first door", () => {
  it("names the right that is missing", async () => {
    await setRights(w.tarek, { create_tasks: false, create_projects: false, view_processes: "none", trigger_processes: "none", view_routines: "none", manage_routines: "none", view_members: false });
    const missing: [string, string][] = [
      ["create_task", "Your role does not include adding tasks."],
      ["create_project", 'Your role does not include "Create Projects".'],
      ["clone_process_template", 'Your role does not include "Create Projects".'],
      ["start_process_checklist_run", 'Your role does not include "Trigger Processes".'],
      ["get_routine_task_values", 'Your role does not include "View Routines".'],
      ["submit_routine_task_value", 'Your role does not include "Manage Routines".'],
      ["list_project_members", 'Your role does not include "View Members".'],
      ...["list_processes", "get_process_dashboard", "list_process_checklists", "get_process_checklist", "get_process_checklist_run"].map(
        (tool): [string, string] => [tool, 'Your role does not include "View Processes".'],
      ),
    ];
    for (const [tool, message] of missing) expect(await call(w.tarek, tool), tool).toEqual(refused(message));
  });

  it("says how far a right reaches", async () => {
    await setRights(w.lena, { manage_reports: "own" });
    expect(await call(w.lena, "update_report", { reportId: w.reportId, name: "Mine now" })).toEqual(
      refused('Your role includes "Manage Reports" only for what you made yourself.'),
    );
  });

  it("describe_tools says which tools the role does not allow", async () => {
    await setRights(w.tarek, { create_projects: false });
    const { data } = (await call(w.tarek, "describe_tools", { query: "project" })) as { ok: true; data: { tools: { name: string; allowed?: false; reason?: string }[] } };
    const tool = (name: string) => data.tools.find((one) => one.name === name);
    expect(tool("create_project")).toMatchObject({ allowed: false, reason: 'Your role does not include "Create Projects".' });
    expect(tool("list_projects")).not.toHaveProperty("allowed");
    expect(tool("delete_base_table")).toBeUndefined();
  });
});

describe("data tables", () => {
  it("only owners and admins delete a table", async () => {
    const table = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Prices", createdById: w.olaf.id } });
    expect(await call(w.tarek, "delete_base_table", { tableId: table.id })).toEqual(refused("Only owners and admins of the workspace can do this"));
    expect((await prisma.baseTable.findUniqueOrThrow({ where: { id: table.id } })).deletedAt).toBeNull();
    expect(await call(w.olaf, "delete_base_table", { tableId: table.id })).toMatchObject({ ok: true });
  });

  it("a guest changes neither tables nor fields nor views, not even as a manager of the space", async () => {
    await setRights(w.gina, { use_mcp_tools: true }, BUILT_IN_ROLE_DEFAULTS.GUEST.capabilities);
    await prisma.spaceRole.create({ data: { spaceId: w.spaceId, subjectType: "user", subjectId: w.gina.id, role: "manager" } });
    const view = await prisma.baseView.create({
      data: { workspaceId: w.workspaceId, sourceKind: "custom", sourceId: w.tableId, name: "All", type: "table", config: {}, privacy: "workspace", createdById: w.olaf.id },
    });
    const { tableId } = w;
    const calls: [string, Record<string, unknown>][] = [
      ["create_base_field", { tableId, name: "New", type: "text", config: { type: "text" } }],
      ["update_base_field", { fieldId: w.titleFieldId, name: "New" }],
      ["delete_base_field", { fieldId: w.linkFieldId }],
      ["update_base_table", { tableId, name: "New" }],
      ["create_base_view", { tableId, name: "New" }],
      ["update_base_view", { viewId: view.id, name: "New" }],
    ];
    for (const [tool, args] of calls) expect(await call(w.gina, tool, args), tool).toEqual(refused("Guests cannot do this"));
    expect(await call(w.gina, "get_base_table", { tableId })).toMatchObject({ ok: true });
    expect(await call(w.gina, "manage_record_links", { action: "list", recordId: w.recordId })).toMatchObject({ ok: true });
  });
});

describe("links of a record", () => {
  // Lena has no role in the space, so she reads its entries and changes none.
  const make = async (person: { id: string }, tool: string, over: Record<string, unknown> = {}) =>
    call(person, tool, { ...(tool === "manage_record_links" ? { action: "create" } : {}), recordId: w.recordId, fieldId: await relation(), entityType: "task", entityId: w.a.childId, ...over });
  const relation = async (tableId = w.tableId) =>
    (await prisma.baseField.create({ data: { tableId, name: `R${Math.random()}`, type: "relation", config: {}, position: 9 } })).id;

  it("a reader of the space links nothing and removes no link", async () => {
    for (const tool of ["create_cross_entity_link", "manage_record_links"]) {
      expect(await make(w.lena, tool), tool).toEqual(refused(/contributor/));
      expect(await make(w.olaf, tool), tool).toMatchObject({ ok: true });
    }
    expect(await call(w.lena, "manage_record_links", { action: "delete", recordId: w.recordId, linkId: w.a.relationId })).toEqual(refused(/contributor/));
    expect(await prisma.crossEntityLink.count({ where: { id: w.a.relationId } })).toBe(1);
  });

  it("the field must belong to the table of the record", async () => {
    const other = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Other", createdById: w.olaf.id } });
    const fieldId = await relation(other.id);
    for (const tool of ["create_cross_entity_link", "manage_record_links"]) {
      expect(await make(w.olaf, tool, { fieldId }), tool).toEqual({ ok: false, code: "NOT_FOUND", message: "Field not found" });
    }
  });

  it("a link is removed only at its own record", async () => {
    const other = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Other", createdById: w.lena.id } });
    const own = await prisma.baseRecord.create({ data: { tableId: other.id, values: {}, createdById: w.lena.id } });
    expect(await call(w.lena, "manage_record_links", { action: "delete", recordId: own.id, linkId: w.a.relationId })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await prisma.crossEntityLink.count({ where: { id: w.a.relationId } })).toBe(1);
    expect(await call(w.olaf, "manage_record_links", { action: "delete", recordId: w.recordId, linkId: w.a.relationId })).toMatchObject({ ok: true });
  });
});

describe("reports", () => {
  it("the right is measured on the widget, not on the report that is named beside it", async () => {
    await setRights(w.lena, { manage_reports: "own" });
    const mine = await prisma.report.create({ data: { workspaceId: w.workspaceId, name: "Mine", createdById: w.lena.id } });
    const widget = (reportId: string) => prisma.reportWidget.create({ data: { reportId, title: "Old", widgetType: "TABLE", config: {} } });
    const [theirs, own] = [await widget(w.reportId), await widget(mine.id)];
    const change = (person: { id: string }, reportId: string, widgetId: string) => call(person, "update_report_widget", { reportId, widgetId, title: "New" });
    expect(await change(w.lena, mine.id, theirs.id)).toEqual(refused(/Manage Reports/));
    expect(await change(w.olaf, mine.id, theirs.id)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect((await prisma.reportWidget.findUniqueOrThrow({ where: { id: theirs.id } })).title).toBe("Old");
    expect(await change(w.lena, mine.id, own.id)).toMatchObject({ ok: true, data: { title: "New" } });
  });
});

describe("a team of another workspace", () => {
  it("leaves no project, no section and no change behind", async () => {
    const other = await prisma.workspace.create({ data: { name: "Other", slug: `other-${w.workspace.slug}`, companyId: w.company.id } });
    const { id: teamId } = await prisma.team.create({ data: { workspaceId: other.id, name: "Strangers" } });
    const notFound = { ok: false, code: "NOT_FOUND", message: "Team not found" };
    const count = async () => [await prisma.project.count(), await prisma.section.count()];
    const before = await count();
    expect(await call(w.olaf, "create_project", { name: "New", teamId })).toEqual(notFound);
    expect(await call(w.olaf, "create_section", { projectId: w.a.projectId, name: "New", teamId })).toEqual(notFound);
    expect(await call(w.olaf, "update_project", { projectId: w.a.projectId, teamId })).toEqual(notFound);
    expect(await count()).toEqual(before);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: w.a.projectId } })).teamId).toBeNull();
    const made = await call(w.olaf, "create_project", { name: "New", teamId: w.teamId });
    expect(made).toMatchObject({ ok: true, data: { teamId: w.teamId } });
    expect(await call(w.olaf, "create_section", { projectId: w.a.projectId, name: "New", teamId: w.teamId })).toMatchObject({ ok: true, data: { teamId: w.teamId } });
  });
});

describe("notifications", () => {
  it("a connection shows and marks only those of its workspace", async () => {
    const other = await prisma.workspace.create({ data: { name: "Other", slug: `other-${w.workspace.slug}`, companyId: w.company.id } });
    const note = (workspaceId: string | null) => prisma.notification.create({ data: { userId: w.lena.id, workspaceId, type: "note", title: `ZZELSE ${workspaceId}` } });
    const [elsewhere, nowhere] = [await note(other.id), await note(null)];
    const listed = await call(w.lena, "list_notifications");
    expect(listed).toMatchObject({ ok: true, data: { total: 2 } });
    expect(JSON.stringify(listed)).not.toContain("ZZELSE");
    expect(await call(w.lena, "mark_notification_read", { notificationId: elsewhere.id })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await call(w.lena, "mark_notification_read", { notificationId: "all" })).toMatchObject({ ok: true });
    const unread = await prisma.notification.findMany({ where: { userId: w.lena.id, isRead: false }, select: { id: true } });
    expect(unread.map(({ id }) => id).sort()).toEqual([elsewhere.id, nowhere.id].sort());
  });
});

describe("the log of calls", () => {
  it("without View Audit Log somebody reads only their own calls, and is told so", async () => {
    const client = await prisma.oAuthClient.create({ data: { clientId: `client_${w.workspaceId}`, name: "Assistant", vendor: "other", redirectUris: [] } });
    for (const { id: userId } of [w.olaf, w.lena]) {
      const connection = await prisma.assistantConnection.create({
        data: {
          userId, workspaceId: w.workspaceId, oauthClientId: client.id, accessTokenHash: `a_${userId}`, refreshTokenHash: `r_${userId}`, scopes: [],
          accessTokenExpiresAt: new Date(), refreshTokenExpiresAt: new Date(),
        },
      });
      await prisma.mCPToolInvocation.create({
        data: { connectionId: connection.id, userId, workspaceId: w.workspaceId, assistantVendor: "other", toolName: "list_tags", paramsSummary: {}, resultStatus: "ok", durationMs: 1 },
      });
    }
    await setRights(w.lena, { view_audit_log: false });
    const mine = await call(w.lena, "list_mcp_invocations");
    expect(mine).toMatchObject({ ok: true, data: { onlyOwnCalls: true } });
    const people = (answer: Answer) => new Set((answer.ok ? (answer.data["items"] as { userId: string }[]) : []).map(({ userId }) => userId));
    expect(people(mine)).toEqual(new Set([w.lena.id]));
    const all = await call(w.tarek, "list_mcp_invocations");
    expect(all).toMatchObject({ ok: true, data: { onlyOwnCalls: false } });
    expect(people(all)).toContain(w.olaf.id);
  });
});

describe("people of the workspace", () => {
  it("without View Members the names stay, and only who the owners and admins are is said about them", async () => {
    await setRights(w.lena, { view_members: false });
    const { data } = (await call(w.lena, "list_workspace_members")) as { ok: true; data: { members: Record<string, unknown>[] } };
    expect(data.members).toHaveLength(5);
    expect(data.members.find((one) => one["userId"] === w.olaf.id)).toMatchObject({ name: "Olaf", email: "", role: "OWNER" });
    expect(data.members.find((one) => one["userId"] === w.gina.id)).toMatchObject({ email: "", role: null, joinedAt: null });
    expect(await call(w.tarek, "list_workspace_members")).toMatchObject({
      data: { members: expect.arrayContaining([expect.objectContaining({ userId: w.olaf.id, role: "OWNER", email: w.olaf.email })]) },
    });
  });
});

describe("values of routine tasks", () => {
  it("come without the address of whoever entered them, unless the reader may see addresses", async () => {
    const routine = await prisma.routine.create({
      data: { workspaceId: w.workspaceId, name: "Morning", creatorId: w.olaf.id, frequency: "DAILY", startDate: new Date("2027-01-01") },
    });
    const task = await prisma.routineTask.create({ data: { routineId: routine.id, title: "Measure" } });
    const run = await prisma.routineRun.create({ data: { routineId: routine.id, scheduledAt: new Date("2027-01-02") } });
    await prisma.routineRunTask.create({
      data: { runId: run.id, routineTaskId: task.id, isCompleted: true, completedAt: new Date(), completedById: w.olaf.id, completionData: 5 },
    });
    await setRights(w.gina, { use_mcp_tools: true, view_routines: "workspace" }, BUILT_IN_ROLE_DEFAULTS.GUEST.capabilities);
    await prisma.routineParticipant.create({ data: { routineId: routine.id, userId: w.gina.id } });
    const seen = await call(w.gina, "get_routine_task_values", { routineTaskId: task.id });
    expect(seen).toMatchObject({ ok: true, data: { items: [{ submittedBy: { id: w.olaf.id }, value: 5 }] } });
    expect(JSON.stringify(seen)).not.toContain(w.olaf.email);
  });
});
