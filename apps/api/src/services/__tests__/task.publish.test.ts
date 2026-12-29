/**
 * Spec 080, T031: the task service publishes each change after it commits. The database is
 * real; the three sinks (socket, outbound, workflow) are mocked, so the assertions are about
 * what each write publishes and what it logs.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ActionSource } from "../../lib/workflow/actions/registry.js";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { getRealtimeSocketService } from "../../lib/realtime-slot.js";
import { emitEvent } from "../outbound-events/event-bus.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import * as taskService from "../task.service.js";

vi.mock("../../lib/realtime-slot.js", () => ({ getRealtimeSocketService: vi.fn() }));
vi.mock("../outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

const SOURCE: ActionSource = {
  kind: "workflow",
  workflowId: "wf-1",
  workflowName: "Auto",
  runId: "run-1",
  ruleId: "rule-1",
  origin: { workflowId: "wf-1", ruleId: "rule-1", runId: "run-1", chain: ["wf-1"], depth: 1 },
};

let world: TwoWorkspaceWorld;
let workspaceId: string;
let ownerId: string;
let projectId: string;
let emitToProject: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.a.workspace.id;
  ownerId = world.a.owner.id;
  const project = await prisma.project.create({
    data: { workspaceId, name: "Project", slug: `p-${Math.random().toString(36).slice(2, 8)}` },
  });
  projectId = project.id;

  emitToProject = vi.fn();
  vi.mocked(getRealtimeSocketService).mockReturnValue({ emitToProject } as never);
  vi.mocked(emitEvent).mockClear();
  vi.mocked(publishWorkflowEvents).mockClear();
});

async function makeTask(over: Partial<{ title: string; status: string; priority: "MEDIUM" | "HIGH"; dueDate: Date; sectionId: string }> = {}) {
  return prisma.task.create({
    data: { projectId, workspaceId, title: "Task", status: "todo", priority: "MEDIUM", creatorId: ownerId, ...over },
  });
}

/** A person's change returns before its outbound sink runs (the sinks are detached); let them run. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The workflow event types the publisher was given, across all of its calls. */
function publishedTypes(): string[] {
  return vi.mocked(publishWorkflowEvents).mock.calls.flatMap((call) => call[1].map((e) => e.type));
}

it("no address of a person goes to those who have the project open (spec 088)", async () => {
  const made = await taskService.createTask(prisma, ownerId, { workspaceId, projectId, title: "New", status: "todo", assigneeId: ownerId } as Parameters<typeof taskService.createTask>[2]);
  expect("error" in made).toBe(false);
  const sent = JSON.stringify(emitToProject.mock.calls);
  expect(sent).toContain(world.a.owner.id);
  expect(sent).not.toContain(world.a.owner.email);
});

