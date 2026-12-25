import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import projectsRoute from "../projects.route.js";
import recurringRoute from "../recurring.route.js";
import sectionsRoute from "../sections.route.js";
import tasksRoute from "../tasks.route.js";
import timeTrackingRoute from "../time-tracking.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "./closed-project-world.js";

// The answers of the requests about projects, sections and tasks (spec 086, FR-007): closed and missing are the same 404,
// a guest who changes something gets a 403.

vi.mock("../../services/workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));

let app: FastifyInstance;
let w: ClosedProjectWorld;
beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, projectsRoute, sectionsRoute, tasksRoute, recurringRoute, timeTrackingRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  w = await closedProjectWorld();
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Ids = { projectId: string; sectionId: string; taskId: string; itemId: string; commentId: string; linkId: string };
type Ask = [method: Method, path: string, body?: object];
const invented: Ids = { projectId: "x", sectionId: "x", taskId: "x", itemId: "x", commentId: "x", linkId: "x" };
const body = { type: "doc", content: [] };

const reads = (ids: Ids): Ask[] => [
  ["GET", `/projects/${ids.projectId}`],
  ["GET", `/projects/${ids.projectId}/document`],
  ["GET", `/projects/${ids.projectId}/members`],
  ["GET", `/projects/${ids.projectId}/statuses`],
  ["GET", `/projects/${ids.projectId}/sections`],
  ["GET", `/projects/${ids.projectId}/tasks`],
  ["GET", `/tasks/${ids.taskId}`],
  ["GET", `/tasks/${ids.taskId}/activity`],
  ["GET", `/tasks/${ids.taskId}/links`],
  ["GET", `/tasks/${ids.taskId}/comments`],
  ["GET", `/tasks/${ids.taskId}/watchers`],
  ["GET", `/tasks/${ids.taskId}/time-entries`],
];
const changes = (ids: Ids): Ask[] => [
  ["PATCH", `/projects/${ids.projectId}/document`, { sections: [] }],
  ["POST", `/projects/${ids.projectId}/sections`, { name: "New" }],
  ["POST", `/projects/${ids.projectId}/sections/reorder`, { sections: [{ id: ids.sectionId, sortOrder: 1 }] }],
  ["PATCH", `/sections/${ids.sectionId}`, { name: "New" }],
  ["DELETE", `/sections/${ids.sectionId}`],
  ["POST", "/tasks", { projectId: ids.projectId, title: "New" }],
  ["PATCH", `/tasks/${ids.taskId}`, { title: "New" }],
  ["POST", `/tasks/${ids.taskId}/move`, { sortOrder: 1 }],
  ["POST", `/tasks/${ids.taskId}/duplicate`],
  ["POST", `/projects/${ids.projectId}/tasks/reorder`, { items: [{ id: ids.taskId, parentTaskId: null }] }],
  ["POST", "/tasks/bulk", { action: "set_status", taskIds: [ids.taskId], payload: { status: "done" } }],
  ["POST", `/tasks/${ids.taskId}/links`, { targetTaskId: w.assignedId, linkType: "RELATED" }],
  ["DELETE", `/tasks/${ids.taskId}/links/${ids.linkId}`],
  ["POST", `/tasks/${ids.taskId}/checklist`, { title: "New" }],
  ["DELETE", `/tasks/${ids.taskId}/checklist/${ids.itemId}`],
  ["POST", `/tasks/${ids.taskId}/checklist/reorder`, { items: [{ id: ids.itemId, sortOrder: 1 }] }],
  ["POST", `/tasks/${ids.taskId}/comments`, { body }],
  ["POST", `/tasks/${ids.taskId}/recurring`, { frequency: "DAILY", interval: 1, startDate: "2027-01-01T00:00:00.000Z", timezone: "UTC" }],
  ["POST", `/tasks/${ids.taskId}/time-entries`, { duration: 5 }],
  ["DELETE", `/tasks/${ids.taskId}`],
];

async function ask(person: { id: string }, [method, url, payload]: Ask) {
  setActingUser(person);
  const res = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
  return { status: res.statusCode, body: res.body };
}

describe("a closed project", () => {
  it("answers every request like one that does not exist", async () => {
    const requests = (ids: Ids) => [...reads(ids), ...changes(ids)];
    const missing = requests(invented);
    for (const [index, request] of requests(w.c).entries()) {
      const closed = await ask(w.lena, request);
      expect(closed.status, `${request[0]} ${request[1]}: ${closed.body}`).toBe(404);
      expect(closed, request[1]).toEqual(await ask(w.lena, missing[index]!));
    }
  });

  it("the members too, for somebody without the right to see members", async () => {
    await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { view_projects: "own" } } });
    expect((await ask(w.lena, ["GET", `/projects/${w.c.projectId}/members`])).status).toBe(404);
    expect((await ask(w.lena, ["GET", `/projects/${w.a.projectId}/members`])).status).toBe(403);
    expect((await ask(w.lena, ["POST", `/projects/${w.c.projectId}/members`, { userId: w.lena.id }])).status).toBe(404);
  });
});

it("an open project is there; a guest reads it, and a change is a 403", async () => {
  for (const request of reads(w.a)) {
    // The list of members needs a right of its own, which guests do not have.
    const expected = request[1].endsWith("/members") ? 403 : 200;
    expect((await ask(w.gina, request)).status, request[1]).toBe(expected);
  }
  for (const request of changes(w.a)) {
    const answer = await ask(w.gina, request);
    expect(answer.status, `${request[0]} ${request[1]}: ${answer.body}`).toBe(403);
  }
});

it("a person who cannot be given or cannot watch a task is a 422", async () => {
  expect(await ask(w.lena, ["PATCH", `/tasks/${w.a.taskId}`, { assigneeId: w.nils.id }])).toMatchObject({
    status: 422, body: expect.stringContaining("ASSIGNEE_CANNOT_SEE"),
  });
  expect(await ask(w.olaf, ["POST", `/tasks/${w.c.taskId}/watchers`, { userId: w.lena.id }])).toMatchObject({
    status: 422, body: expect.stringContaining("CANNOT_SEE_TASK"),
  });
});

it("the lists of the workspace leave out what is closed, and what is there stays", async () => {
  await prisma.timeEntry.create({ data: { taskId: w.c.taskId, userId: w.lena.id, duration: 5, description: "ZZCLOSED work" } });
  for (const list of ["projects", "projects?includeProcess=true", "tasks", `tasks?projectId=${w.c.projectId}`, "recurring", "time-entries"]) {
    const answer = await ask(w.lena, ["GET", `/workspaces/${w.workspaceId}/${list}`]);
    expect(answer.status, list).toBe(200);
    expect(answer.body, list).not.toContain("ZZCLOSED");
  }
  expect((await ask(w.lena, ["GET", `/workspaces/${w.workspaceId}/projects`])).body).toContain("ZZOPEN");
});
