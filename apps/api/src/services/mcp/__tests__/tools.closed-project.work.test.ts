/** Projects, tasks, activity and calls through the assistant's tools (spec 086): what is closed to the person is not there. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { listInvocations } from "../audit.js";
import { stubToolContext } from "../tool-registry.js";
import { getAuditTools } from "../tools/audit.tools.js";
import { getProjectsTools } from "../tools/projects.tools.js";
import { getTasksTools } from "../tools/tasks.tools.js";
import { getWorkspaceTools } from "../tools/workspace.tools.js";

vi.mock("../../workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));

const tools = [...getProjectsTools(), ...getTasksTools(), ...getWorkspaceTools(), ...getAuditTools()];
let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

/** The tool's answer, or the text of its refusal. */
async function call(person: { id: string }, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const tool = tools.find((one) => one.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const stub = stubToolContext();
  const purpose = tool.requiredScope?.endsWith(".write") ? "change" : "read";
  const ctx = { ...stub, prisma, purpose, connection: { ...stub.connection, userId: person.id, workspaceId: w.workspaceId } } as const;
  return tool.handler(args, ctx).catch((err: Error) => err.message);
}

describe("projects and their parts", () => {
  it("lists and searches have what is open", async () => {
    expect(await call(w.lena, "list_projects")).toMatchObject({ items: [{ name: "ZZOPEN" }] });
    const found = JSON.stringify(await call(w.lena, "search_tasks", { search: "zz" }));
    expect(found).toContain("ZZOPEN task");
    expect(found).toContain('"ZZTASK"');
    expect(found).not.toContain("ZZCLOSED");
    expect(await call(w.lena, "search_tasks", { projectId: w.b.projectId })).toBe("Project not found");
  });

  it("a closed project is not found by any of its tools, and a guest changes nothing in an open one", async () => {
    const section = { key: "scope", title: "Scope", content: "New" };
    const reads = ["get_project", "list_sections", "list_project_members", "get_project_document"];
    const changes: [string, object][] = [["set_project_document_section", section], ["replace_project_document", { sections: [section] }], ["create_section", { name: "New" }]];
    for (const [name, args] of [...reads.map((read): [string, object] => [read, {}]), ...changes]) {
      const { projectId } = w.c;
      expect([await call(w.lena, name, { projectId, ...args }), await call(w.lena, name, { projectId: "invented", ...args })], name).toEqual(
        ["Project not found", "Project not found"],
      );
    }
    for (const name of reads) expect(await call(w.gina, name, { projectId: w.a.projectId }), name).toBeTypeOf("object");
    for (const [name, args] of changes) expect(await call(w.gina, name, { projectId: w.a.projectId, ...args }), name).toMatch(/^Forbidden/);
    expect(await call(w.lena, "update_section", { sectionId: w.c.sectionId, name: "New" })).toBe("Section not found");
  });

  it("the one update_section takes every field, and only people of the workspace", async () => {
    expect(tools.filter((tool) => tool.name === "update_section")).toHaveLength(1);
    const { sectionId } = w.a;
    const changed = await call(w.lena, "update_section", { sectionId, description: "Plan", assigneeId: w.tarek.id, startDate: "2027-01-05", estimateMinutes: 30 });
    expect(changed).toMatchObject({ description: "Plan", assigneeId: w.tarek.id, startDate: new Date("2027-01-05"), estimateMinutes: 30 });
    expect(await call(w.lena, "update_section", { sectionId, startDate: null })).toMatchObject({ startDate: null, description: "Plan" });
    expect(await call(w.lena, "update_section", { sectionId, assigneeId: "invented" })).toBe("User not found");
  });
});

describe("move_task", () => {
  it("does not leave the workspace and does not reach a closed project", async () => {
    const other = await prisma.workspace.create({ data: { name: "Other", slug: `other-${w.workspace.slug}`, companyId: w.company.id } });
    await prisma.workspaceMember.create({ data: { workspaceId: other.id, userId: w.olaf.id, role: "OWNER" } });
    const elsewhere = await prisma.project.create({ data: { workspaceId: other.id, name: "Elsewhere", slug: "elsewhere" } });
    const { taskId } = w.a;
    expect(await call(w.olaf, "move_task", { taskId, projectId: elsewhere.id })).toMatch(/not found/);
    expect(await call(w.lena, "move_task", { taskId, projectId: w.c.projectId })).toMatch(/not found/);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).projectId).toBe(w.a.projectId);
    expect(await call(w.olaf, "move_task", { taskId, projectId: w.c.projectId })).toEqual({ ok: true });
  });
});