describe("updateTask publishes each change once", () => {
  it("emits one task:updated, leaving out the sender, and the completed outbound once", async () => {
    const task = await makeTask();
    const result = await taskService.updateTask(prisma, task.id, ownerId, { status: "done" }, { senderSocketId: "sock-1" });
    expect("error" in result).toBe(false);

    expect(emitToProject).toHaveBeenCalledTimes(1);
    expect(emitToProject).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({ projectId }),
      "task:updated",
      { taskId: task.id, changes: { status: "done" } },
      "sock-1",
    );
    await flush();
    expect(vi.mocked(emitEvent).mock.calls.map((c) => c[2])).toEqual(["task.updated", "task.completed"]);
    expect(publishedTypes()).toEqual(expect.arrayContaining(["task.status_changed", "task.completed"]));
  });

  it("does not send task.completed when the task was already done", async () => {
    const task = await makeTask({ status: "done" });
    await taskService.updateTask(prisma, task.id, ownerId, { status: "done" });

    await flush();
    expect(vi.mocked(emitEvent).mock.calls.map((c) => c[2])).toEqual(["task.updated"]);
    expect(publishedTypes()).not.toContain("task.completed");
  });

  it("publishes nothing when the write fails", async () => {
    const task = await makeTask();
    const spy = vi.spyOn(prisma.task, "update").mockImplementationOnce(() => {
      throw new Error("write failed");
    });
    await expect(taskService.updateTask(prisma, task.id, ownerId, { title: "Renamed" })).rejects.toThrow("write failed");
    spy.mockRestore();

    expect(emitToProject).not.toHaveBeenCalled();
    expect(emitEvent).not.toHaveBeenCalled();
    expect(publishWorkflowEvents).not.toHaveBeenCalled();
  });

  it("sets ActivityLog.workflowId and passes the source to the publisher when a workflow made the change", async () => {
    const task = await makeTask();
    await taskService.updateTask(prisma, task.id, ownerId, { priority: "HIGH" }, { source: SOURCE });

    const row = await prisma.activityLog.findFirst({ where: { taskId: task.id, type: "priority_changed" } });
    expect(row?.workflowId).toBe("wf-1");
    expect(publishedTypes()).toContain("task.priority_changed");
  });

  it("does not log or publish an unchanged due date", async () => {
    const due = "2027-01-05T10:00:00.000Z";
    const task = await makeTask({ dueDate: new Date(due) });
    await taskService.updateTask(prisma, task.id, ownerId, { dueDate: due });

    const rows = await prisma.activityLog.findMany({ where: { taskId: task.id, type: "due_date_changed" } });
    expect(rows).toEqual([]);
    expect(publishedTypes()).not.toContain("task.due_date_changed");
  });

  it("logs and publishes a changed due date", async () => {
    const task = await makeTask({ dueDate: new Date("2027-01-05T10:00:00.000Z") });
    await taskService.updateTask(prisma, task.id, ownerId, { dueDate: "2027-02-01T10:00:00.000Z" });

    const rows = await prisma.activityLog.findMany({ where: { taskId: task.id, type: "due_date_changed" } });
    expect(rows).toHaveLength(1);
    expect(publishedTypes()).toContain("task.due_date_changed");
  });
});

describe("moveTask", () => {
  it("emits task:moved with the section the task came from, and publishes the move", async () => {
    const from = await prisma.section.create({ data: { projectId, name: "From", sortOrder: 1 } });
    const to = await prisma.section.create({ data: { projectId, name: "To", sortOrder: 2 } });
    const task = await makeTask({ sectionId: from.id });

    await taskService.moveTask(prisma, task.id, ownerId, { sectionId: to.id, sortOrder: 1000 });

    expect(emitToProject).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({ projectId }),
      "task:moved",
      { taskId: task.id, fromSection: from.id, toSection: to.id, sortOrder: 1000 },
      undefined,
    );
    expect(publishedTypes()).toEqual(expect.arrayContaining(["task.moved", "task.entered_section"]));
  });

  it("logs a section change in the same project as a 'moved' activity, from section to section (080 walk D1)", async () => {
    const from = await prisma.section.create({ data: { projectId, name: "From", sortOrder: 1 } });
    const to = await prisma.section.create({ data: { projectId, name: "To", sortOrder: 2 } });
    const task = await makeTask({ sectionId: from.id });

    await taskService.moveTask(prisma, task.id, ownerId, { sectionId: to.id, sortOrder: 1000 });
    // A reorder inside the same section is not a move and logs nothing.
    await taskService.moveTask(prisma, task.id, ownerId, { sectionId: to.id, sortOrder: 2000 });

    const moves = await prisma.activityLog.findMany({ where: { taskId: task.id, type: "moved" } });
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ actorId: ownerId, before: from.id, after: to.id });
  });
});

