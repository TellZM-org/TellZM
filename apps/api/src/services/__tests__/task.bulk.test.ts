/**
 * Spec 080, T034: a bulk action runs each task through the single-task code. A refused task is
 * listed in `failed` and the others go on; activity rows are written; a delete is a soft delete;
 * the changes are published once for the batch. The database is real, the sinks are mocked.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { getRealtimeSocketService } from "../../lib/realtime-slot.js";
import { emitEvent } from "../outbound-events/event-bus.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import * as taskService from "../task.service.js";
import { restoreEntity } from "../soft-delete.service.js";

vi.mock("../../lib/realtime-slot.js", () => ({ getRealtimeSocketService: vi.fn() }));
vi.mock("../outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

let world: TwoWorkspaceWorld;
let workspaceId: string;
let ownerId: string;
let projectId: string;
let emitToWorkspace: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.a.workspace.id;
  ownerId = world.a.owner.id;
  const project = await prisma.project.create({
    data: { workspaceId, name: "Project", slug: `p-${Math.random().toString(36).slice(2, 8)}` },
  });
  projectId = project.id;
  emitToWorkspace = vi.fn();
  vi.mocked(getRealtimeSocketService).mockReturnValue({ emitToWorkspace } as never);
  vi.mocked(emitEvent).mockClear();
  vi.mocked(publishWorkflowEvents).mockClear();
});

async function makeTask(title = "Task") {
  return prisma.task.create({
    data: { projectId, workspaceId, title, status: "todo", priority: "MEDIUM", creatorId: ownerId },
  });
}

describe("bulkAction", () => {
  it("refuses a done for the task with an open mandatory item, and completes the rest", async () => {
    const blocked = await makeTask("Blocked");
    const free = await makeTask("Free");
    await prisma.checklistItem.create({ data: { taskId: blocked.id, title: "Sign off", mandatory: true } });

    const result = await taskService.bulkAction(prisma, ownerId, "set_status", [blocked.id, free.id], { status: "done" });
    if ("error" in result) throw new Error(result.message);

    expect(result.data.failed).toEqual([
      expect.objectContaining({ taskId: blocked.id, code: "CHECKLIST_BLOCKED" }),
    ]);
    expect(result.data.requested).toBe(2);
    expect(result.data.processed).toBe(1);
    expect((await prisma.task.findUnique({ where: { id: blocked.id } }))?.status).toBe("todo");
    expect((await prisma.task.findUnique({ where: { id: free.id } }))?.status).toBe("done");
  });

  it("writes an activity row for each changed task", async () => {
    const a = await makeTask("A");
    const b = await makeTask("B");

    await taskService.bulkAction(prisma, ownerId, "set_priority", [a.id, b.id], { priority: "HIGH" });

    const rows = await prisma.activityLog.findMany({ where: { type: "priority_changed", taskId: { in: [a.id, b.id] } } });
    expect(rows).toHaveLength(2);
  });

  it("soft-deletes the tasks, and a soft-deleted task can be restored", async () => {
    const task = await makeTask("Doomed");

    const result = await taskService.bulkAction(prisma, ownerId, "delete", [task.id], {});
    if ("error" in result) throw new Error(result.message);
    expect(result.data.processed).toBe(1);

    const deleted = await prisma.task.findUnique({ where: { id: task.id } });
    expect(deleted?.deletedAt).not.toBeNull();
    const activity = await prisma.activityLog.findMany({ where: { taskId: task.id, type: "deleted" } });
    expect(activity).toHaveLength(1);

    const restored = await restoreEntity(prisma, "Task", task.id, ownerId);
    expect("error" in restored).toBe(false);
    expect((await prisma.task.findUnique({ where: { id: task.id } }))?.deletedAt).toBeNull();
  });

  it("publishes the batch once: one socket event per changed task, one workflow publish", async () => {
    const a = await makeTask("A");
    const b = await makeTask("B");

    await taskService.bulkAction(prisma, ownerId, "set_status", [a.id, b.id], { status: "in_progress" }, { senderSocketId: "sock-3" });

    const updated = emitToWorkspace.mock.calls.filter((c) => c[1] === "task:updated");
    expect(updated).toHaveLength(2);
    expect(updated.every((c) => c[3] === "sock-3")).toBe(true);
    expect(vi.mocked(publishWorkflowEvents)).toHaveBeenCalledTimes(1);
  });

  it("a parent and its subtask publish one delete each, and restoring the parent restores the subtask", async () => {
    const parent = await makeTask("Parent");
    const child = await prisma.task.create({
      data: { projectId, workspaceId, title: "Child", status: "todo", priority: "MEDIUM", creatorId: ownerId, parentTaskId: parent.id },
    });

    const result = await taskService.bulkAction(prisma, ownerId, "delete", [parent.id, child.id], {});
    if ("error" in result) throw new Error(result.message);

    const deleted = emitToWorkspace.mock.calls
      .filter((c) => c[1] === "task:deleted")
      .map((c) => (c[2] as { taskId: string }).taskId);
    expect(new Set(deleted).size).toBe(deleted.length);
    expect((await prisma.task.findUnique({ where: { id: child.id } }))?.deletedAt).not.toBeNull();

    const restored = await restoreEntity(prisma, "Task", parent.id, ownerId);
    expect("error" in restored).toBe(false);
    expect((await prisma.task.findUnique({ where: { id: child.id } }))?.deletedAt).toBeNull();
  });

  it("a task that throws is listed as ERROR, and the committed tasks still publish", async () => {
    const first = await makeTask("First");
    const second = await makeTask("Second");
    const spy = vi.spyOn(prisma.task, "update").mockImplementationOnce(() => {
      throw new Error("database went away");
    });

    const result = await taskService.bulkAction(prisma, ownerId, "set_status", [first.id, second.id], { status: "in_progress" });
    spy.mockRestore();
    if ("error" in result) throw new Error(result.message);

    expect(result.data.failed).toEqual([
      { taskId: first.id, code: "ERROR", message: "This task could not be changed." },
    ]);
    expect(result.data.processed).toBe(1);
    expect((await prisma.task.findUnique({ where: { id: second.id } }))?.status).toBe("in_progress");
    const updated = emitToWorkspace.mock.calls.filter((c) => c[1] === "task:updated");
    expect(updated.map((c) => (c[2] as { taskId: string }).taskId)).toEqual([second.id]);
  });
});