describe("activity and calls", () => {
  it("activity of a closed task stays in the list without its content", async () => {
    await prisma.activityLog.deleteMany();
    for (const [taskId, title] of [[w.a.taskId, "ZZOPEN old"], [w.c.taskId, "ZZCLOSED old"], [w.assignedId, "ZZTASK old"]] as const) {
      await prisma.activityLog.create({ data: { taskId, actorId: w.olaf.id, type: "title_changed", before: title, after: "New" } });
    }
    const all = await call(w.lena, "list_workspace_activity");
    expect(all).toMatchObject({ total: 3 });
    expect(JSON.stringify(all)).not.toMatch(new RegExp(`ZZCLOSED|${w.c.taskId}|${w.c.projectId}`));
    expect(all).toHaveProperty("items", expect.arrayContaining([
      expect.objectContaining({ taskId: w.a.taskId, before: "ZZOPEN old" }),
      expect.objectContaining({ taskId: w.assignedId, before: "ZZTASK old" }),
      expect.objectContaining({ taskId: null, before: null, after: null, closed: true, type: "title_changed" }),
    ]));
    const none = { items: [], total: 0, limit: 100 };
    expect(await call(w.lena, "list_workspace_activity", { taskId: w.c.taskId })).toEqual(none);
    expect(await call(w.lena, "list_workspace_activity", { taskId: "invented" })).toEqual(none);
    expect(await call(w.tarek, "list_workspace_activity", { taskId: w.c.taskId })).toMatchObject({ items: [{ before: "ZZCLOSED old" }] });
  });

  it("a call stays in the list without what it says about a closed project", async () => {
    const client = await prisma.oAuthClient.create({ data: { clientId: `client_${w.workspaceId}`, name: "Assistant", vendor: "other", redirectUris: [] } });
    const connect = (userId: string) =>
      prisma.assistantConnection.create({
        data: {
          userId, workspaceId: w.workspaceId, oauthClientId: client.id, accessTokenHash: `a_${userId}`, refreshTokenHash: `r_${userId}`, scopes: [],
          accessTokenExpiresAt: new Date(), refreshTokenExpiresAt: new Date(),
        },
      });
    const [olafs, lenas] = [await connect(w.olaf.id), await connect(w.lena.id)];
    const record = (connection: { id: string; userId: string }, paramsSummary: Record<string, string>) =>
      prisma.mCPToolInvocation.create({
        data: { connectionId: connection.id, userId: connection.userId, workspaceId: w.workspaceId, assistantVendor: "other", toolName: "some_tool", paramsSummary, resultStatus: "ok", durationMs: 1 },
      });
    await record(olafs, { projectId: w.c.projectId, sectionId: w.c.sectionId, status: "done" });
    await record(olafs, { taskId: w.assignedId, projectId: w.a.projectId });
    await record(olafs, { taskId: w.b.taskId, search: "ZZCLOSED" });
    await record(lenas, { taskId: w.c.taskId, search: "my words" });

    const listed = [{ status: "done" }, { taskId: w.assignedId, projectId: w.a.projectId }, {}, { search: "my words" }];
    expect(await call(w.lena, "list_mcp_invocations")).toMatchObject({ total: 4 });
    expect(await call(w.lena, "list_mcp_invocations")).toHaveProperty(
      "items", expect.arrayContaining(listed.map((paramsSummary) => expect.objectContaining({ paramsSummary }))),
    );
    expect(JSON.stringify(await call(w.tarek, "list_mcp_invocations"))).toContain("ZZCLOSED");
    const own = await listInvocations(prisma, { readerId: w.lena.id, workspaceId: w.workspaceId }, { connectionId: lenas.id }, 10);
    expect(own.items.map((item) => item.paramsSummary)).toEqual([{ search: "my words" }]);
  });
});
