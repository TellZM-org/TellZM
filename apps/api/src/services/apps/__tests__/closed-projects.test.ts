/** Spec 086, T032 and T034: an app shows, takes and deletes only what is open to the person who uses it. */
import { afterAll, beforeEach, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../../__tests__/setup.js";
import appsRoute from "../../../routes/apps.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "../../../routes/__tests__/authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { stubToolContext } from "../../mcp/tool-registry.js";
import { getAppsTools } from "../../mcp/tools/apps.tools.js";

// The app of the world has a component and a record in the closed project B. Here it also gets one of each in A.

let server: FastifyInstance;
let w: ClosedProjectWorld;
let openComponentId: string;
let openInstanceId: string;

beforeEach(async () => {
  w = await closedProjectWorld();
  await prisma.app.update({ where: { id: w.appId }, data: { editScope: "ANYONE" } });
  await prisma.appInstanceRecord.update({ where: { id: w.instanceId }, data: { name: "Budget launch", metadata: { goal: "Budget" } } });
  openComponentId = (await prisma.appComponent.create({ data: { appId: w.appId, kind: "PROJECT", primitiveId: w.a.projectId, label: "Open board" } })).id;
  openInstanceId = (
    await prisma.appInstanceRecord.create({
      data: { appId: w.appId, name: "Open launch", projectId: w.a.projectId, pageId: w.a.pageId, createdById: w.olaf.id },
    })
  ).id;
  server ??= await buildAuthzApp([appsRoute]);
});
afterAll(async () => {
  await server.close();
  await teardownAuthzHarness();
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";
async function ask(person: { id: string }, method: Method, path: string, body?: object) {
  setActingUser(person);
  const res = await server.inject({ method, url: `/apps/${w.appId}${path}`, ...(body === undefined ? {} : { payload: body }) });
  const { data, error } = res.json<{ data?: never; error?: { code: string; message: string } }>();
  return { status: res.statusCode, data: data as unknown, error, text: res.body };
}
async function tool(person: { id: string }, name: string, args: object) {
  const stub = stubToolContext();
  const found = getAppsTools().find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  const ctx = { ...stub, prisma, connection: { ...stub.connection, userId: person.id, workspaceId: w.workspaceId } };
  return found.handler({ appId: w.appId, ...args }, ctx);
}
const secrets = () => [w.b.projectId, w.b.pageId, "ZZCLOSED", "ZZBUDGET", "Budget"];
function expectNothingOfB(text: string) {
  for (const word of secrets()) expect(text).not.toContain(word);
}

it("components and records about a closed project stay in the answers, without its name and ids", async () => {
  const seenByLena = [
    await ask(w.lena, "GET", ""),
    { data: await tool(w.lena, "get_app", {}), text: JSON.stringify(await tool(w.lena, "get_app", {})) },
  ];
  for (const { data, text } of seenByLena) {
    expect(data).toMatchObject({
      components: expect.arrayContaining([
        expect.objectContaining({ id: w.componentId, kind: "PROJECT", primitiveId: null, label: null, closed: true }),
        expect.objectContaining({ id: openComponentId, primitiveId: w.a.projectId, label: "Open board" }),
      ]),
    });
    expectNothingOfB(text);
  }
  const list = await ask(w.lena, "GET", "/instances");
  expect(list.data).toMatchObject({
    items: [
      { id: openInstanceId, name: "Open launch", projectId: w.a.projectId, pageId: w.a.pageId },
      { id: w.instanceId, name: null, projectId: null, pageId: null, metadata: {}, closed: true },
    ],
  });
  expectNothingOfB(list.text);

  expect((await ask(w.olaf, "GET", "")).text).toContain(w.b.projectId);
  expect((await ask(w.olaf, "GET", "/instances")).text).toContain("Budget launch");
});

it("one record loads its project and page only when they are open", async () => {
  const closed = await ask(w.lena, "GET", `/instances/${w.instanceId}`);
  expect(closed).toMatchObject({ status: 200, data: { instance: { name: null, closed: true }, primitives: { project: null, page: null } } });
  expectNothingOfB(closed.text);
  expectNothingOfB(JSON.stringify(await tool(w.lena, "get_app_instance", { instanceId: w.instanceId })));

  const open = await ask(w.lena, "GET", `/instances/${openInstanceId}`);
  expect(open.data).toMatchObject({ instance: { name: "Open launch" }, primitives: { project: { name: "ZZOPEN" }, page: { title: "ZZOPEN page" } } });
  const all = await ask(w.olaf, "GET", `/instances/${w.instanceId}`);
  expect(all.data).toMatchObject({ instance: { name: "Budget launch" }, primitives: { project: { name: "ZZBUDGET" }, page: { title: "ZZCLOSED page" } } });
});

it("a page shared with somebody opens in the record, without the closed project it stands in", async () => {
  await prisma.pagePermission.create({
    data: { pageId: w.b.pageId, subjectType: "user", subjectId: w.lena.id, level: "view", grantedById: w.olaf.id },
  });
  const seen = await ask(w.lena, "GET", `/instances/${w.instanceId}`);
  expect(seen.data).toMatchObject({
    instance: { name: null, projectId: null, pageId: w.b.pageId, closed: true },
    primitives: { project: null, page: { id: w.b.pageId, title: "ZZCLOSED page" } },
  });
  expect(seen.text).not.toContain(w.b.projectId);
  expect(seen.text).not.toContain("ZZBUDGET");
});

it("a search does not find a record by the name it hides", async () => {
  const names = async (person: { id: string }, search: string) => {
    const { data } = await ask(person, "GET", `/instances?search=${search}`);
    return (data as { items: { name: string | null }[] }).items.map((item) => item.name);
  };
  expect(await names(w.lena, "launch")).toEqual(["Open launch"]);
  expect(await names(w.lena, "budget")).toEqual([]);
  expect(await names(w.olaf, "launch")).toEqual(["Open launch", "Budget launch"]);
});

it("only an open project or page becomes a part; a closed one is refused like one that does not exist", async () => {
  const free = await prisma.appInstanceRecord.create({ data: { appId: w.appId, name: "Free", createdById: w.lena.id } });
  const add = (kind: string, primitiveId: string) => ask(w.lena, "POST", "/components", { kind, primitiveId, label: "New" });
  const attach = (field: string, primitiveId: string) => ask(w.lena, "POST", `/instances/${free.id}/attach`, { field, primitiveId });
  // B is already a component: "already added" would tell that it exists.
  for (const [kind, id] of [["PROJECT", w.b.projectId], ["PAGE", w.b.pageId]] as const) {
    const refused = await add(kind, id);
    const missing = await add(kind, "missing");
    expect(refused).toMatchObject({ status: 400, error: { code: "BROKEN_PRIMITIVE_REFERENCE" } });
    expect(refused.error?.message.replace(id, "missing")).toBe(missing.error?.message);
  }
  for (const [field, id] of [["projectId", w.b.projectId], ["pageId", w.b.pageId]] as const) {
    const refused = await attach(field, id);
    expect(refused).toMatchObject({ status: 400, error: { code: "INSTANCE_POINTER_INVALID" } });
    expect(refused.error).toEqual((await attach(field, "missing")).error);
  }
  expect(await add("PAGE", w.a.pageId)).toMatchObject({ status: 201, data: { primitiveId: w.a.pageId } });
  expect(await attach("projectId", w.a.projectId)).toMatchObject({ status: 200, data: { projectId: w.a.projectId } });
});

it("what is hidden cannot be overwritten, and replacing the project does not show the name", async () => {
  const change = (body: object) => ask(w.lena, "PATCH", `/instances/${w.instanceId}`, body);
  expect(await change({ name: "Mine" })).toMatchObject({ status: 403 });
  expect(await change({ metadata: {} })).toMatchObject({ status: 403 });
  expect(await ask(w.lena, "POST", `/instances/${w.instanceId}/attach`, { field: "projectId", primitiveId: w.a.projectId })).toMatchObject({ status: 403 });
  expect(await ask(w.lena, "PATCH", `/components/${w.componentId}`, { label: "Mine" })).toMatchObject({ status: 403 });

  const done = await change({ status: "completed" });
  expect(done).toMatchObject({ status: 200, data: { status: "completed", name: null, closed: true } });
  const moved = await ask(w.lena, "PATCH", `/components/${w.componentId}`, { sortOrder: 9 });
  expect(moved).toMatchObject({ status: 200, data: { sortOrder: 9, label: null, closed: true } });
  expectNothingOfB(done.text + moved.text);
  expect(await prisma.appInstanceRecord.findUniqueOrThrow({ where: { id: w.instanceId } })).toMatchObject({ name: "Budget launch", projectId: w.b.projectId });
});

it("a wire names only what is open to the person who saves it, and hides what is closed to the one who reads", async () => {
  const wire = (projectId: string) => ({ sourceEvent: "task.created", targetAction: "task.create", actionConfig: { projectId, title: "Next" } });
  const refused = await ask(w.lena, "POST", "/wires", wire(w.b.projectId));
  expect(refused).toMatchObject({ status: 400, error: { code: "VALIDATION_ERROR" } });
  expect(refused.error).toEqual((await ask(w.lena, "POST", "/wires", wire("missing"))).error);
  const mine = await ask(w.lena, "POST", "/wires", wire(w.a.projectId));
  expect(mine.status).toBe(201);

  const olafs = await ask(w.olaf, "POST", "/wires", wire(w.b.projectId));
  expect(olafs).toMatchObject({ status: 201, data: { actionConfig: { projectId: w.b.projectId } } });
  const { id } = olafs.data as { id: string };
  const seen = await ask(w.lena, "GET", "");
  expect(seen.data).toMatchObject({
    wires: [{ actionConfig: { projectId: w.a.projectId } }, { id, targetAction: "task.create", actionConfig: {}, closed: true }],
  });
  expectNothingOfB(seen.text);
  expect(await ask(w.lena, "PATCH", `/wires/${id}`, { actionConfig: {} })).toMatchObject({ status: 403 });
  expect(await ask(w.olaf, "PATCH", `/wires/${id}`, { enabled: false })).toMatchObject({ status: 200, data: { actionConfig: { projectId: w.b.projectId } } });
});

it("a copy of an app contains only what is open to the person who copies, and no wire that lost its source", async () => {
  const from = (sourceComponentId: string) => ({ appId: w.appId, sourceComponentId, sourceEvent: "task.created", targetAction: "notification.send" });
  await prisma.appWire.createMany({ data: [from(w.componentId), from(openComponentId)] });
  const copyOf = async (person: { id: string }) => {
    const { data } = await ask(person, "POST", "/duplicate", {});
    return prisma.app.findUniqueOrThrow({ where: { id: (data as { id: string }).id }, include: { components: true, wires: true } });
  };
  const lenas = await copyOf(w.lena);
  expect(lenas.components.map((c) => c.primitiveId)).toEqual([w.a.projectId]);
  expect(lenas.wires.map((x) => x.sourceComponentId)).toEqual([lenas.components[0]?.id]);
  const olafs = await copyOf(w.olaf);
  expect([olafs.components.length, olafs.wires.length]).toEqual([2, 2]);
});

const isDeleted = async (id: string) =>
  ((await prisma.project.findUnique({ where: { id } })) ?? (await prisma.page.findUniqueOrThrow({ where: { id } }))).deletedAt !== null;

it("deleting a record deletes only the projects and pages that the person may delete, and names the rest", async () => {
  // Lena may edit the app; her role does not include deleting projects, and the page is somebody else's.
  const { capabilities } = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: w.lena.roleId } });
  await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { ...(capabilities as object), delete_projects: "none" } } });
  expect(await ask(w.lena, "DELETE", `/instances/${openInstanceId}?cascadePrimitives=all`)).toMatchObject({
    status: 200,
    data: { deletedPrimitives: [], keptPrimitives: [{ kind: "PROJECT", id: w.a.projectId }, { kind: "PAGE", id: w.a.pageId }] },
  });
  const closed = await ask(w.lena, "DELETE", `/instances/${w.instanceId}?cascadePrimitives=all`);
  expect(closed).toMatchObject({
    status: 200,
    data: { deletedPrimitives: [], keptPrimitives: [{ kind: "PROJECT", id: null, closed: true }, { kind: "PAGE", id: null, closed: true }] },
  });
  expectNothingOfB(closed.text);
  for (const id of [w.a.projectId, w.a.pageId, w.b.projectId, w.b.pageId]) expect(await isDeleted(id)).toBe(false);
  expect(await prisma.appInstanceRecord.count({ where: { appId: w.appId, deletedAt: null } })).toBe(0);
});

it("an admin deletes an app with the project they can open; the one closed to them stays and the answer says so", async () => {
  await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: w.workspaceId, userId: w.lena.id } }, data: { role: "ADMIN" } });
  const answer = await tool(w.lena, "delete_app", { cascadePrimitives: "all" });
  expect(answer).toMatchObject({
    deletedPrimitives: [{ kind: "PROJECT", id: w.a.projectId }],
    keptPrimitives: [{ kind: "PROJECT", id: null, closed: true }],
  });
  expectNothingOfB(JSON.stringify(answer));
  expect([await isDeleted(w.a.projectId), await isDeleted(w.b.projectId)]).toEqual([true, false]);
});
