import { beforeEach, describe, expect, it } from "vitest";
import { CreateTaskSchema } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld, type Rights } from "../project-access/__tests__/world.js";
import { buildCombinedTree } from "../all-work/tree-builder.service.js";
import { getDashboardSummary } from "../dashboard.service.js";
import { listMyDeletedItems } from "../deleted-items.service.js";
import { getEmbedData } from "../page/page-embed.service.js";
import { getProject } from "../project.service.js";
import { getMyCapabilities } from "../role.service.js";
import { updateSection } from "../section.service.js";
import { restoreEntity } from "../soft-delete.service.js";
import { bulkAction, createTask, deleteTask, duplicateTask, getTask, moveTask, reorderProjectTasks, updateTask } from "../task.service.js";
import { deleteAttachment } from "../file-upload.service.js";
import { deleteTag } from "../tag.service.js";
import { getTeamDashboard } from "../team-dashboard.service.js";
import { unwatchTask, watchTask } from "../task-watcher.service.js";

// The rights for tasks in the services (spec 088, contracts/task-rights.md). Whose task it is, is tested with the rule in
// project-access/__tests__/work-rights.test.ts; here: which right each change asks, and many tasks at once.

let w: AccessWorld;
let project: string;
beforeEach(async () => {
  w = await accessWorld();
  project = await w.project();
});
const person = (rights: Rights) => w.person("Lena", { view: "workspace", rights });
const row = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });
const refused = (message: string) => ({ error: "FORBIDDEN", message });

describe("one task", () => {
  it("own tasks are changed, tasks of others are not, with a reason", async () => {
    const lena = await person({ edit_tasks: "own" });
    const [mine, other] = [await w.task(project, { creatorId: lena }), await w.task(project)];
    expect(await updateTask(prisma, mine, lena, { title: "New" })).toHaveProperty("data");
    expect(await updateTask(prisma, other, lena, { title: "New" })).toMatchObject(refused("Your role allows editing only your own tasks."));
    expect((await row(other)).title).toBe("Task");
  });

  it("making, deleting and duplicating ask their own right", async () => {
    const editor = await person({ edit_tasks: "workspace" });
    const id = await w.task(project, { creatorId: editor });
    expect(await createTask(prisma, editor, CreateTaskSchema.parse({ projectId: project, title: "New" }))).toMatchObject(refused("Your role does not include adding tasks."));
    expect(await duplicateTask(prisma, id, editor)).toMatchObject({ error: "FORBIDDEN" });
    expect(await deleteTask(prisma, id, editor)).toMatchObject(refused("Your role does not include deleting tasks."));
    const maker = await person({ create_tasks: true, delete_tasks: "own" });
    const made = await createTask(prisma, maker, CreateTaskSchema.parse({ projectId: project, title: "New" }));
    if (!("data" in made) || !made.data) throw new Error("not made");
    expect(await deleteTask(prisma, id, maker)).toMatchObject(refused("Your role allows deleting only your own tasks."));
    expect(await deleteTask(prisma, made.data.id, maker)).toHaveProperty("data");
  });

  it("to another project a task moves only when tasks may be added there", async () => {
    const target = await w.project();
    const editor = await person({ edit_tasks: "workspace" });
    const id = await w.task(project);
    expect(await moveTask(prisma, id, editor, { projectId: target, sortOrder: 1 })).toMatchObject(refused("Your role does not include adding tasks."));
    expect((await row(id)).projectId).toBe(project);
    const both = await person({ edit_tasks: "workspace", create_tasks: true });
    expect(await moveTask(prisma, id, both, { projectId: target, sortOrder: 1 })).toHaveProperty("data");
  });

  it("an admin's approval of a workflow step stands for the right and opens no project", async () => {
    const reader = await person({});
    const id = await w.task(project);
    const authority = { kind: "approved-workflow" as const, approvalId: "a" };
    expect(await updateTask(prisma, id, reader, { title: "New" })).toMatchObject({ error: "FORBIDDEN" });
    expect(await updateTask(prisma, id, reader, { title: "New" }, { authority })).toHaveProperty("data");
    const stranger = await w.person("Nils", { view: "none" });
    expect(await updateTask(prisma, id, stranger, { title: "Newer" }, { authority })).toMatchObject({ error: "NOT_FOUND" });
  });

  it("everybody follows for themselves; adding somebody else is a change of the task", async () => {
    const [reader, other] = [await person({}), await person({})];
    const id = await w.task(project);
    expect(await watchTask(prisma, id, reader)).toHaveProperty("data");
    expect(await watchTask(prisma, id, reader, other)).toMatchObject({ error: "FORBIDDEN" });
    expect(await unwatchTask(prisma, id, other, reader)).toMatchObject({ error: "FORBIDDEN" });
    expect(await watchTask(prisma, id, await person({ edit_tasks: "workspace" }), other)).toHaveProperty("data");
  });
});

