/**
 * The task action modules (spec 080, T039): each config value reaches the task service unchanged,
 * a refusal is a failed step with its plain reason and writes nothing, a dry run writes nothing,
 * and a repeated create in the same run makes one task. Runs against the test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { taskSetStatus } from "../task-set-status.js";
import { taskSetPriority } from "../task-set-priority.js";
import { taskSetAssignee } from "../task-set-assignee.js";
import { taskSetDueDate } from "../task-set-due-date.js";
import { taskMoveSection } from "../task-move-section.js";
import { taskMoveProject } from "../task-move-project.js";
import { taskCreate } from "../task-create.js";
import { taskCreateSubtask } from "../task-create-subtask.js";
import { CHECKLIST_REASON, NOT_FOUND_REASON, serviceFailure, CANNOT_CHANGE_THIS_TASK } from "../task-common.js";
import type { ActionModule } from "../registry.js";
import { addMember, contextFor, itemTask, seedWork, sfx, type Seeded } from "./action-fixtures.js";

let world: TwoWorkspaceWorld;
let seed: Seeded;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
});

const owner = () => ({ prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId });

async function run(module: ActionModule, config: unknown, options: Parameters<typeof contextFor>[2] = {}) {
  return module.run(await contextFor(seed, config, options));
}

async function plan(module: ActionModule, config: unknown) {
  return module.plan(await contextFor(seed, config));
}

describe("task.set_status", () => {
  it("the status reaches updateTask unchanged, and the activity log names the workflow", async () => {
    const result = await run(taskSetStatus, { status: "in_progress" });

    expect(result).toMatchObject({ status: "succeeded", details: { status: "in_progress" } });
    expect((await itemTask(seed.taskId)).status).toBe("in_progress");
    const log = await prisma.activityLog.findFirst({ where: { taskId: seed.taskId, type: "status_changed" } });
    expect(log?.workflowId).toBe(seed.workflowId);
  });

  it("a status the project does not have fails with a plain reason and writes nothing", async () => {
    const result = await run(taskSetStatus, { status: "blocked" });

    expect(result).toEqual({ status: "failed", plainReason: "blocked is not a status of this project" });
    expect((await itemTask(seed.taskId)).status).toBe("todo");
  });

  it("finishing a task with a mandatory checklist item open fails with the checklist reason", async () => {
    await prisma.checklistItem.create({
      data: { taskId: seed.taskId, title: "Sign-off", mandatory: true, isCompleted: false, sortOrder: 1 },
    });

    const result = await run(taskSetStatus, { status: "done" });

    expect(result).toMatchObject({ status: "failed", plainReason: CHECKLIST_REASON });
    expect((await itemTask(seed.taskId)).status).toBe("todo");
  });

  it("a dry run reports the change and writes nothing", async () => {
    const result = await plan(taskSetStatus, { status: "done" });

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, status: "done" } });
    expect((await itemTask(seed.taskId)).status).toBe("todo");
  });

  it("a user with no role in the workspace is refused at authority, with the capability named", async () => {
    const decision = await taskSetStatus.authority(
      { prisma, ownerId: world.a.guest.id, workspaceId: seed.workspaceId },
      { status: "done" },
    );

    expect(decision).toMatchObject({ allowed: false, requirement: "edit_tasks" });
  });

  it("a trigger with no item task fails with a plain reason", async () => {
    const result = await run(taskSetStatus, { status: "done" }, { task: null });

    expect(result).toMatchObject({ status: "failed" });
    expect(result.status === "failed" && result.plainReason).toMatch(/trigger has none/);
  });
});

describe("task.set_priority", () => {
  it("the priority reaches updateTask unchanged", async () => {
    const result = await run(taskSetPriority, { priority: "HIGH" });

    expect(result).toMatchObject({ status: "succeeded", details: { priority: "HIGH" } });
    expect((await itemTask(seed.taskId)).priority).toBe("HIGH");
  });
});

describe("task.set_assignee", () => {
  it("assigns the named member", async () => {
    const result = await run(taskSetAssignee, { to: { kind: "user", userId: seed.ownerId } });

    expect(result).toMatchObject({ status: "succeeded" });
    expect((await itemTask(seed.taskId)).assigneeId).toBe(seed.ownerId);
  });

  it("a person who is not a member of the workspace is refused, named, and nothing is written", async () => {
    const result = await run(taskSetAssignee, { to: { kind: "user", userId: world.a.member.id } });

    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.plainReason).toMatch(/ is not a member of this workspace$/);
    expect((await itemTask(seed.taskId)).assigneeId).toBeNull();
  });

  it("unassigned clears the assignee", async () => {
    await run(taskSetAssignee, { to: { kind: "user", userId: seed.ownerId } });
    await run(taskSetAssignee, { to: { kind: "unassigned" } });

    expect((await itemTask(seed.taskId)).assigneeId).toBeNull();
  });
});

describe("task.set_due_date", () => {
  it("today + N is a calendar day, stored at 00:00 UTC", async () => {
    const result = await run(taskSetDueDate, { date: "today + 3d" });

    expect(result.status).toBe("succeeded");
    const now = new Date();
    const expected = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 3);
    expect((await itemTask(seed.taskId)).dueDate?.getTime()).toBe(expected);
  });

  it("today is the calendar day of the workspace's time zone, not of UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 23:30 UTC on the 10th is already 12:30 on the 11th in Auckland (NZDT, +13 in March 2026).
      vi.setSystemTime(new Date("2026-03-10T23:30:00Z"));
      const result = await run(taskSetDueDate, { date: "today + 1d" }, { timeZone: "Pacific/Auckland" });

      expect(result.status).toBe("succeeded");
      expect((await itemTask(seed.taskId)).dueDate?.toISOString()).toBe("2026-03-12T00:00:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("today + 1m clamps to the last day of a shorter month", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-01-31T12:00:00Z"));
      await run(taskSetDueDate, { date: "today + 1m" });

      expect((await itemTask(seed.taskId)).dueDate?.toISOString()).toBe("2026-02-28T00:00:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an absolute date is set as given", async () => {
    await run(taskSetDueDate, { date: "2030-05-01" });

    expect((await itemTask(seed.taskId)).dueDate?.toISOString().slice(0, 10)).toBe("2030-05-01");
  });

  it("a value that is neither an expression nor a date fails with a plain reason", async () => {
    const result = await run(taskSetDueDate, { date: "soon" });

    expect(result).toEqual({ status: "failed", plainReason: "soon is not a date" });
    expect((await itemTask(seed.taskId)).dueDate).toBeNull();
  });
});

describe("task.move_section and task.move_project", () => {
  it("moves the task into a section of its own project", async () => {
    const section = await prisma.section.create({ data: { projectId: seed.projectId, name: "Doing", sortOrder: 1 } });

    const result = await run(taskMoveSection, { projectId: seed.projectId, sectionId: section.id });

    expect(result.status).toBe("succeeded");
    expect((await itemTask(seed.taskId)).sectionId).toBe(section.id);
  });

  it("a section of another project is refused, and the task does not move", async () => {
    const other = await prisma.project.create({ data: { workspaceId: seed.workspaceId, name: "Other", slug: `o-${sfx()}` } });
    const section = await prisma.section.create({ data: { projectId: other.id, name: "Elsewhere", sortOrder: 1 } });

    const result = await run(taskMoveSection, { projectId: other.id, sectionId: section.id });

    expect(result).toEqual({ status: "failed", plainReason: "That section is in another project; use Move to project" });
    expect((await itemTask(seed.taskId)).projectId).toBe(seed.projectId);
  });

  it("moves the task to another project of the workspace", async () => {
    const other = await prisma.project.create({ data: { workspaceId: seed.workspaceId, name: "Target", slug: `t-${sfx()}` } });

    const result = await run(taskMoveProject, { projectId: other.id });

    expect(result.status).toBe("succeeded");
    expect((await itemTask(seed.taskId)).projectId).toBe(other.id);
  });

  it("the owner cannot move to a project they cannot see: refused at authority", async () => {
    const decision = await taskMoveProject.authority(
      { prisma, ownerId: world.a.guest.id, workspaceId: seed.workspaceId },
      { projectId: seed.projectId },
    );

    expect(decision).toMatchObject({ allowed: false });
  });
});

describe("task.create and task.create_subtask", () => {
  it("creates the task with the owner as creator, and makes one task when the step is repeated in the run", async () => {
    const config = { projectId: seed.projectId, title: "Made by workflow" };
    const first = await run(taskCreate, config, { stepId: "make" });
    const second = await run(taskCreate, config, { stepId: "make" });

    expect(first.status).toBe("succeeded");
    expect(second.status).toBe("succeeded");
    const created = await prisma.task.findMany({ where: { title: "Made by workflow" } });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ projectId: seed.projectId, creatorId: seed.ownerId, status: "todo" });
    expect(first.status === "succeeded" && first.outputs).toEqual({ taskId: created[0]?.id });
    expect(second.status === "succeeded" && second.outputs).toEqual({ taskId: created[0]?.id });
  });

  it("a create's description is stored as a rich-text doc, one paragraph of the rendered text", async () => {
    await run(taskCreate, { projectId: seed.projectId, title: "Described", description: "Ship the thing" }, { stepId: "desc" });

    const created = await prisma.task.findFirstOrThrow({ where: { title: "Described" } });
    expect(created.description).toEqual({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Ship the thing" }] }],
    });
  });

  it("a create whose description renders blank stores no description", async () => {
    await run(taskCreate, { projectId: seed.projectId, title: "Undescribed", description: "   " }, { stepId: "blank" });

    const created = await prisma.task.findFirstOrThrow({ where: { title: "Undescribed" } });
    expect(created.description).toBeNull();
  });

  it("a create into a project of another workspace is refused at run time, and writes nothing", async () => {
    const foreign = await prisma.project.create({
      data: { workspaceId: world.a.workspace.id, name: "Foreign", slug: `f-${sfx()}` },
    });

    const result = await run(taskCreate, { projectId: foreign.id, title: "Not here" });

    expect(result).toEqual({ status: "failed", plainReason: "The workflow's owner cannot create tasks in this project" });
    expect(await prisma.task.count({ where: { title: "Not here" } })).toBe(0);
  });

  it("a subtask is made in the item task's project even when someone else created the item task", async () => {
    await prisma.task.update({ where: { id: seed.taskId }, data: { creatorId: (await addMember(seed.workspaceId)) } });

    const result = await run(taskCreateSubtask, { title: "Under another's task" }, { stepId: "sub-scope" });

    expect(result.status).toBe("succeeded");
    expect(await prisma.task.findMany({ where: { title: "Under another's task", projectId: seed.projectId } })).toHaveLength(1);
  });

  it("a dry run of a create writes nothing", async () => {
    const result = await plan(taskCreate, { projectId: seed.projectId, title: "Never made" });

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true } });
    expect(await prisma.task.count({ where: { title: "Never made" } })).toBe(0);
  });

  it("creates a subtask under the item task, in the same project", async () => {
    const config = { title: "Child step" };
    await run(taskCreateSubtask, config, { stepId: "sub" });
    await run(taskCreateSubtask, config, { stepId: "sub" });

    const subtasks = await prisma.task.findMany({ where: { title: "Child step" } });
    expect(subtasks).toHaveLength(1);
    expect(subtasks[0]).toMatchObject({ parentTaskId: seed.taskId, projectId: seed.projectId });
  });

  it("a create into a section that is not in the project fails with a plain reason", async () => {
    const other = await prisma.project.create({ data: { workspaceId: seed.workspaceId, name: "Else", slug: `e-${sfx()}` } });
    const section = await prisma.section.create({ data: { projectId: other.id, name: "X", sortOrder: 1 } });

    const result = await run(taskCreate, { projectId: seed.projectId, sectionId: section.id, title: "Bad section" });

    expect(result).toEqual({ status: "failed", plainReason: "That section is not in that project" });
    expect(await prisma.task.count({ where: { title: "Bad section" } })).toBe(0);
  });
});

describe("the service's refusal codes become plain reasons", () => {
  it("maps the codes task.service.ts returns", () => {
    expect(serviceFailure("CHECKLIST_BLOCKED")).toEqual({ status: "failed", plainReason: CHECKLIST_REASON });
    expect(serviceFailure("FORBIDDEN")).toEqual({ status: "failed", plainReason: CANNOT_CHANGE_THIS_TASK });
    expect(serviceFailure("NOT_FOUND")).toEqual({ status: "failed", plainReason: NOT_FOUND_REASON });
  });
});
