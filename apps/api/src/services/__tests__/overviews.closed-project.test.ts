/**
 * Spec 086, T021: My Work, buckets, all work, dashboards and the work feed hold open projects only, counts included.
 * An assigned task of a closed project stands in the personal lists, with the name of its project and nothing else of it.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { buildCombinedTree } from "../all-work/tree-builder.service.js";
import * as buckets from "../bucket.service.js";
import * as dashboard from "../dashboard.service.js";
import * as myWork from "../my-work.service.js";
import * as teamDashboard from "../team-dashboard.service.js";
import { getWorkFeed } from "../work-feed.service.js";

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

function dataOf<T>(result: { data: T } | { error: string; message: string; data?: undefined }): T {
  if (result.data === undefined) throw new Error("refused");
  return result.data;
}

function expectNoTrace(answer: unknown): void {
  const text = JSON.stringify(answer);
  expect(text).not.toContain("ZZCLOSED");
  for (const id of w.closedIds) expect(text).not.toContain(id);
}

const setTask = (id: string, data: { assigneeId?: string; status?: string; completedAt?: Date; dueDate?: Date; deletedAt?: Date }) =>
  prisma.task.update({ where: { id }, data });

describe("My Work", () => {
  it("shows open projects and assigned tasks; the task of a closed project names it without an address", async () => {
    await setTask(w.a.taskId, { assigneeId: w.lena.id });
    const answer = dataOf(await myWork.getMyWork(prisma, w.lena.id, {}));
    const tasks = answer.items.flatMap((item) => (item.type === "task" ? [item] : []));
    expect(tasks.map(({ title, projectName }) => [title, projectName]).sort()).toEqual([["ZZOPEN task", "ZZOPEN"], ["ZZTASK", "ZZBUDGET"]]);
    expect(tasks.find((task) => task.id === w.assignedId)?.projectSlug).toBe("");
    expect(tasks.find((task) => task.id === w.a.taskId)?.projectSlug).not.toBe("");
    expect(answer.items.filter((item) => item.type === "project").map((item) => item.id)).toEqual([w.a.projectId]);
    expect(answer.total).toBe(3);
    expectNoTrace(answer);

    const nils = dataOf(await myWork.getMyWork(prisma, w.nils.id, {}));
    expect(nils).toMatchObject({ items: [], total: 0 });
  });

  it("its dashboard counts and names the same tasks, and no own activity in a closed project", async () => {
    await setTask(w.a.taskId, { assigneeId: w.lena.id, dueDate: inDays(2) });
    await setTask(w.assignedId, { dueDate: inDays(3) });
    for (const taskId of [w.a.taskId, w.b.taskId, w.assignedId]) {
      await prisma.activityLog.create({ data: { taskId, actorId: w.lena.id, type: "commented" } });
    }
    const answer = dataOf(await myWork.getMyDashboard(prisma, w.lena.id));
    const upcoming = answer.upcomingTasks.flatMap((day) => day.tasks);
    expect(upcoming.map((task) => [task.title, task.projectSlug === ""])).toEqual([["ZZOPEN task", false], ["ZZTASK", true]]);
    expect(answer.quickStats.totalTasks).toBe(2);
    expect(answer.recentActivity.map((entry) => entry.entityName).sort()).toEqual(["ZZOPEN task", "ZZTASK"]);
    expectNoTrace(answer);
  });
});

describe("buckets", () => {
  it("group assigned tasks and open projects; what was put in earlier and is closed now is gone", async () => {
    const groups = dataOf(await buckets.getGroupedView(prisma, w.lena.id, {})).groups;
    const items = groups.flatMap((group) => group.items);
    expect(items.map((item) => item.title).sort()).toEqual(["ZZOPEN", "ZZTASK"]);
    expect(items.find((item) => item.title === "ZZTASK")).not.toHaveProperty("slug");
    expectNoTrace(groups);

    const assignments = dataOf(await buckets.listAssignments(prisma, w.lena.id, {}));
    expect(assignments.map((row) => row.entityId)).toEqual([w.a.taskId]);
  });

  it("take in open things only, and say the same about a closed and an invented one", async () => {
    const put = (entityType: "TASK" | "PROJECT" | "SECTION", entityId: string) =>
      buckets.assignToBucket(prisma, w.lena.id, w.bucketId, [{ entityType: "TASK", entityId: w.a.secondId }, { entityType, entityId }]);
    const invented = await put("TASK", "clinvented0000");
    expect(invented).toMatchObject({ error: "NOT_FOUND" });
    for (const [type, id] of [["TASK", w.b.taskId], ["PROJECT", w.b.projectId], ["SECTION", w.b.sectionId], ["TASK", w.c.taskId]] as const) {
      expect(await put(type, id)).toEqual(invented);
    }
    expect(await prisma.bucketAssignment.count({ where: { userId: w.lena.id, entityId: w.a.secondId } })).toBe(0);
    for (const [type, id] of [["TASK", w.assignedChildId], ["PROJECT", w.a.projectId], ["SECTION", w.a.sectionId]] as const) {
      expect(await put(type, id)).toEqual({ data: { assigned: 2 } });
    }
  });

  it("of a closed thing are as unknown as those of an invented one", async () => {
    const of = (type: string, id: string) => buckets.getEffectiveBucket(prisma, w.lena.id, type, id);
    const invented = await of("TASK", "clinvented0000");
    expect([await of("TASK", w.b.taskId), await of("PROJECT", w.b.projectId)]).toEqual([invented, invented]);
    expect((await of("TASK", w.a.taskId)).data.bucketId).toBe(w.bucketId);
  });
});

describe("all work", () => {
  const tree = async (userId: string, filters = {}) => dataOf(await buildCombinedTree(prisma, w.workspaceId, userId, filters));

  it("holds the open project complete, and a closed one as its name above the assigned tasks", async () => {
    await prisma.project.update({ where: { id: w.b.projectId }, data: { color: "#123456" } });
    // Assigned below a task that stays closed: nobody else brings it up.
    await prisma.task.create({
      data: {
        workspaceId: w.workspaceId, projectId: w.b.projectId, parentTaskId: w.b.taskId, title: "ZZTASK part", status: "done",
        creatorId: w.olaf.id, assigneeId: w.lena.id,
      },
    });
    const answer = await tree(w.lena.id);
    expect(answer.projects.map((project) => project.name)).toEqual(["ZZOPEN", "ZZBUDGET"]);
    const [open, closed] = answer.projects;
    expect(open?.sections.flatMap((section) => section.tasks.map((task) => task.title)).sort()).toEqual(["ZZOPEN second", "ZZOPEN task"]);
    expect(closed).toMatchObject({ id: w.b.projectId, slug: "", color: null, teamId: null, isProcessTemplate: false, sections: [] });
    expect(closed?.rootTasks.map((task) => [task.title, task.projectName, task.sectionId]).sort()).toEqual([
      ["ZZTASK part", "ZZBUDGET", null],
      ["ZZTASK", "ZZBUDGET", null],
    ]);
    expect(answer.unionCustomFields.map((field) => field.name)).toEqual(["ZZOPEN field"]);
    expectNoTrace(answer);
  });

  it("a named project narrows it and opens nothing", async () => {
    expect((await tree(w.lena.id, { projectIds: [w.b.projectId, w.c.projectId] })).projects.map((project) => project.name)).toEqual(["ZZBUDGET"]);
    expect(await tree(w.lena.id, { projectIds: [w.c.projectId] })).toEqual({ projects: [], unionCustomFields: [] });
    expect((await tree(w.nils.id)).projects).toEqual([]);
    expect((await tree(w.tarek.id)).projects.map((project) => project.name).sort()).toEqual(["ZZBUDGET", "ZZCLOSED team", "ZZOPEN"]);
  });
});

describe("dashboard of the workspace", () => {
  beforeEach(async () => {
    for (const id of [w.a.taskId, w.a.secondId, w.a.childId]) await setTask(id, { assigneeId: w.lena.id, dueDate: inDays(-2) });
    await setTask(w.assignedId, { dueDate: inDays(-2) });
    await setTask(w.a.childId, { deletedAt: new Date() });
  });

  it("lists and counts the person's own tasks, also the assigned one, and names open projects only", async () => {
    await prisma.project.update({ where: { id: w.b.projectId }, data: { color: "#123456" } });
    const answer = dataOf(await dashboard.getDashboardSummary(prisma, w.lena.id, w.workspaceId));
    expect(answer.tasks.overdue.map((task) => task.title).sort()).toEqual(["ZZOPEN second", "ZZOPEN task", "ZZTASK"]);
    expect(answer.tasks.overdue.find((task) => task.title === "ZZTASK")).toMatchObject({ projectName: "ZZBUDGET", projectColor: null });
    expect(answer.tasks.counts.overdue).toBe(3);
    expect(answer.insights.tasksCreatedThisWeek).toBe(3);
    expect(answer.projectInsights.map(({ name, totalTasks, overdueCount }) => [name, totalTasks, overdueCount])).toEqual([["ZZOPEN", 2, 2]]);
    expect(answer.workspaces[0]).toMatchObject({ projectCount: 1, projects: [{ id: w.a.projectId }] });
    expectNoTrace(answer);

    const olaf = dataOf(await dashboard.getDashboardSummary(prisma, w.olaf.id, w.workspaceId));
    expect(olaf.workspaces[0]?.projectCount).toBe(3);
  });

  it("its task list holds no deleted task, and of a closed project only what is assigned, also when that project is named", async () => {
    const list = async (projectId?: string) =>
      dataOf(await dashboard.getTaskList(prisma, w.lena.id, { group: "all", page: 1, limit: 1, ...(projectId === undefined ? {} : { projectId }) }));
    const all = await list();
    expect([all.tasks.length, all.meta.total]).toEqual([1, 3]);
    expect((await list(w.b.projectId)).meta.total).toBe(1);
    expect((await list(w.c.projectId)).meta.total).toBe(0);
    expect((await list(w.a.projectId)).meta.total).toBe(2);
  });
});

describe("a team", () => {
  beforeEach(async () => {
    const { tarek } = w;
    await setTask(w.a.taskId, { assigneeId: tarek.id, status: "in_progress", dueDate: inDays(-1) });
    await setTask(w.a.secondId, { assigneeId: tarek.id, status: "done", completedAt: inDays(-1) });
    await setTask(w.b.taskId, { assigneeId: tarek.id, status: "in_progress", dueDate: inDays(-1) });
    await setTask(w.b.secondId, { assigneeId: tarek.id, status: "done", completedAt: inDays(-1) });
    await setTask(w.c.taskId, { assigneeId: tarek.id, status: "blocked" });
  });

  it("shows on its dashboard the work in projects open to the reader, in every figure", async () => {
    const answer = dataOf(await teamDashboard.getTeamDashboard(prisma, w.teamId, w.lena.id));
    expect(answer.summary).toEqual({ totalTasks: 2, openTasks: 0, inProgressTasks: 1, doneTasks: 1, overdueTasks: 1 });
    expect(answer.members.find((member) => member.id === w.tarek.id)).toMatchObject({
      openTasks: 1, overdueTasks: 1, inProgressTasks: 1, currentFocus: { title: "ZZOPEN task" },
    });
    expect(answer.projectBreakdown).toEqual([
      { projectId: w.a.projectId, projectName: "ZZOPEN", projectColor: null, taskCount: 2, doneCount: 1, overdueCount: 1 },
    ]);
    expect(answer.activity.map((entry) => entry.taskTitle)).toEqual(["ZZOPEN task"]);
    expect(answer.pinnedTasks.map((pin) => pin.title)).toEqual(["ZZOPEN task"]);
    expect(answer.blockers).toEqual([]);
    expectNoTrace(answer);

    const olaf = dataOf(await teamDashboard.getTeamDashboard(prisma, w.teamId, w.olaf.id));
    // Tarek's five and the one of Lena.
    expect(olaf.summary.totalTasks).toBe(6);
    expect([olaf.pinnedTasks.length, olaf.blockers.length, olaf.projectBreakdown.length]).toEqual([3, 1, 3]);
    const nils = dataOf(await teamDashboard.getTeamDashboard(prisma, w.teamId, w.nils.id));
    expect([nils.summary.totalTasks, nils.projectBreakdown, nils.activity, nils.pinnedTasks]).toEqual([0, [], [], []]);
  });

  it("does not say from which project a task came", async () => {
    await prisma.activityLog.create({ data: { taskId: w.a.taskId, actorId: w.tarek.id, type: "moved_project", before: w.b.projectId, after: w.a.projectId } });
    const { activity } = dataOf(await teamDashboard.getTeamDashboard(prisma, w.teamId, w.lena.id));
    expect(activity.map((entry) => entry.type)).toContain("moved_project");
    expectNoTrace(activity);
  });

  it("counts in its analytics the same projects everywhere", async () => {
    const of = async (userId: string) => {
      const answer = dataOf(await teamDashboard.getTeamAnalytics(prisma, w.teamId, userId, "30d"));
      const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
      const by = answer.memberContributions;
      return [sum(answer.weeklyCompleted.map((week) => week.count)), sum(by.map((m) => m.tasksCompleted)), sum(by.map((m) => m.commentsCount))];
    };
    expect(await of(w.lena.id)).toEqual([1, 1, 1]);
    expect(await of(w.olaf.id)).toEqual([2, 2, 3]);
  });

  it("pins and unpins tasks of open projects only", async () => {
    await prisma.teamMember.update({ where: { teamId_userId: { teamId: w.teamId, userId: w.lena.id } }, data: { role: "LEAD" } });
    const pin = (taskId: string) => teamDashboard.pinTask(prisma, w.teamId, taskId, w.lena.id);
    const unpin = (taskId: string) => teamDashboard.unpinTask(prisma, w.teamId, taskId, w.lena.id);

    expect(await pin(w.b.secondId)).toEqual(await pin("clinvented0000"));
    expect(await pin(w.assignedId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await unpin(w.b.taskId)).toEqual(await unpin("clinvented0000"));
    expect(await prisma.teamPinnedTask.count({ where: { teamId: w.teamId } })).toBe(3);
    expect(await pin(w.a.secondId)).toMatchObject({ data: { taskId: w.a.secondId } });
    expect(await unpin(w.a.secondId)).toEqual({ data: { deleted: true } });
  });
});

it("the work feed holds the assigned task without the address of its closed project", async () => {
  await setTask(w.a.taskId, { assigneeId: w.lena.id });
  const { items } = await getWorkFeed(prisma, w.workspaceId, w.lena.id);
  const open = await prisma.project.findUniqueOrThrow({ where: { id: w.a.projectId } });
  expect(items.map(({ title, parentName, parentHref }) => [title, parentName, parentHref])).toEqual([
    ["ZZOPEN task", "ZZOPEN", `/__ws__/projects/${open.slug}`],
    ["ZZTASK", "ZZBUDGET", ""],
  ]);
  expectNoTrace(items);
  // "None" shows no assigned tasks either.
  await setTask(w.a.taskId, { assigneeId: w.nils.id });
  expect((await getWorkFeed(prisma, w.workspaceId, w.nils.id)).items).toEqual([]);
});
