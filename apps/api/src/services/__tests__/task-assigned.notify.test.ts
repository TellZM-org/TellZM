import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, teardownAuthzHarness, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { createTask, updateTask } from "../task.service.js";
import { publishTaskChange } from "../task-events.js";
import { insertTaskRow } from "../task.service.js";

vi.mock("../notification-dispatcher.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../notification-dispatcher.service.js")>();
  return {
    ...actual,
    dispatchNotification: vi.fn(async () => ({
      channelsAttempted: [],
      channelsSent: [],
      channelsSkipped: [],
      channelsFailed: [],
    })),
  };
});

afterAll(async () => {
  await teardownAuthzHarness();
});

beforeEach(() => {
  vi.mocked(dispatchNotification).mockClear();
});

async function makeProject(world: TwoWorkspaceWorld): Promise<string> {
  const p = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: "Assign", slug: `assign-${Math.random().toString(36).slice(2, 7)}` },
  });
  return p.id;
}

describe("task_assigned notifications (081 T086)", () => {
  it("createTask notifies the assignee with a task link", async () => {
    const world = await seedTwoWorkspaces();
    const projectId = await makeProject(world);
    const result = await createTask(prisma, world.a.owner.id, {
      projectId,
      title: "Review docs",
      status: "todo",
      assigneeId: world.a.member.id,
    });
    expect("data" in result).toBe(true);
    expect(vi.mocked(dispatchNotification)).toHaveBeenCalled();
    const args = vi.mocked(dispatchNotification).mock.calls.find(
      (call) => (call[1] as { typeKey?: string }).typeKey === "task_assigned",
    );
    expect(args?.[1]).toMatchObject({
      typeKey: "task_assigned",
      userId: world.a.member.id,
    });
    const data = (args?.[1] as { data?: { taskId?: string; url?: string } }).data;
    expect(data?.taskId).toBe(result.data!.id);
    expect(data?.url).toMatch(new RegExp(`/tasks/${result.data!.id}$`));
  });

  it("does not notify when someone assigns a task to themselves", async () => {
    const world = await seedTwoWorkspaces();
    const projectId = await makeProject(world);
    await createTask(prisma, world.a.owner.id, {
      projectId,
      title: "Self",
      status: "todo",
      assigneeId: world.a.owner.id,
    });
    expect(dispatchNotification).not.toHaveBeenCalled();
  });

  it("updateTask notifies a newly assigned member", async () => {
    const world = await seedTwoWorkspaces();
    const projectId = await makeProject(world);
    const created = await createTask(prisma, world.a.owner.id, {
      projectId,
      title: "Handoff",
      status: "todo",
    });
    vi.mocked(dispatchNotification).mockClear();
    await updateTask(prisma, created.data!.id, world.a.owner.id, {
      assigneeId: world.a.member.id,
    });
    const assigned = vi.mocked(dispatchNotification).mock.calls.some(
      (call) =>
        (call[1] as { typeKey?: string; userId?: string }).typeKey === "task_assigned" &&
        (call[1] as { userId?: string }).userId === world.a.member.id,
    );
    expect(assigned).toBe(true);
  });

  it("system publish paths do not send task_assigned", async () => {
    const world = await seedTwoWorkspaces();
    const projectId = await makeProject(world);
    const change = await insertTaskRow(
      prisma,
      {
        projectId,
        workspaceId: world.a.workspace.id,
        title: "Imported",
        status: "todo",
        creatorId: world.a.owner.id,
        assigneeId: world.a.member.id,
        sortOrder: 1000,
      },
      world.a.owner.id,
    );
    vi.mocked(dispatchNotification).mockClear();
    await publishTaskChange(prisma, change);
    expect(dispatchNotification).not.toHaveBeenCalled();
  });
});