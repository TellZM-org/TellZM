/**
 * Five bugs seen in the walks of spec 088, through the routes, because three of them were fields that the request
 * schema dropped without a word: a task and its milestone stay together, a task and a project keep their team, the lead
 * of a team is somebody who is in it, and a routine goes to another person.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { appendSortOrder } from "../../lib/workflow/actions/task-common.js";
import projectsRoute from "../projects.route.js";
import routinesRoute from "../routines.route.js";
import tasksRoute from "../tasks.route.js";
import teamsRoute from "../teams.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "./closed-project-world.js";

vi.mock("../../services/workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));
vi.mock("../../services/outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, projectsRoute, routinesRoute, tasksRoute, teamsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

let w: ClosedProjectWorld;
/** Two sections of the open project, each with a milestone, and a milestone of another project. */
let one: string, two: string, inOne: string, inTwo: string, elsewhere: string;
beforeEach(async () => {
  w = await closedProjectWorld();
  setActingUser(w.olaf);
  const section = async (projectId: string, name: string, parentSectionId?: string) =>
    (await prisma.section.create({ data: { projectId, name, parentSectionId, isMilestone: parentSectionId !== undefined } })).id;
  one = w.a.sectionId;
  two = await section(w.a.projectId, "Two");
  inOne = await section(w.a.projectId, "In one", one);
  inTwo = await section(w.a.projectId, "In two", two);
  elsewhere = await section(w.c.projectId, "Elsewhere", w.c.sectionId);
});

type Method = "POST" | "PATCH";
const send = async (method: Method, url: string, payload: object) => {
  const res = await app.inject({ method, url, payload });
  return { status: res.statusCode, body: res.json<{ data?: { id: string }; error?: { message: string } }>() };
};
const placeOf = async (id: string) => {
  const { sectionId, subSectionId } = await prisma.task.findUniqueOrThrow({ where: { id } });
  return [sectionId, subSectionId];
};
const put = (id: string, sectionId: string | null, subSectionId: string | null) => prisma.task.update({ where: { id }, data: { sectionId, subSectionId } });

describe("a new task", () => {
  const add = async (data: object) => {
    const { status, body } = await send("POST", "/tasks", { projectId: w.a.projectId, title: "New", ...data });
    return body.data ? placeOf(body.data.id) : status;
  };

  it("under a milestone is in it and in the section above it, however it is named", async () => {
    expect(await add({ sectionId: inOne })).toEqual([one, inOne]);
    expect(await add({ subSectionId: inOne })).toEqual([one, inOne]);
    expect(await add({ sectionId: one, subSectionId: inOne })).toEqual([one, inOne]);
    expect(await add({ sectionId: one })).toEqual([one, null]);
    expect(await add({})).toEqual([null, null]);
  });

  it("does not go into a milestone of another section or project", async () => {
    expect(await add({ sectionId: two, subSectionId: inOne })).toBe(404);
    expect(await add({ subSectionId: elsewhere })).toBe(404);
    expect(await add({ sectionId: elsewhere })).toBe(404);
    expect(await add({ subSectionId: two })).toBe(404);
  });

  it("below another one is in the milestone of that one, also for whom only that task is open", async () => {
    await put(w.a.taskId, one, inOne);
    expect(await add({ parentTaskId: w.a.taskId, sectionId: one })).toEqual([one, inOne]);
    expect(await add({ parentTaskId: w.a.taskId, sectionId: two })).toEqual([two, null]);
    const above = (await prisma.section.create({ data: { projectId: w.b.projectId, name: "Milestone", parentSectionId: w.b.sectionId } })).id;
    await put(w.assignedId, w.b.sectionId, above);
    setActingUser(w.lena);
    const below = { projectId: w.b.projectId, parentTaskId: w.assignedId };
    expect(await add({ ...below, sectionId: w.b.sectionId })).toEqual([w.b.sectionId, above]);
    expect(await add({ ...below, subSectionId: elsewhere })).toBe(404);
  });

  it("the copy of a task stays beside it", async () => {
    await put(w.a.taskId, one, inOne);
    expect((await send("POST", "/tasks/bulk", { action: "duplicate", taskIds: [w.a.taskId] })).status).toBe(200);
    const copy = await prisma.task.findFirstOrThrow({ where: { title: "ZZOPEN task (copy)" } });
    expect(await placeOf(copy.id)).toEqual([one, inOne]);
  });
});

