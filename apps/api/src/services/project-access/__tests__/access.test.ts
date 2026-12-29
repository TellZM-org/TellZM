import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import {
  canOpen,
  getProjectAccess,
  hideClosed,
  openProject,
  openProjectIds,
  openTask,
  projectSql,
  projectWhere,
  taskWhere,
  whoCanOpen,
  type ProjectAccess,
} from "../access.js";
import { Prisma } from "@prisma/client";
import { accessWorld, type AccessWorld } from "./world.js";

// Lena sees her own projects only. A is hers, B is closed to her; one task of B is assigned to her.
let w: AccessWorld;
let lena: string;
let nils: string;
let gina: string;
let [a, b]: string[] = [];
let ids: { inA: string; mine: string; child: string; grandchild: string; above: string; other: string };

beforeEach(async () => {
  w = await accessWorld();
  lena = await w.person("Lena", { view: "own" });
  nils = await w.person("Nils", { view: "none" });
  gina = await w.person("Gina", { type: "GUEST", view: "own" });
  a = await w.project([w.owner, lena, gina]);
  b = await w.project([w.owner]);
  const above = await w.task(b);
  const mine = await w.task(b, { assigneeId: lena, parentTaskId: above });
  const child = await w.task(b, { parentTaskId: mine });
  ids = {
    inA: await w.task(a),
    above,
    mine,
    child,
    grandchild: await w.task(b, { parentTaskId: child }),
    other: await w.task(b, { assigneeId: nils }),
  };
});

const accessOf = (userId: string, options: { withDeleted?: true } = {}) => getProjectAccess(prisma, userId, w.workspaceId, options);
const tasksOf = async (access: ProjectAccess, assigned: boolean) =>
  (await prisma.task.findMany({ where: taskWhere(access, { assigned }), select: { id: true } })).map((row) => row.id).sort();

describe("what a person sees in the workspace", () => {
  it("lists open projects and assigned tasks with everything below them, never those above", async () => {
    expect(await accessOf(lena)).toEqual({
      workspaceId: w.workspaceId,
      all: false,
      projectIds: [a],
      taskIds: [ids.mine, ids.child, ids.grandchild].sort(),
    });
    expect(await accessOf(w.owner)).toEqual({ workspaceId: w.workspaceId, all: true });
  });

  it("a task that got below its own subtask does not go round for ever", async () => {
    const top = await w.task(b!, { assigneeId: lena });
    const below = await w.task(b!, { parentTaskId: top });
    await prisma.task.update({ where: { id: top }, data: { parentTaskId: below } });
    const access = await getProjectAccess(prisma, lena, w.workspaceId);
    expect(access.all ? [] : access.taskIds).toEqual(expect.arrayContaining([top, below]));
  });

  it("none: not even an assigned task", async () => {
    expect(await accessOf(nils)).toEqual({ workspaceId: w.workspaceId, all: false, projectIds: [], taskIds: [] });
  });

  it("deleted tasks and tasks of deleted projects are not in it", async () => {
    await prisma.task.update({ where: { id: ids.child }, data: { deletedAt: new Date() } });
    const access = await accessOf(lena);
    expect(!access.all && access.taskIds).toEqual([ids.mine]);
    await prisma.project.update({ where: { id: b }, data: { deletedAt: new Date() } });
    const later = await accessOf(lena);
    expect(!later.all && later.taskIds).toEqual([]);
  });

  it("a grant for each project is not a grant for all: the next project stays closed", async () => {
    await w.grant({ user: nils }, a!);
    await w.grant({ user: nils }, b!);
    const access = await accessOf(nils);
    expect(access).toMatchObject({ all: false, projectIds: [a, b].sort() });
    expect(await openProjectIds(prisma, access)).toEqual([a, b].sort());
    await w.project();
    expect(await openProjectIds(prisma, await accessOf(nils))).toHaveLength(2);
    expect(await openProjectIds(prisma, await accessOf(w.owner))).toHaveLength(3);
  });

  it("somebody outside gets nothing", async () => {
    expect(await accessOf(await w.user("Stranger"))).toEqual({ workspaceId: w.workspaceId, all: false, projectIds: [], taskIds: [] });
  });
});

