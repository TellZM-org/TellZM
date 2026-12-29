import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities } from "@axon/shared-types";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { isServiceError } from "../../lib/service-result.js";
import { createWorkspace } from "../workspace.service.js";

/**
 * How many statements the daily screens send to the database (spec 088 T008, SC-006). Every one is waited for, and spec 086
 * got slow by a few more on every page.
 *
 * The numbers are those of before spec 088, as upper limits. LOWER ONE when a change saves statements. Raise one only for a
 * reason that is written beside it: a right is decided from what the request has read already (research R3 of spec 088).
 */
const LIMITS: Record<string, { full: number; limited: number }> = {
  board: { full: 35, limited: 69 },
  "task list": { full: 9, limited: 13 },
  "one task": { full: 40, limited: 66 },
  "project list": { full: 8, limited: 23 },
  "My Work": { full: 10, limited: 17 },
  "change a task": { full: 23, limited: 27 },
  "bulk change of 20": { full: 222, limited: 382 },
};
const BULK = 20;

// The outbound events and the workflow rules of a change run after the answer. They are held here, so that they count too.
const background = vi.hoisted(() => ({ running: new Set<Promise<unknown>>() }));
function held<A extends unknown[], R>(run: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) => {
    const work = run(...args);
    background.running.add(work);
    const done = () => void background.running.delete(work);
    work.then(done, done);
    return work;
  };
}
vi.mock("../outbound-events/event-bus.js", async (original) => {
  const real = await original<typeof import("../outbound-events/event-bus.js")>();
  return { ...real, emitEvent: held(real.emitEvent) };
});
vi.mock("../workflow/events.js", async (original) => {
  const real = await original<typeof import("../workflow/events.js")>();
  return { ...real, publishWorkflowEvents: held(real.publishWorkflowEvents) };
});

/** The client of the app under test: it notes every statement. */
const counted = new PrismaClient({
  datasources: { db: { url: process.env["DATABASE_URL"] } },
  log: [{ emit: "event", level: "query" }],
});
let statements: string[] = [];
counted.$on("query", ({ query }) => {
  statements.push(query);
});

/** The notes arrive in order but a little late: once this one is here, all before it are. */
let marks = 0;
async function mark(): Promise<number> {
  const text = `/* mark ${(marks += 1)} */`;
  await counted.$queryRawUnsafe(`SELECT 1 ${text}`);
  return vi.waitUntil(() => statements.findIndex((query) => query.includes(text)) + 1, { timeout: 10_000, interval: 2 });
}

/** The statements of one action, with what it leaves running. The begin and end of a transaction are not counted. */
async function statementsOf(action: () => Promise<void>): Promise<string[]> {
  const from = await mark();
  await action();
  // A finished piece may start the next one a few turns later.
  for (let idle = 0; idle < 20; idle++) {
    if (background.running.size > 0) {
      await Promise.allSettled(background.running);
      idle = 0;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  const to = await mark();
  return statements.slice(from, to - 1).filter((query) => !/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|SET )/.test(query));
}

type Person = "full" | "limited";
type World = Awaited<ReturnType<typeof seed>>;

/**
 * "full" is the owner. "limited" sees and edits only their own: a member of one of two projects, with a team, and with one
 * task in the closed one. What they change is assigned to them, so nothing above the task has to be looked at.
 */
async function seed() {
  const user = (name: string) => prisma.user.create({ data: { clerkId: `count-${name}`, email: `${name}@example.test`, name } });
  const [full, limited] = [await user("full"), await user("limited")];
  const company = await prisma.company.create({ data: { name: "Count", slug: "count" } });
  await prisma.companyMember.create({ data: { companyId: company.id, userId: full.id, role: "OWNER", isActive: true } });
  const created = await createWorkspace(prisma, full.id, { name: "Count", slug: "count", companyId: company.id });
  if (isServiceError(created)) throw new Error(created.message);
  const workspaceId = created.data.id;

  const capabilities: Capabilities = { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, view_projects: "own", edit_tasks: "own" };
  const role = await prisma.workspaceRole.create({ data: { workspaceId, name: "Limited", capabilities } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: limited.id, role: "MEMBER", isActive: true, roleId: role.id } });
  await prisma.team.create({ data: { workspaceId, name: "Team", members: { create: [{ userId: full.id }, { userId: limited.id }] } } });

  const project = (name: string, members: string[]) =>
    prisma.project.create({
      data: {
        workspaceId, name, slug: name,
        members: { create: members.map((userId) => ({ userId })) },
        sections: { create: [{ name: "One", sortOrder: 1 }, { name: "Two", sortOrder: 2 }] },
        customFields: { create: { name: "Size", type: "TEXT" } },
      },
      include: { sections: true, customFields: true },
    });
  const [open, closed] = [await project("open", [full.id, limited.id]), await project("closed", [full.id])];

  const tag = await prisma.tag.create({ data: { workspaceId, name: "Tag", color: "#8E84F8" } });
  const task = (projectId: string, n: number, over: { sectionId?: string; parentTaskId?: string } = {}) =>
    prisma.task.create({
      data: {
        workspaceId, projectId, title: `Task ${n}`, status: "todo", sortOrder: n, creatorId: full.id, assigneeId: limited.id,
        tags: { create: { tagId: tag.id } },
        checklistItems: { create: { title: "Item", sortOrder: 1 } },
        ...over,
      },
    });
  const tasks: string[] = [];
  for (let n = 1; n <= BULK; n++) tasks.push((await task(open.id, n, { sectionId: open.sections[n % 2]!.id })).id);
  const [first, second] = tasks as [string, string];
  await task(open.id, 101, { parentTaskId: first });
  const elsewhere = await task(closed.id, 102);
  await task(closed.id, 103, { parentTaskId: elsewhere.id });
  await prisma.customFieldValue.create({ data: { taskId: first, customFieldId: open.customFields[0]!.id, value: "L" } });
  await prisma.taskLink.create({ data: { sourceTaskId: first, targetTaskId: second, linkType: "RELATED" } });
  await prisma.comment.create({ data: { taskId: first, authorId: full.id, body: "Hello" } });
  await prisma.taskWatcher.create({ data: { taskId: first, userId: full.id } });
  return { people: { full: full.id, limited: limited.id }, workspaceId, project: open.id, tasks, first };
}