describe("many tasks at once", () => {
  it("does the allowed ones and names the others with their reason", async () => {
    const lena = await person({ edit_tasks: "own" });
    const [mine, other] = [await w.task(project, { assigneeId: lena }), await w.task(project)];
    const done = await bulkAction(prisma, lena, "set_status", [mine, other], { status: "done" });
    expect(done).toMatchObject({ data: { processed: 1, failed: [{ taskId: other, code: "FORBIDDEN", message: "Your role allows editing only your own tasks." }] } });
    expect([(await row(mine)).status, (await row(other)).status]).toEqual(["done", "todo"]);
    expect(await bulkAction(prisma, lena, "set_status", [other], { status: "done" })).toMatchObject({ error: "FORBIDDEN" });
  });

  it("the order is no change of a task; another parent or section is", async () => {
    const lena = await person({ edit_tasks: "own" });
    const [mine, other, third] = [await w.task(project, { creatorId: lena }), await w.task(project), await w.task(project)];
    const items = [
      { id: third, parentTaskId: null, sortOrder: 0 },
      { id: mine, parentTaskId: third, sortOrder: 1 },
      { id: other, parentTaskId: third, sortOrder: 2 },
    ];
    expect(await reorderProjectTasks(prisma, project, lena, items)).toEqual({ data: { reordered: true, leftOut: 1 } });
    expect([(await row(mine)).parentTaskId, (await row(other)).parentTaskId]).toEqual([third, null]);
    expect(await reorderProjectTasks(prisma, project, await person({}), items)).toMatchObject(refused("Your role does not include editing tasks."));
    expect(await reorderProjectTasks(prisma, project, w.owner, items)).toEqual({ data: { reordered: true, leftOut: 0 } });
    expect((await row(other)).parentTaskId).toBe(third);
  });
});

describe("what the screens need to give the same answer", () => {
  it("a task says whose the tasks above it are, however many", async () => {
    const lena = await person({ edit_tasks: "own" });
    const above = await w.task(project, { assigneeId: lena });
    const below = await w.task(project, { parentTaskId: above });
    const lowest = await w.task(project, { parentTaskId: below });
    expect(await getTask(prisma, lowest, lena)).toMatchObject({ aboveAssigneeIds: [lena] });
    expect(await getTask(prisma, above, lena)).toMatchObject({ aboveAssigneeIds: [] });
  });

  it("teammates and owned projects come with the rights, and only where a right is limited to them", async () => {
    const lena = await person({ edit_tasks: "team", edit_projects: "own" });
    const [mate, gone] = [await w.person("Mona"), await w.person("Gone", { isActive: false })];
    await w.team([lena, mate, gone]);
    const [mine, mates] = [await w.project([], { ownerId: lena }), await w.project([], { ownerId: mate })];
    const ask = async (userId: string) => (await getMyCapabilities(prisma, userId, w.workspaceId)).data;
    expect(await ask(lena)).toMatchObject({ teammateIds: [mate], myProjectIds: [mine], teamProjectIds: [mates] });
    expect(await ask(w.owner)).toMatchObject({ teammateIds: [], myProjectIds: [], teamProjectIds: [] });
  });
  it("a project says who manages its members by their role in it", async () => {
    const [plain, admin, guest] = [await person({}), await person({}), await w.person("Gast", { type: "GUEST", view: "workspace" })];
    await prisma.projectMember.createMany({ data: [{ projectId: project, userId: admin, role: "ADMIN" }, { projectId: project, userId: guest, role: "ADMIN" }] });
    const says = async (userId: string) => {
      const answer = await getProject(prisma, project, userId);
      expect(Object.keys(answer?._count ?? {}).sort()).toEqual(["sections", "tasks"]);
      return answer?.managesMembersAsAdmin;
    };
    expect([await says(plain), await says(admin), await says(guest), await says(w.owner)]).toEqual([false, true, false, true]);
  });

  it("the start page says where tasks may be added, also when only a team allows it", async () => {
    const [reader, maker, ofTeam] = [await person({}), await person({ create_tasks: true }), await person({})];
    await w.team([ofTeam], "none", { create_tasks: true });
    const says = async (userId: string) => {
      const answer = await getDashboardSummary(prisma, userId);
      return "data" in answer ? answer.data?.workspaces.map((one) => one.mayCreateTasks) : answer;
    };
    expect([await says(reader), await says(maker), await says(ofTeam), await says(w.owner)]).toEqual([[false], [true], [true], [true]]);
  });

  it("the bin says what the person can bring back, and restoring agrees", async () => {
    const lena = await person({ delete_tasks: "own", delete_projects: "own" });
    const [mine, theirs] = [await w.project([], { ownerId: lena }), await w.project([lena])];
    const tasks = [await w.task(project, { creatorId: lena }), await w.task(project)];
    const gone = { deletedAt: new Date(), deletedById: lena };
    await prisma.task.updateMany({ where: { id: { in: tasks } }, data: gone });
    await prisma.project.updateMany({ where: { id: { in: [mine, theirs] } }, data: gone });
    const { items } = (await listMyDeletedItems(prisma, lena)).data;
    const says = new Map(items.map((item) => [item.id, item.mayRestore]));
    expect([tasks[0]!, tasks[1]!, mine, theirs].map((id) => says.get(id))).toEqual([true, false, true, false]);
    for (const [id, may] of says) {
      const restored = await restoreEntity(prisma, tasks.includes(id) ? "Task" : "Project", id, lena);
      expect("data" in restored, id).toBe(may);
    }
  });

  it("the lists that offer a change carry whose a task is", async () => {
    const id = await w.task(project, { assigneeId: w.owner });
    expect(await buildCombinedTree(prisma, w.workspaceId, w.owner)).toMatchObject({
      data: { projects: [{ rootTasks: [{ id, creatorId: w.owner, assigneeId: w.owner, parentTaskId: null }] }] },
    });
    const page = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Plan", ownerId: w.owner } });
    const block = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "embed", props: { sourceType: "project", sourceId: project }, position: 0, createdById: w.owner },
    });
    expect((await getEmbedData(prisma, page.id, block.id, w.owner)).records).toMatchObject([
      { id, creatorId: w.owner, assigneeId: w.owner, parentTaskId: null },
    ]);
  });

  it("the steps of a routine on a page say who holds them", async () => {
    const routine = await prisma.routine.create({
      data: { workspaceId: w.workspaceId, name: "Garden", frequency: "DAILY", startDate: new Date(), creatorId: w.owner, tasks: { create: { title: "Water", assigneeId: w.owner } } },
    });
    const page = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Plan", ownerId: w.owner } });
    const block = await prisma.pageBlock.create({ data: { pageId: page.id, type: "embed", props: { sourceType: "routine", sourceId: routine.id }, position: 0, createdById: w.owner } });
    expect(await getEmbedData(prisma, page.id, block.id, w.owner)).toMatchObject({ routine: { creatorId: w.owner, tasks: [{ title: "Water", assigneeId: w.owner }] } });
  });

  it("a team says who pins its tasks: a lead, or an admin of the workspace", async () => {
    const [lead, mate] = [await person({}), await person({})];
    const teamId = await w.team([lead, mate]);
    await prisma.teamMember.update({ where: { teamId_userId: { teamId, userId: lead } }, data: { role: "LEAD" } });
    const says = async (userId: string) => {
      const answer = await getTeamDashboard(prisma, teamId, userId);
      return "data" in answer && answer.data?.mayPin;
    };
    expect([await says(lead), await says(mate), await says(w.owner)]).toEqual([true, false, true]);
    await prisma.team.update({ where: { id: teamId }, data: { leadId: mate } });
    expect(await says(mate)).toBe(true);
  });
});

