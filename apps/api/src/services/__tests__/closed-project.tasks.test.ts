import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { createLink, deleteLink, getLinksForTask } from "../task-link.service.js";
import {
  bulkAction, createTask, deleteTask, duplicateTask, getTask, getTaskActivity, listWorkspaceTasks, moveTask, reorderProjectTasks, updateTask,
} from "../task.service.js";

// Tasks of closed projects, and what an assigned task opens (spec 086, FR-006 to FR-008).

vi.mock("../workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));
vi.mock("../outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));

let w: ClosedProjectWorld;
let lena: string;
beforeEach(async () => {
  w = await closedProjectWorld();
  lena = w.lena.id;
});
const missing = (thing: string) => ({ error: "NOT_FOUND", message: `${thing} not found` });
const notAssignable = { error: "ASSIGNEE_CANNOT_SEE" };

describe("the task list of the workspace", () => {
  const titles = async (userId: string, filters: Parameters<typeof listWorkspaceTasks>[3]) =>
    (await listWorkspaceTasks(prisma, w.workspaceId, userId, filters)).data.map((task) => task.title).sort();

  it("has the open projects and the assigned task; naming a project only narrows it", async () => {
    expect(await titles(lena, {})).toEqual(["ZZOPEN second", "ZZOPEN task", "ZZTASK"]);
    expect(await titles(lena, { projectId: w.b.projectId })).toEqual(["ZZTASK"]);
    expect(await titles(lena, { projectId: w.c.projectId })).toEqual([]);
    expect(await titles(w.tarek.id, { projectId: w.c.projectId })).toEqual(["ZZCLOSED second", "ZZCLOSED task"]);
  });

  it("searches and cuts what is open, not what is there", async () => {
    expect(await titles(lena, { search: "zzclosed" })).toEqual([]);
    expect(await titles(lena, { search: "task", limit: 2 })).toEqual(["ZZOPEN task", "ZZTASK"]);
  });

  it("has an assigned subtask of a closed task, without that task, and none of the other subtasks", async () => {
    await prisma.task.update({ where: { id: w.b.childId }, data: { assigneeId: lena, title: "ZZTASK below" } });
    expect(await titles(lena, {})).toEqual(["ZZOPEN second", "ZZOPEN task", "ZZTASK", "ZZTASK below"]);
    expect(await titles(lena, { search: "zztask", projectId: w.b.projectId })).toEqual(["ZZTASK", "ZZTASK below"]);
    const { data } = await listWorkspaceTasks(prisma, w.workspaceId, lena, { search: "below" });
    expect(data).toMatchObject([{ id: w.b.childId, parentTaskId: null }]);
    // Below an assigned task it stands under that task, and for somebody who sees the project under its parent.
    await prisma.task.update({ where: { id: w.b.taskId }, data: { assigneeId: lena, title: "ZZTASK above" } });
    expect(await titles(lena, { search: "zztask" })).toEqual(["ZZTASK", "ZZTASK above"]);
    expect(await titles(w.tarek.id, { projectId: w.b.projectId })).toEqual(["ZZCLOSED second", "ZZTASK", "ZZTASK above"]);
  });
});

describe("one task", () => {
  it("an assigned one brings what the screen needs of its project, and nothing else", async () => {
    const task = await getTask(prisma, w.assignedId, lena);
    expect(task).toMatchObject({
      access: "assignment",
      project: { id: w.b.projectId, name: "ZZBUDGET", fields: [{ id: w.b.fieldId, name: "ZZBUDGET field", type: "TEXT" }] },
      links: [{ id: w.crossLinkId, linkType: "RELATED", closed: true }],
    });
    expect(task?.project.statuses[0]).toEqual({ value: "todo", label: "To do", standard: true });
    expect(JSON.stringify(task)).not.toContain("ZZCLOSED");
    expect(JSON.stringify(task)).not.toContain(w.b.taskId);
    expect(await getTask(prisma, w.b.taskId, lena)).toBeNull();
  });

  it("an assigned subtask does not name the closed task above it", async () => {
    await prisma.task.update({ where: { id: w.b.childId }, data: { assigneeId: lena, sectionId: w.b.sectionId } });
    // The section stays: a new subtask goes into the section of its parent.
    expect(await getTask(prisma, w.b.childId, lena)).toMatchObject({ access: "assignment", parentTaskId: null, sectionId: w.b.sectionId });
    expect(await getTask(prisma, w.assignedChildId, lena)).toMatchObject({ access: "assignment", parentTaskId: w.assignedId });
    expect(await getTask(prisma, w.b.childId, w.tarek.id)).toMatchObject({ access: "project", parentTaskId: w.b.taskId });
    expect(await updateTask(prisma, w.b.childId, lena, { title: "Mine" })).toMatchObject({ data: { title: "Mine", parentTaskId: null } });
    expect(await updateTask(prisma, w.b.childId, w.tarek.id, { title: "Seen" })).toMatchObject({ data: { parentTaskId: w.b.taskId } });
  });

  it("a link to a closed task says so without its title, for whom it is closed", async () => {
    expect(await getTask(prisma, w.a.taskId, lena)).toMatchObject({
      access: "project",
      links: expect.arrayContaining([
        expect.objectContaining({ id: w.a.linkId, target: { id: w.a.secondId, title: "ZZOPEN second" } }),
        { id: w.linkFromOpenId, linkType: "RELATED", createdAt: expect.any(Date), closed: true },
      ]),
    });
    const seen = await getTask(prisma, w.a.taskId, w.tarek.id);
    expect(seen?.links.map((link) => ("target" in link ? link.target.title : "closed")).sort()).toEqual(["ZZCLOSED task", "ZZOPEN second"]);
  });

  it("the activity does not say from which project a task came", async () => {
    await moveTask(prisma, w.c.secondId, w.olaf.id, { projectId: w.a.projectId, sortOrder: 1 });
    const rows = await getTaskActivity(prisma, w.c.secondId, lena);
    expect(rows?.map((row) => row.type)).toContain("moved_project");
    expect(JSON.stringify([rows, await getTask(prisma, w.c.secondId, lena)])).not.toContain(w.c.projectId);
  });

  it("a closed one is deleted like a missing one", async () => {
    expect(await deleteTask(prisma, w.c.taskId, lena)).toEqual(missing("Task"));
    expect(await deleteTask(prisma, "invented", lena)).toEqual(missing("Task"));
    expect(await deleteTask(prisma, w.a.taskId, w.gina.id)).toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("who can be given a task", () => {
  it("nobody whose role shows no projects, and no stranger", async () => {
    const stranger = await prisma.user.create({ data: { clerkId: "c_stranger", email: "stranger@example.test", name: "Stranger" } });
    for (const assigneeId of [w.nils.id, stranger.id, "invented"]) {
      expect(await updateTask(prisma, w.a.taskId, lena, { assigneeId })).toMatchObject(notAssignable);
      expect(await createTask(prisma, lena, { projectId: w.a.projectId, title: "New", status: "todo", assigneeId })).toMatchObject(notAssignable);
    }
    const bulk = await bulkAction(prisma, lena, "assign", [w.a.taskId], { assigneeId: w.nils.id });
    expect(bulk).toMatchObject({ data: { processed: 0, failed: [{ taskId: w.a.taskId, code: "ASSIGNEE_CANNOT_SEE" }] } });
    expect(await prisma.task.count({ where: { assigneeId: w.nils.id } })).toBe(0);
  });

  it("a person the project is closed to: the task opens for them", async () => {
    expect(await updateTask(prisma, w.c.taskId, w.tarek.id, { assigneeId: lena })).toHaveProperty("data");
    expect(await getTask(prisma, w.c.taskId, lena)).toMatchObject({ access: "assignment" });
  });

  it("an assignment that stands does not block other changes", async () => {
    await prisma.task.update({ where: { id: w.a.taskId }, data: { assigneeId: w.nils.id } });
    expect(await updateTask(prisma, w.a.taskId, lena, { title: "ZZOPEN renamed", assigneeId: w.nils.id })).toMatchObject({ data: { title: "ZZOPEN renamed" } });
  });
});

describe("the place of a task", () => {
  const inB = { title: "ZZTASK new", status: "todo" };

  it("a subtask goes below an assigned task, and nothing else into its project", async () => {
    const place = { projectId: w.b.projectId, parentTaskId: w.assignedId };
    const made = await createTask(prisma, lena, { ...inB, ...place, sectionId: w.b.sectionId });
    expect(made).toMatchObject({ data: { projectId: w.b.projectId, parentTaskId: w.assignedId } });
    const other = await prisma.section.create({ data: { projectId: w.b.projectId, name: "ZZCLOSED other" } });
    expect(await createTask(prisma, lena, { ...inB, ...place, sectionId: other.id })).toEqual(missing("Section"));
    expect(await createTask(prisma, lena, { ...inB, projectId: w.b.projectId })).toEqual(missing("Project"));
    expect(await createTask(prisma, lena, { ...inB, projectId: w.b.projectId, parentTaskId: w.b.taskId })).toEqual(missing("Parent task"));
    expect(await createTask(prisma, lena, { ...inB, projectId: w.a.projectId, parentTaskId: w.assignedId })).toEqual(missing("Parent task"));
  });

  it("section and parent belong to the project of the task", async () => {
    const olaf = w.olaf.id;
    expect(await createTask(prisma, olaf, { ...inB, projectId: w.a.projectId, sectionId: w.c.sectionId })).toEqual(missing("Section"));
    expect(await updateTask(prisma, w.a.taskId, olaf, { sectionId: w.c.sectionId })).toEqual(missing("Section"));
    expect(await updateTask(prisma, w.a.taskId, olaf, { subSectionId: w.c.sectionId })).toEqual(missing("Section"));
    expect(await moveTask(prisma, w.a.taskId, olaf, { sortOrder: 1, sectionId: w.c.sectionId })).toEqual(missing("Section"));
    expect(await moveTask(prisma, w.a.taskId, olaf, { sortOrder: 1, parentTaskId: w.c.taskId })).toEqual(missing("Parent task"));
    const items = [{ id: w.a.taskId, parentTaskId: null, sectionId: w.c.sectionId }];
    expect(await reorderProjectTasks(prisma, w.a.projectId, olaf, items)).toMatchObject({ error: "VALIDATION" });
    expect(await updateTask(prisma, w.a.taskId, olaf, { sectionId: null })).toMatchObject({ data: { sectionId: null } });
    expect(await updateTask(prisma, w.a.taskId, olaf, { sectionId: w.a.sectionId })).toMatchObject({ data: { sectionId: w.a.sectionId } });
  });

  it("a task whose section lies in the bin can still be moved within it", async () => {
    await prisma.section.update({ where: { id: w.a.sectionId }, data: { deletedAt: new Date() } });
    const place = { sortOrder: 7, sectionId: w.a.sectionId };
    expect(await moveTask(prisma, w.a.taskId, lena, place)).toMatchObject({ data: { sectionId: w.a.sectionId, sortOrder: 7 } });
    // Nothing goes into it any more.
    await prisma.task.update({ where: { id: w.a.secondId }, data: { sectionId: null } });
    expect(await moveTask(prisma, w.a.secondId, lena, place)).toEqual(missing("Section"));
  });

  it("an assigned task is changed, not moved or duplicated", async () => {
    expect(await updateTask(prisma, w.assignedId, lena, { status: "done", sectionId: w.b.sectionId })).toMatchObject({ data: { status: "done" } });
    expect(await updateTask(prisma, w.assignedId, lena, { sectionId: null })).toMatchObject({ error: "FORBIDDEN" });
    expect(await moveTask(prisma, w.assignedId, lena, { sortOrder: 5 })).toMatchObject({ error: "FORBIDDEN" });
    expect(await duplicateTask(prisma, w.assignedId, lena)).toMatchObject({ error: "FORBIDDEN" });
    const bulk = await bulkAction(prisma, lena, "move", [w.assignedId], { projectId: w.a.projectId });
    expect(bulk).toMatchObject({ data: { processed: 0, failed: [{ code: "FORBIDDEN" }] } });
  });

  it("a task moves into an open project of the same workspace, without its old section and parent", async () => {
    const other = await closedProjectWorld();
    await prisma.workspaceMember.create({ data: { workspaceId: other.workspaceId, userId: w.olaf.id, role: "OWNER" } });
    expect(await moveTask(prisma, w.a.taskId, lena, { sortOrder: 1, projectId: w.c.projectId })).toEqual(missing("Project"));
    expect(await moveTask(prisma, w.a.taskId, w.olaf.id, { sortOrder: 1, projectId: other.a.projectId })).toEqual(missing("Project"));
    expect(await moveTask(prisma, w.a.childId, w.olaf.id, { sortOrder: 1, projectId: w.c.projectId })).toMatchObject({
      data: { projectId: w.c.projectId, sectionId: null, parentTaskId: null },
    });
    expect(await moveTask(prisma, w.a.secondId, w.olaf.id, { sortOrder: 1, projectId: w.c.projectId, sectionId: w.c.sectionId })).toMatchObject({
      data: { projectId: w.c.projectId, sectionId: w.c.sectionId },
    });
  });
});

describe("links between tasks", () => {
  it("both ends are open to whoever links them, and in one workspace", async () => {
    const link = (from: string, to: string, userId = lena) => createLink(prisma, userId, from, { targetTaskId: to, linkType: "DEPENDS_ON" });
    expect(await link(w.a.taskId, w.c.secondId)).toEqual(missing("Target task"));
    expect(await link(w.c.secondId, w.a.taskId)).toEqual(missing("Source task"));
    expect(await link(w.a.taskId, w.assignedId)).toHaveProperty("data");
    const other = await closedProjectWorld();
    await prisma.workspaceMember.create({ data: { workspaceId: other.workspaceId, userId: w.olaf.id, role: "OWNER" } });
    expect(await link(w.a.taskId, other.a.taskId, w.olaf.id)).toEqual(missing("Target task"));
  });

  it("the list hides the closed end in both directions", async () => {
    await prisma.taskLink.create({ data: { sourceTaskId: w.c.secondId, targetTaskId: w.a.taskId } });
    const links = await getLinksForTask(prisma, w.a.taskId, lena);
    expect(links?.outgoing).toHaveLength(2);
    expect(links?.incoming).toEqual([{ id: expect.any(String), linkType: "RELATED", createdAt: expect.any(Date), closed: true }]);
    expect(JSON.stringify(links)).not.toMatch(new RegExp(`ZZCLOSED|${w.c.taskId}|${w.c.secondId}`));
    expect(await getLinksForTask(prisma, w.c.taskId, lena)).toBeNull();
  });

  it("a link to a closed task goes from the open side, by somebody who may change that task", async () => {
    const fromClosed = await prisma.taskLink.create({ data: { sourceTaskId: w.c.secondId, targetTaskId: w.a.taskId } });
    expect(await deleteLink(prisma, lena, w.linkFromOpenId, w.c.taskId)).toEqual(missing("Link"));
    expect(await deleteLink(prisma, lena, w.c.linkId, w.c.taskId)).toEqual(missing("Link"));
    expect(await deleteLink(prisma, w.gina.id, w.linkFromOpenId, w.a.taskId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await deleteLink(prisma, lena, w.linkFromOpenId, w.a.taskId)).toHaveProperty("data");
    expect(await deleteLink(prisma, lena, fromClosed.id, w.a.taskId)).toHaveProperty("data");
  });
});