type Ask = (method: "GET" | "PATCH" | "POST", url: string, payload?: Record<string, unknown>) => Promise<unknown>;

// One request after the other: side by side, two of them may share a statement or not.
const readAll = async (ask: Ask, urls: string[]) => {
  for (const url of urls) await ask("GET", url);
};
const ACTIONS: Record<string, (ask: Ask, world: World, priority: "HIGH" | "LOW") => Promise<unknown>> = {
  board: (ask, { project, workspaceId }) =>
    readAll(ask, [
      `/projects/${project}`,
      ...["sections", "tasks", "custom-fields", "views"].map((part) => `/projects/${project}/${part}`),
      `/workspaces/${workspaceId}/members`,
    ]),
  "task list": (ask, { project }) => ask("GET", `/projects/${project}/tasks?includeSubtasks=true&includeChecklists=true`),
  "one task": (ask, { first }) =>
    readAll(ask, [`/tasks/${first}`, ...["comments", "watchers", "guidance", "time-entries"].map((part) => `/tasks/${first}/${part}`)]),
  "project list": (ask, { workspaceId }) => ask("GET", `/workspaces/${workspaceId}/projects`),
  "My Work": (ask) => ask("GET", "/my-work"),
  "change a task": (ask, { first }, priority) => ask("PATCH", `/tasks/${first}`, { priority }),
  "bulk change of 20": async (ask, { tasks }, priority) => {
    const answer = await ask("POST", "/tasks/bulk", { action: "set_priority", taskIds: tasks, payload: { priority } });
    expect(answer).toMatchObject({ data: { processed: BULK, failed: [] } });
  },
};

describe("statements per screen", () => {
  let app: FastifyInstance;
  let world: World;

  beforeAll(async () => {
    app = Fastify();
    app.decorate("prisma", counted);
    app.decorateRequest("user", null);
    app.addHook("onRequest", async (request) => {
      request.user = await prisma.user.findUnique({ where: { id: String(request.headers["x-user"]) } });
    });
    for (const plugin of [
      await import("../../plugins/permission.plugin.js"),
      await import("../../routes/projects.route.js"),
      await import("../../routes/sections.route.js"),
      await import("../../routes/tasks.route.js"),
      await import("../../routes/custom-fields.route.js"),
      await import("../../routes/workspaces.route.js"),
      await import("../../routes/process-guidance.route.js"),
      await import("../../routes/time-tracking.route.js"),
      await import("../../routes/my-work.route.js"),
    ]) {
      await app.register(plugin.default);
    }
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await counted.$disconnect();
  });
  beforeEach(async () => {
    statements = [];
    world = await seed();
  });

  const cases = Object.entries(LIMITS).flatMap(([name, limits]) =>
    (["full", "limited"] as const).map((person) => ({ name, person, limit: limits[person] })),
  );
  it.each(cases.map((one) => [`${one.name}, ${one.person}: at most ${one.limit}`, one] as const))("%s", async (_title, { name, person, limit }) => {
    const ask: Ask = async (method, url, payload) => {
      const answer = await app.inject({ method, url, headers: { "x-user": world.people[person satisfies Person] }, ...(payload ? { payload } : {}) });
      expect(answer.statusCode, `${method} ${url}: ${answer.body}`).toBe(200);
      return answer.json();
    };
    const action = ACTIONS[name];
    if (action === undefined) throw new Error(`no action ${name}`);
    // The first run fills what the process keeps for a while; which test ran before must not matter.
    await statementsOf(async () => void (await action(ask, world, "HIGH")));
    const sent = await statementsOf(async () => void (await action(ask, world, "LOW")));
    if (process.env["SHOW_STATEMENTS"]) console.log(`${name}, ${person}: ${sent.length}\n${sent.map((query) => query.slice(0, 160)).join("\n")}`);
    expect(sent.length, `statements:\n${sent.join("\n")}`).toBeLessThanOrEqual(limit);
    expect(sent.length).toBeGreaterThan(0);
  });
});
