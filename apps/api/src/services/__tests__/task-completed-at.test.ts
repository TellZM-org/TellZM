import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, teardownAuthzHarness } from "../../routes/__tests__/authz-harness.js";
import { createTask, updateTask } from "../task.service.js";

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("task completedAt (081 T086)", () => {
  it("sets completedAt when a task is marked done and clears it when reopened", async () => {
    const world = await seedTwoWorkspaces();
    const project = await prisma.project.create({
      data: { workspaceId: world.a.workspace.id, name: "Done", slug: `done-${Math.random().toString(36).slice(2, 7)}` },
    });
    const created = await createTask(prisma, world.a.owner.id, {
      projectId: project.id,
      title: "Finish",
      status: "todo",
    });
    const taskId = created.data!.id;
    expect(
      (await prisma.task.findUnique({ where: { id: taskId }, select: { completedAt: true } }))!.completedAt,
    ).toBeNull();

    await updateTask(prisma, taskId, world.a.owner.id, { status: "done" });
    expect(
      (await prisma.task.findUnique({ where: { id: taskId }, select: { completedAt: true } }))!.completedAt,
    ).not.toBeNull();

    await updateTask(prisma, taskId, world.a.owner.id, { status: "todo" });
    expect(
      (await prisma.task.findUnique({ where: { id: taskId }, select: { completedAt: true } }))!.completedAt,
    ).toBeNull();
  });
});