describe("moveTask beside another task", () => {
  const order = async () => {
    const listed = await taskService.listTasks(prisma, projectId, ownerId, {});
    return ("data" in listed ? listed.data ?? [] : []).map((task) => task.title).join("");
  };
  /** Tasks a, b, c … with these numbers, in two sections by turns. */
  const tasks = async (numbers: number[]) => {
    const sections = await Promise.all([1, 2].map((n) => prisma.section.create({ data: { projectId, name: `S${n}`, sortOrder: n } })));
    const ids: Record<string, string> = {};
    for (const [i, sortOrder] of numbers.entries()) {
      const title = String.fromCharCode(97 + i);
      const task = await makeTask({ title, sectionId: sections[i % 2]!.id });
      await prisma.task.update({ where: { id: task.id }, data: { sortOrder, createdAt: new Date(2026, 0, i + 1) } });
      ids[title] = task.id;
    }
    return ids;
  };

  it.each([
    ["between two others", [1000, 2000, 3000, 4000], "d", "a", "after", "adbc"],
    ["to the top", [1000, 2000, 3000, 4000], "c", "a", "before", "cabd"],
    ["to the end", [1000, 2000, 3000, 4000], "a", "d", "after", "bcda"],
    ["between two with the same number", [0, 0, 0, 0], "d", "b", "before", "adbc"],
    ["after one with the same number", [0, 0, 0, 0], "a", "c", "after", "bcad"],
    ["where the numbers have come too close", [1, 1.001, 1.002, 2], "d", "a", "after", "adbc"],
  ] as const)("%s", async (_case, numbers, moved, beside, side, expected) => {
    const ids = await tasks([...numbers]);
    await taskService.moveTask(prisma, ids[moved]!, ownerId, { sortOrder: 0, nextTo: { taskId: ids[beside]!, side } });
    expect(await order()).toBe(expected);
  });

  it("again and again at the same place", async () => {
    const ids = await tasks([0, 0, 0, 0]);
    for (const moved of ["c", "d", "c", "d", "c", "d"]) {
      await taskService.moveTask(prisma, ids[moved]!, ownerId, { sortOrder: 0, nextTo: { taskId: ids["a"]!, side: "after" } });
    }
    expect(await order()).toBe("adcb");
  });

  it("beside a task that is gone: where the number says", async () => {
    const ids = await tasks([1000, 2000, 3000]);
    await taskService.moveTask(prisma, ids["a"]!, ownerId, { sortOrder: 2500, nextTo: { taskId: "gone", side: "after" } });
    expect(await order()).toBe("bac");
  });
});

describe("deleteTask", () => {
  it("soft-deletes the task, emits task:deleted without the sender, and publishes task.deleted once", async () => {
    const task = await makeTask();
    const result = await taskService.deleteTask(prisma, task.id, ownerId, { senderSocketId: "sock-9" });
    expect("error" in result).toBe(false);

    const row = await prisma.task.findUnique({ where: { id: task.id } });
    expect(row?.deletedAt).not.toBeNull();
    expect(emitToProject).toHaveBeenCalledWith(
      workspaceId,
      expect.objectContaining({ projectId }),
      "task:deleted",
      { taskId: task.id, projectId },
      "sock-9",
    );
    expect(publishedTypes().filter((t) => t === "task.deleted")).toHaveLength(1);
  });
});

describe("reorderProjectTasks", () => {
  it("publishes moved only for a task whose section changed", async () => {
    const a = await prisma.section.create({ data: { projectId, name: "A", sortOrder: 1 } });
    const b = await prisma.section.create({ data: { projectId, name: "B", sortOrder: 2 } });
    const stays = await makeTask({ sectionId: a.id });
    const moves = await makeTask({ sectionId: a.id });

    const result = await taskService.reorderProjectTasks(prisma, projectId, ownerId, [
      { id: stays.id, parentTaskId: null, sectionId: a.id },
      { id: moves.id, parentTaskId: null, sectionId: b.id },
    ]);
    expect("error" in result).toBe(false);

    const moved = emitToProject.mock.calls.filter((c) => c[2] === "task:moved");
    expect(moved).toHaveLength(1);
    expect(moved[0]?.[3]).toMatchObject({ taskId: moves.id, fromSection: a.id, toSection: b.id });
  });

  it("publishes nothing for a trashed task, even when its section is changed in the request (item 7)", async () => {
    const a = await prisma.section.create({ data: { projectId, name: "A", sortOrder: 1 } });
    const b = await prisma.section.create({ data: { projectId, name: "B", sortOrder: 2 } });
    const live = await makeTask({ sectionId: a.id });
    const trashed = await makeTask({ sectionId: a.id });
    await taskService.deleteTask(prisma, trashed.id, ownerId);
    emitToProject.mockClear();

    await taskService.reorderProjectTasks(prisma, projectId, ownerId, [
      { id: live.id, parentTaskId: null, sectionId: b.id },
      { id: trashed.id, parentTaskId: null, sectionId: b.id },
    ]);

    const moved = emitToProject.mock.calls.filter((c) => c[2] === "task:moved");
    expect(moved.map((c) => (c[3] as { taskId: string }).taskId)).toEqual([live.id]);
  });
});

