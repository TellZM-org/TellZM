/** Spec 086 T063: who may invite a guest to which projects, and what lists of members and projects say about it. */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, type ProjectScope } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import projectsRoute from "../projects.route.js";
import workspacesRoute from "../workspaces.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";

vi.mock("../../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/queues.js")>();
  return { ...actual, emailsQueue: { ...actual.emailsQueue, add: vi.fn(async () => undefined) } };
});

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workspacesRoute, projectsRoute], { withAdminAuth: true });
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

let w: AccessWorld;
/** An administrator whose projects are only their own ones. */
let ada: string;
beforeEach(async () => {
  w = await accessWorld();
  await giveRights(w.owner, "OWNER", "workspace");
  ada = await personWithRights("Ada", "ADMIN", "own");
});

async function personWithRights(name: string, type: "ADMIN" | "MEMBER" | "GUEST", view: ProjectScope): Promise<string> {
  const id = await w.person(name, { type, view });
  await giveRights(id, type, view);
  return id;
}

/** Everything the built-in role of this type may do, with its own setting for projects. */
async function giveRights(userId: string, type: "OWNER" | "ADMIN" | "MEMBER" | "GUEST", view: ProjectScope) {
  await prisma.workspaceRole.updateMany({
    where: { members: { some: { userId, workspaceId: w.workspaceId } } },
    data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS[type].capabilities, view_projects: view } },
  });
}

async function as(userId: string, method: "GET" | "POST", path: string, payload?: object) {
  setActingUser({ id: userId });
  const res = await app.inject({ method, url: `/workspaces/${w.workspaceId}/${path}`, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() };
}
const invite = (userId: string, email: string, projectIds?: string[], role = "GUEST") =>
  as(userId, "POST", "invite", { email, role, ...(projectIds ? { projectIds } : {}) });

it("only projects whose members the inviter may manage; any other is answered like a missing one, and nobody is invited", async () => {
  const [mine, closed, deleted] = [await w.project([ada]), await w.project(), await w.project([ada], { deletedAt: new Date() })];
  const elsewhere = await (await accessWorld()).project();
  const before = await prisma.workspaceMember.count();

  const missing = await invite(ada, "gina@example.test", ["no-such-project"]);
  expect(missing.status).toBe(404);
  for (const id of [closed, deleted, elsewhere]) expect(await invite(ada, "gina@example.test", [mine, id])).toEqual(missing);
  expect((await invite(ada, "gina@example.test", [mine], "MEMBER")).status).toBe(400);
  expect(await prisma.workspaceMember.count()).toBe(before);

  const { status, body } = await invite(ada, "gina@example.test", [mine, mine]);
  expect(status).toBe(201);
  expect(body.data).toMatchObject({ role: "GUEST" });
  expect(JSON.stringify(body)).not.toMatch(/inviteProjectIds|inviteToken/);
  expect(await prisma.workspaceMember.findUniqueOrThrow({ where: { id: body.data.id } })).toMatchObject({ inviteProjectIds: [mine] });
});

it("the list of members names the projects of open invitations the asker can open, and counts the others", async () => {
  const [mine, closed] = [await w.project([ada], { name: "Mine" }), await w.project([], { name: "ZZCLOSED" })];
  const gone = await w.project();
  await invite(w.owner, "gina@example.test", [mine, closed, gone]);
  await invite(w.owner, "mia@example.test", undefined, "MEMBER");
  await prisma.project.update({ where: { id: gone }, data: { deletedAt: new Date() } });

  type Row = { status: string; user: { email: string }; inviteProjects?: unknown; inviteProjectsClosed?: unknown };
  const rows = async (userId: string): Promise<Row[]> => (await as(userId, "GET", "members")).body.data;
  const of = (list: Row[], email: string) => list.find((row) => row.user.email === email);

  const forAda = await rows(ada);
  expect(of(forAda, "gina@example.test")).toMatchObject({ status: "pending", inviteProjects: [{ id: mine, name: "Mine" }], inviteProjectsClosed: 1 });
  expect(of(forAda, "mia@example.test")).toMatchObject({ inviteProjects: [], inviteProjectsClosed: 0 });
  expect(JSON.stringify(forAda)).not.toMatch(/ZZCLOSED|inviteProjectIds/);
  for (const row of forAda.filter(({ status }) => status === "active")) {
    expect(row).not.toHaveProperty("inviteProjects");
    expect(row).not.toHaveProperty("inviteProjectsClosed");
  }
  expect(of(await rows(w.owner), "gina@example.test")).toMatchObject({ inviteProjectsClosed: 0, inviteProjects: [{ id: mine }, { id: closed }] });
});

it("the list of projects says where the asker may manage the members", async () => {
  const mia = await personWithRights("Mia", "MEMBER", "workspace");
  const gina = await personWithRights("Gina", "GUEST", "own");
  const [led, other] = [await w.project([mia, gina, ada]), await w.project([mia, gina, ada])];
  await prisma.projectMember.updateMany({ where: { projectId: led, userId: { in: [mia, gina] } }, data: { role: "ADMIN" } });

  const manages = async (userId: string) => {
    const { body } = await as(userId, "GET", "projects");
    const list: { id: string; canManageMembers: boolean }[] = body.data;
    return Object.fromEntries(list.map(({ id, canManageMembers }) => [id, canManageMembers]));
  };
  expect(await manages(w.owner)).toEqual({ [led]: true, [other]: true });
  expect(await manages(ada)).toEqual({ [led]: true, [other]: true });
  expect(await manages(mia)).toEqual({ [led]: true, [other]: false });
  expect(await manages(gina)).toEqual({ [led]: false, [other]: false });
});
