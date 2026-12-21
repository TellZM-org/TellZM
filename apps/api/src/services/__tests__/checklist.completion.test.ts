/**
 * Spec 080, T035: completing the last open checklist item publishes `checklist.all_completed`
 * once, after the write. Un-completing never publishes it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import * as checklistService from "../checklist.service.js";

vi.mock("../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

let world: TwoWorkspaceWorld;
let ownerId: string;
let taskId: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  ownerId = world.a.owner.id;
  const project = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: "Project", slug: `p-${Math.random().toString(36).slice(2, 8)}` },
  });
  const task = await prisma.task.create({
    data: {
      projectId: project.id,
      workspaceId: world.a.workspace.id,
      title: "Task",
      status: "todo",
      creatorId: ownerId,
    },
  });
  taskId = task.id;
  vi.mocked(publishWorkflowEvents).mockClear();
});

/** How many `checklist.all_completed` events the publisher was given. */
function completedEvents(): number {
  return vi.mocked(publishWorkflowEvents).mock.calls
    .flatMap((call) => call[1])
    .filter((e) => e.type === "checklist.all_completed").length;
}

describe("checklistService.updateItem publishes checklist.all_completed", () => {
  it("fires once when the last open item is completed, and not when an earlier item is", async () => {
    const first = await prisma.checklistItem.create({ data: { taskId, title: "First" } });
    const last = await prisma.checklistItem.create({ data: { taskId, title: "Last" } });

    await checklistService.updateItem(prisma, first.id, ownerId, { isCompleted: true });
    expect(completedEvents()).toBe(0);

    await checklistService.updateItem(prisma, last.id, ownerId, { isCompleted: true });
    expect(completedEvents()).toBe(1);

    const event = vi.mocked(publishWorkflowEvents).mock.calls[0]?.[1][0];
    expect(event).toMatchObject({ type: "checklist.all_completed", actorId: ownerId, item: { kind: "task", id: taskId } });
  });

  it("does not fire when an item is un-completed", async () => {
    const only = await prisma.checklistItem.create({ data: { taskId, title: "Only" } });
    await checklistService.updateItem(prisma, only.id, ownerId, { isCompleted: true });
    expect(completedEvents()).toBe(1);

    await checklistService.updateItem(prisma, only.id, ownerId, { isCompleted: false });
    expect(completedEvents()).toBe(1);
  });

  it("ignores deleted items when it decides the checklist is complete", async () => {
    const done = await prisma.checklistItem.create({ data: { taskId, title: "Done" } });
    await prisma.checklistItem.create({ data: { taskId, title: "Removed", deletedAt: new Date() } });
    await checklistService.updateItem(prisma, done.id, ownerId, { isCompleted: true });
    expect(completedEvents()).toBe(1);
  });

  it("fires once when two items are completed at the same time (the task row is locked)", async () => {
    const a = await prisma.checklistItem.create({ data: { taskId, title: "A" } });
    const b = await prisma.checklistItem.create({ data: { taskId, title: "B" } });

    await Promise.all([
      checklistService.updateItem(prisma, a.id, ownerId, { isCompleted: true }),
      checklistService.updateItem(prisma, b.id, ownerId, { isCompleted: true }),
    ]);

    expect(completedEvents()).toBe(1);
  });

  it("answers NOT_FOUND for a soft-deleted item and publishes nothing", async () => {
    const removed = await prisma.checklistItem.create({ data: { taskId, title: "Removed", deletedAt: new Date() } });

    const result = await checklistService.updateItem(prisma, removed.id, ownerId, { isCompleted: true });

    expect(result).toMatchObject({ error: "NOT_FOUND" });
    expect(publishWorkflowEvents).not.toHaveBeenCalled();
  });
});