describe("filters for lists", () => {
  it("tasks with and without the assigned ones", async () => {
    const access = await accessOf(lena);
    expect(await tasksOf(access, true)).toEqual([ids.inA, ids.mine, ids.child, ids.grandchild].sort());
    expect(await tasksOf(access, false)).toEqual([ids.inA]);
    expect(await tasksOf(await accessOf(w.owner), false)).toHaveLength(6);
    expect(await tasksOf(await accessOf(nils), true)).toEqual([]);
  });

  it("a condition of the caller narrows and never replaces the rule", async () => {
    const access = await accessOf(lena);
    const read = async (...and: Prisma.TaskWhereInput[]) =>
      (await prisma.task.findMany({ where: taskWhere(access, { assigned: false }, ...and), select: { id: true } })).length;
    expect(await read({ projectId: b })).toBe(0);
    expect(await read({ OR: [{ projectId: b }, { assigneeId: nils }] })).toBe(0);
    expect(await prisma.project.count({ where: projectWhere(access, { id: b }) })).toBe(0);
    expect(await prisma.project.count({ where: projectWhere(access) })).toBe(1);
  });

  it("stay inside the workspace and leave out deleted projects, also for people who see all", async () => {
    const other = await accessWorld();
    await other.task(await other.project());
    const access = await accessOf(w.owner);
    expect(await prisma.project.count({ where: projectWhere(access) })).toBe(2);
    expect(await tasksOf(access, true)).toHaveLength(6);
    await prisma.project.update({ where: { id: b }, data: { deletedAt: new Date() } });
    expect(await prisma.project.count({ where: projectWhere(access) })).toBe(1);
    expect(await tasksOf(access, true)).toEqual([ids.inA]);
  });

  it("the bin sees deleted projects of the person", async () => {
    await prisma.project.updateMany({ where: { id: { in: [a!, b!] } }, data: { deletedAt: new Date() } });
    const access = await accessOf(lena, { withDeleted: true });
    expect(await prisma.project.findMany({ where: projectWhere(access), select: { id: true } })).toEqual([{ id: a }]);
    expect(await tasksOf(access, false)).toEqual([ids.inA]);
  });

  it("raw SQL", async () => {
    const count = async (access: ProjectAccess) => {
      const rows = await prisma.$queryRaw<{ n: bigint }[]>(
        Prisma.sql`SELECT count(*) AS n FROM "Task" t WHERE t."workspaceId" = ${w.workspaceId} AND ${projectSql(access, Prisma.sql`t."projectId"`)}`,
      );
      return Number(rows[0]!.n);
    };
    expect([await count(await accessOf(lena)), await count(await accessOf(nils)), await count(await accessOf(w.owner))]).toEqual([1, 0, 6]);
  });
});

it("something already read", async () => {
  const access = await accessOf(lena);
  expect(canOpen(access, { projectId: a })).toBe(true);
  expect(canOpen(access, { projectId: b })).toBe(false);
  expect(canOpen(access, { projectId: b, taskId: ids.child })).toBe(true);
  expect(canOpen(access, { projectId: b, taskId: ids.above })).toBe(false);
  // An unknown project is closed; without any reference it is not about a project.
  expect(canOpen(access, { taskId: ids.above })).toBe(false);
  expect(canOpen(access, {})).toBe(true);
  expect(hideClosed(access, [{ p: a, n: "A" }, { p: b, n: "B" }], (row) => ({ projectId: row.p }), () => ({ closed: true as const }))).toEqual([
    { p: a, n: "A" },
    { closed: true },
  ]);
});