describe("already-deleted tasks (review 105e32c1, item 1)", () => {
  it("a repeat delete answers success and publishes nothing new", async () => {
    const task = await makeTask();
    await taskService.deleteTask(prisma, task.id, ownerId);
    await flush();
    emitToProject.mockClear();
    vi.mocked(emitEvent).mockClear();
    vi.mocked(publishWorkflowEvents).mockClear();

    const again = await taskService.deleteTask(prisma, task.id, ownerId);
    await flush();

    expect("error" in again).toBe(false);
    expect(emitToProject).not.toHaveBeenCalled();
    expect(emitEvent).not.toHaveBeenCalled();
    expect(publishWorkflowEvents).not.toHaveBeenCalled();
  });
});

describe("trashed tasks are refused by the single-task writers (item 8)", () => {
  it("updateTask answers NOT_FOUND and publishes nothing", async () => {
    const task = await makeTask();
    await taskService.deleteTask(prisma, task.id, ownerId);
    await flush();
    emitToProject.mockClear();
    vi.mocked(publishWorkflowEvents).mockClear();

    const result = await taskService.updateTask(prisma, task.id, ownerId, { title: "Revived" });
    await flush();

    expect(result).toMatchObject({ error: "NOT_FOUND" });
    expect(emitToProject).not.toHaveBeenCalled();
    expect(publishWorkflowEvents).not.toHaveBeenCalled();
  });

  it("moveTask answers NOT_FOUND for a trashed task", async () => {
    const to = await prisma.section.create({ data: { projectId, name: "To", sortOrder: 2 } });
    const task = await makeTask();
    await taskService.deleteTask(prisma, task.id, ownerId);
    emitToProject.mockClear();

    const result = await taskService.moveTask(prisma, task.id, ownerId, { sectionId: to.id, sortOrder: 1000 });

    expect(result).toMatchObject({ error: "NOT_FOUND" });
    expect(emitToProject).not.toHaveBeenCalled();
  });
});

describe("the request path is not blocked by the sinks (review item 3)", () => {
  it("a workflow sink that never resolves does not hold up a person's change", async () => {
    const task = await makeTask();
    vi.mocked(publishWorkflowEvents).mockImplementationOnce(() => new Promise(() => {}));

    const result = await taskService.updateTask(prisma, task.id, ownerId, { priority: "HIGH" }, { senderSocketId: "sock-7" });

    expect("error" in result).toBe(false);
    expect(emitToProject).toHaveBeenCalledWith(workspaceId, expect.objectContaining({ projectId }), "task:updated", expect.anything(), "sock-7");
  });
});

describe("JSON fields compare by canonical value (review item 6)", () => {
  it("a description with the same keys in another order is not a change", async () => {
    const task = await prisma.task.create({
      data: { projectId, workspaceId, title: "Task", status: "todo", priority: "MEDIUM", creatorId: ownerId, description: { a: 1, b: { x: 1, y: 2 } } },
    });
    await taskService.updateTask(prisma, task.id, ownerId, { description: { b: { y: 2, x: 1 }, a: 1 } });
    await flush();

    const rows = await prisma.activityLog.findMany({ where: { taskId: task.id, type: "description_changed" } });
    expect(rows).toEqual([]);
    expect(publishedTypes()).not.toContain("task.description_changed");
  });
});