describe("another section", () => {
  const ways: [string, (id: string, sectionId: string) => Promise<{ status: number }>][] = [
    ["a change", (id, sectionId) => send("PATCH", `/tasks/${id}`, { sectionId })],
    ["a move", (id, sectionId) => send("POST", `/tasks/${id}/move`, { sectionId, sortOrder: 1 })],
    ["a move of several", (id, sectionId) => send("POST", "/tasks/bulk", { action: "move", taskIds: [id], payload: { sectionId } })],
    ["a new order", (id, sectionId) => send("POST", `/projects/${w.a.projectId}/tasks/reorder`, { items: [{ id, parentTaskId: null, sectionId }] })],
  ];
  it.each(ways)("%s takes the task out of its milestone", async (_name, go) => {
    await put(w.a.taskId, one, inOne);
    expect((await go(w.a.taskId, two)).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([two, null]);
  });

  it.each(ways.slice(0, 3))("%s to a milestone goes into the section above it, too", async (_name, go) => {
    await put(w.a.taskId, one, inOne);
    expect((await go(w.a.taskId, inTwo)).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([two, inTwo]);
  });

  it("a milestone alone brings its section, and one of another section is refused", async () => {
    await put(w.a.taskId, one, inOne);
    expect((await send("PATCH", `/tasks/${w.a.taskId}`, { subSectionId: inTwo })).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([two, inTwo]);
    for (const wrong of [{ sectionId: one, subSectionId: inTwo }, { subSectionId: elsewhere }, { sectionId: elsewhere }]) {
      expect((await send("PATCH", `/tasks/${w.a.taskId}`, wrong)).status).toBe(404);
    }
    expect(await placeOf(w.a.taskId)).toEqual([two, inTwo]);
    expect((await send("PATCH", `/tasks/${w.a.taskId}`, { subSectionId: null })).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([two, null]);
  });

  it("what does not change stays, also in the bin; several that are moved to their own section leave its milestones", async () => {
    await put(w.a.taskId, one, inOne);
    await prisma.section.updateMany({ where: { id: { in: [one, inOne] } }, data: { deletedAt: new Date() } });
    expect((await send("PATCH", `/tasks/${w.a.taskId}`, { title: "Other", sectionId: one })).status).toBe(200);
    expect((await send("POST", `/tasks/${w.a.taskId}/move`, { sectionId: one, sortOrder: 5 })).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([one, inOne]);
    expect((await send("POST", "/tasks/bulk", { action: "move", taskIds: [w.a.taskId], payload: { sectionId: one } })).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([one, null]);
  });

  it.each(ways.slice(0, 3))("%s to the milestone it is in changes nothing", async (_name, go) => {
    await put(w.a.taskId, one, inOne);
    expect((await go(w.a.taskId, inOne)).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([one, inOne]);
  });

  it("another project leaves both behind", async () => {
    await put(w.a.taskId, one, inOne);
    expect((await send("POST", `/tasks/${w.a.taskId}/move`, { projectId: w.c.projectId, sortOrder: 1 })).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([null, null]);
    expect((await send("POST", `/tasks/${w.a.taskId}/move`, { projectId: w.a.projectId, sectionId: inOne, sortOrder: 1 })).status).toBe(200);
    expect(await placeOf(w.a.taskId)).toEqual([one, inOne]);
  });

  it("a workflow puts a task at the end of a milestone", async () => {
    await prisma.task.update({ where: { id: w.a.taskId }, data: { sectionId: one, subSectionId: inOne, sortOrder: 70_000 } });
    expect(await appendSortOrder(prisma, { projectId: w.a.projectId, sectionId: inOne })).toBeGreaterThan(70_000);
  });
});

describe("the team", () => {
  it("of a task and of a project is saved and taken away; one of another workspace is refused", async () => {
    const company = await prisma.company.create({ data: { name: "Other", slug: `other-${w.workspaceId}` } });
    const other = await prisma.workspace.create({ data: { name: "Other", slug: `other-${w.workspaceId}`, companyId: company.id } });
    const foreign = await prisma.team.create({ data: { workspaceId: other.id, name: "Foreign" } });
    const task = () => prisma.task.findUniqueOrThrow({ where: { id: w.a.taskId } });
    const project = () => prisma.project.findUniqueOrThrow({ where: { id: w.a.projectId } });
    for (const [url, row] of [[`/tasks/${w.a.taskId}`, task], [`/projects/${w.a.projectId}`, project]] as const) {
      expect((await send("PATCH", url, { teamId: w.teamId })).status, url).toBe(200);
      expect((await row()).teamId, url).toBe(w.teamId);
      expect((await send("PATCH", url, { teamId: foreign.id })).status, url).toBe(404);
      expect((await row()).teamId, url).toBe(w.teamId);
      expect((await send("PATCH", url, { teamId: null })).status, url).toBe(200);
      expect((await row()).teamId, url).toBeNull();
    }
    const made = await send("POST", "/tasks", { projectId: w.a.projectId, title: "New", teamId: w.teamId });
    expect(made.body.data).toMatchObject({ teamId: w.teamId });
    expect((await send("POST", "/tasks", { projectId: w.a.projectId, title: "New", teamId: foreign.id })).status).toBe(404);
  });

  it("gets another lead from its own members, one at a time", async () => {
    const leads = async () => (await prisma.teamMember.findMany({ where: { teamId: w.teamId, role: "LEAD" } })).map((m) => m.userId);
    for (const { id } of [w.lena, w.tarek]) {
      expect((await send("PATCH", `/teams/${w.teamId}`, { leadId: id })).status).toBe(200);
      expect(await leads()).toEqual([id]);
      expect((await prisma.team.findUniqueOrThrow({ where: { id: w.teamId } })).leadId).toBe(id);
    }
    expect((await send("PATCH", `/teams/${w.teamId}`, { name: "Crew two" })).status).toBe(200);
    expect(await leads()).toEqual([w.tarek.id]);
    expect((await send("PATCH", `/teams/${w.teamId}`, { leadId: null })).status).toBe(200);
    expect(await leads()).toEqual([]);
  });
});

describe("a routine", () => {
  it("goes to another person who may see routines", async () => {
    const { id } = await prisma.routine.create({
      data: { workspaceId: w.workspaceId, name: "Check", frequency: "DAILY", startDate: new Date(), creatorId: w.olaf.id },
    });
    const owner = async () => (await prisma.routine.findUniqueOrThrow({ where: { id } })).creatorId;
    const stranger = await prisma.user.create({ data: { clerkId: `s-${id}`, email: `s-${id}@test.local`, name: "Stranger" } });
    expect((await send("PATCH", `/routines/${id}`, { ownerId: stranger.id })).status).toBe(404);
    const role = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: w.nils.roleId } });
    await prisma.workspaceRole.update({ where: { id: role.id }, data: { capabilities: { ...(role.capabilities as object), view_routines: false } } });
    expect(await send("PATCH", `/routines/${id}`, { ownerId: w.nils.id })).toMatchObject({ status: 403, body: { error: { message: expect.stringContaining("does not show routines") } } });
    expect(await owner()).toBe(w.olaf.id);
    const tarek = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: w.tarek.roleId } });
    await prisma.workspaceRole.update({ where: { id: tarek.id }, data: { capabilities: { ...(tarek.capabilities as object), view_routines: "workspace" } } });
    expect((await send("PATCH", `/routines/${id}`, { ownerId: w.tarek.id })).status).toBe(200);
    expect(await owner()).toBe(w.tarek.id);
    expect((await send("PATCH", `/routines/${id}`, { name: "Check two" })).status).toBe(200);
    expect(await owner()).toBe(w.tarek.id);
  });
});