describe("one project", () => {
  it("closed, deleted, foreign and invented are one answer", async () => {
    const other = await accessWorld();
    const foreign = await other.project([other.owner]);
    const deleted = await w.project([lena], { deletedAt: new Date() });
    const answers = await Promise.all([b!, deleted, foreign, "invented"].map((id) => openProject(prisma, id, lena, "read")));
    for (const answer of answers) expect(answer).toEqual({ error: "NOT_FOUND", message: "Project not found" });
  });

  it("open ones say who asks; guests read and do not change", async () => {
    expect(await openProject(prisma, a!, lena, "take_part")).toEqual({
      project: { id: a, workspaceId: w.workspaceId },
      member: { userId: lena, role: "MEMBER" },
    });
    expect(await openProject(prisma, a!, gina, "read")).toMatchObject({ member: { role: "GUEST" } });
    expect(await openProject(prisma, a!, gina, "take_part")).toMatchObject({ error: "FORBIDDEN" });
    // A closed project never says "forbidden", also not to a guest who wants to change it.
    expect(await openProject(prisma, b!, gina, "take_part")).toMatchObject({ error: "NOT_FOUND" });
  });

  it("the bin may ask for a deleted one", async () => {
    const deleted = await w.project([lena], { deletedAt: new Date() });
    expect(await openProject(prisma, deleted, lena, "read", { withDeleted: true })).toMatchObject({ project: { id: deleted } });
    expect(await openProject(prisma, deleted, nils, "read", { withDeleted: true })).toMatchObject({ error: "NOT_FOUND" });
  });
});

describe("one task", () => {
  const via = async (taskId: string, userId: string) => {
    const found = await openTask(prisma, taskId, userId, "read");
    return "error" in found ? found.error : found.via;
  };

  it("opens through the project or an assignment", async () => {
    expect(await via(ids.inA, lena)).toBe("project");
    expect(await via(ids.mine, lena)).toBe("assignment");
    expect(await via(ids.grandchild, lena)).toBe("assignment");
    expect(await via(ids.above, lena)).toBe("NOT_FOUND");
    expect(await via(ids.other, lena)).toBe("NOT_FOUND");
    expect(await via(ids.other, nils)).toBe("NOT_FOUND");
    expect(await via(ids.other, w.owner)).toBe("project");
    expect(await via("invented", lena)).toBe("NOT_FOUND");
  });

  it("closes when the assignment ends", async () => {
    await prisma.task.update({ where: { id: ids.mine }, data: { assigneeId: null } });
    expect([await via(ids.mine, lena), await via(ids.child, lena)]).toEqual(["NOT_FOUND", "NOT_FOUND"]);
  });

  it("deleted ones only for the bin", async () => {
    await prisma.task.update({ where: { id: ids.inA }, data: { deletedAt: new Date() } });
    expect(await via(ids.inA, lena)).toBe("NOT_FOUND");
    expect(await openTask(prisma, ids.inA, lena, "read", { withDeleted: true })).toMatchObject({ via: "project" });
  });

  it("guests read and do not change", async () => {
    expect(await openTask(prisma, ids.inA, gina, "read")).toMatchObject({ via: "project" });
    expect(await openTask(prisma, ids.inA, gina, "take_part")).toMatchObject({ error: "FORBIDDEN" });
    expect(await openTask(prisma, ids.mine, gina, "take_part")).toMatchObject({ error: "NOT_FOUND" });
  });
});

it("several people for one thing gives the same answer as each person alone", async () => {
  const stranger = await w.user("Stranger");
  const everybody = [w.owner, lena, nils, gina, stranger];
  for (const taskId of [...Object.values(ids), "invented"]) {
    const alone: string[] = [];
    for (const userId of everybody) if (!("error" in (await openTask(prisma, taskId, userId, "read")))) alone.push(userId);
    expect([...(await whoCanOpen(prisma, w.workspaceId, everybody, { taskId }))].sort(), taskId).toEqual(alone.sort());
  }
  for (const projectId of [a!, b!]) {
    const alone: string[] = [];
    for (const userId of everybody) if (!("error" in (await openProject(prisma, projectId, userId, "read")))) alone.push(userId);
    expect([...(await whoCanOpen(prisma, w.workspaceId, everybody, { projectId }))].sort()).toEqual(alone.sort());
  }
  // About no project: every active member.
  expect((await whoCanOpen(prisma, w.workspaceId, everybody, {})).size).toBe(4);
});