describe("a file in a comment", () => {
  it("belongs to its author, not to whoever may change the task", async () => {
    const [lena, anna] = [await person({ edit_tasks: "workspace", delete_tasks: "own" }), await w.person("Anna", { view: "workspace" })];
    const task = await w.task(project);
    const comment = await prisma.comment.create({ data: { taskId: task, authorId: anna, body: {} } });
    const file = (commentId: string | null) =>
      prisma.attachment.create({ data: { workspaceId: w.workspaceId, taskId: task, commentId, uploadedBy: anna, name: "a.txt", url: "/a.txt", mimeType: "text/plain", sizeBytes: 1 } });
    const [said, ofTask] = [await file(comment.id), await file(null)];

    expect(await deleteAttachment(prisma, lena, said.id)).toMatchObject({ error: "FORBIDDEN" });
    expect(await prisma.attachment.count({ where: { id: said.id } })).toBe(1);
    expect(await deleteAttachment(prisma, lena, ofTask.id)).toHaveProperty("data");

    await prisma.attachment.update({ where: { id: said.id }, data: { deletedAt: new Date(), deletedById: anna } });
    expect(await restoreEntity(prisma, "Attachment", said.id, lena)).toMatchObject({ error: expect.anything() });
    expect(await restoreEntity(prisma, "Attachment", said.id, anna)).toHaveProperty("data");
  });
});

describe("what reaches many tasks at once", () => {
  it("a tag is deleted by somebody who may change everybody's tasks", async () => {
    const [own, all] = [await person({ edit_tasks: "own" }), await person({ edit_tasks: "workspace" })];
    const tag = await prisma.tag.create({ data: { workspaceId: w.workspaceId, name: "Late", color: "#ff0000" } });
    const task = await w.task(project);
    await prisma.taskTag.create({ data: { taskId: task, tagId: tag.id } });
    expect(await deleteTag(prisma, tag.id, own)).toMatchObject({ error: "FORBIDDEN" });
    expect(await prisma.taskTag.count({ where: { taskId: task } })).toBe(1);
    expect(await deleteTag(prisma, tag.id, all)).toEqual({ data: { deleted: true } });
  });

  it("a section is assigned to members of the workspace only", async () => {
    const lena = await person({ manage_sections: "workspace" });
    const section = await prisma.section.create({ data: { projectId: project, name: "Now" } });
    const outside = await w.user("Outside");
    expect(await updateSection(prisma, section.id, lena, { assigneeId: outside })).toEqual({ error: "NOT_FOUND", message: "Person not found" });
    expect(await updateSection(prisma, section.id, lena, { assigneeId: lena })).toMatchObject({ data: { assigneeId: lena } });
  });
});
