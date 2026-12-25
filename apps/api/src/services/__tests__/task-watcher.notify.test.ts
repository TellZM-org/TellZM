import { afterAll, describe, expect, it, vi, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, teardownAuthzHarness, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { notifyTaskWatchers, taskUrl, watchedChangesOf } from "../task-watcher.service.js";
import type { TaskChange, TaskSnapshot } from "../task-events.js";

// T120: the task.watched_update notifications. The dispatcher is replaced, so the test counts what
// would be sent and to whom, without a queue or a channel.

vi.mock("../notification-dispatcher.service.js", () => ({
  dispatchNotification: vi.fn(async () => ({ channelsAttempted: [], channelsSent: [], channelsSkipped: [], channelsFailed: [] })),
}));

afterAll(async () => {
  await teardownAuthzHarness();
});

beforeEach(() => {
  vi.mocked(dispatchNotification).mockClear();
});

/** A live task in A's workspace with the owner as creator, and the given people watching it. */
async function seedWatchedTask(world: TwoWorkspaceWorld, watcherIds: string[]): Promise<string> {
  const s = Math.random().toString(36).slice(2, 9);
  const project = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: `Notify ${s}`, slug: `notify-${s}` },
  });
  const task = await prisma.task.create({
    data: {
      projectId: project.id,
      workspaceId: world.a.workspace.id,
      title: "Ship the thing",
      status: "todo",
      creatorId: world.a.owner.id,
    },
  });
  for (const userId of watcherIds) {
    await prisma.taskWatcher.create({ data: { taskId: task.id, userId } });
  }
  return task.id;
}

describe("notifyTaskWatchers (spec 080 T120)", () => {
  it("tells every watcher except the person who made the change, once per watcher for several changes", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedWatchedTask(world, [world.a.owner.id, world.a.member.id]);

    await notifyTaskWatchers(prisma, {
      taskId,
      actorId: world.a.owner.id,
      changes: [{ kind: "status", to: "done" }, { kind: "assignee", toUserId: world.a.member.id }],
    });

    expect(dispatchNotification).toHaveBeenCalledTimes(1);
    expect(vi.mocked(dispatchNotification).mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        typeKey: "task.watched_update",
        userId: world.a.member.id,
        workspaceId: world.a.workspace.id,
        title: "Update on a task you follow: Ship the thing",
        body: "Status changed to done",
      }),
    );
  });

  it("tells a new comment's watchers, and nobody when the author is the only watcher", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedWatchedTask(world, [world.a.owner.id]);

    await notifyTaskWatchers(prisma, { taskId, actorId: world.a.owner.id, changes: [{ kind: "comment" }] });
    expect(dispatchNotification).not.toHaveBeenCalled();

    await notifyTaskWatchers(prisma, { taskId, actorId: world.a.member.id, changes: [{ kind: "comment" }] });
    expect(dispatchNotification).toHaveBeenCalledTimes(1);
    expect(vi.mocked(dispatchNotification).mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ userId: world.a.owner.id, body: "A new comment was added" }),
    );
  });

  it("leaves out a watcher who is no longer an active member of the workspace", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedWatchedTask(world, [world.a.member.id, world.a.guest.id]);
    const { projectId } = await prisma.task.findUniqueOrThrow({ where: { id: taskId }, select: { projectId: true } });
    await prisma.projectMember.create({ data: { projectId, userId: world.a.guest.id } });
    // A deactivated membership sees nothing in the workspace, so its watch stays but gets no notice.
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: world.a.workspace.id, userId: world.a.member.id } },
      data: { isActive: false },
    });

    await notifyTaskWatchers(prisma, { taskId, actorId: null, changes: [{ kind: "status", to: "done" }] });

    const notified = vi.mocked(dispatchNotification).mock.calls.map((call) => call[1].userId);
    expect(notified).toEqual([world.a.guest.id]);
  });

  it("links the notice to the address of the task, which leads everybody who can open it to it", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedWatchedTask(world, [world.a.member.id]);

    await notifyTaskWatchers(prisma, { taskId, actorId: world.a.owner.id, changes: [{ kind: "comment" }] });

    expect(dispatchNotification).toHaveBeenCalledTimes(1);
    const data = vi.mocked(dispatchNotification).mock.calls[0]?.[1].data;
    expect(data?.["url"]).toBe(taskUrl(world.a.workspace.slug, taskId));
    expect(data?.["url"]).toMatch(new RegExp(`/${world.a.workspace.slug}/tasks/${taskId}$`));
  });

  it("never throws when a dispatch fails", async () => {
    const world = await seedTwoWorkspaces();
    const taskId = await seedWatchedTask(world, [world.a.member.id]);
    vi.mocked(dispatchNotification).mockRejectedValueOnce(new Error("queue down"));

    await expect(
      notifyTaskWatchers(prisma, { taskId, actorId: world.a.owner.id, changes: [{ kind: "comment" }] }),
    ).resolves.toBeUndefined();
  });
});

describe("watchedChangesOf (spec 080 T120)", () => {
  const snapshot: TaskSnapshot = {
    id: "t1",
    workspaceId: "w1",
    projectId: "p1",
    sectionId: null,
    parentTaskId: null,
    title: "T",
    status: "done",
    priority: "HIGH",
    assigneeId: "u2",
    creatorId: "u1",
    dueDate: null,
  };

  it("reads a status change and an assignee change, and nothing else", () => {
    const change: TaskChange = {
      kind: "updated",
      task: snapshot,
      before: { ...snapshot, status: "todo", assigneeId: null },
      changed: ["status", "priority", "assigneeId"],
      changes: {},
      actorId: "u1",
    };
    expect(watchedChangesOf(change)).toEqual([
      { kind: "status", to: "done" },
      { kind: "assignee", toUserId: "u2" },
    ]);
  });

  it("tells no one about a priority change or a deletion", () => {
    const priority: TaskChange = {
      kind: "updated",
      task: snapshot,
      before: snapshot,
      changed: ["priority"],
      changes: {},
      actorId: "u1",
    };
    expect(watchedChangesOf(priority)).toEqual([]);
    expect(watchedChangesOf({ kind: "deleted", task: snapshot, actorId: "u1" })).toEqual([]);
  });
});
