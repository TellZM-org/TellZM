import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, teardownAuthzHarness } from "../../routes/__tests__/authz-harness.js";
import { getTask } from "../task.service.js";
import { bulkSetValues } from "../custom-field.service.js";

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("getTask customValues (081 T086)", () => {
  it("includes custom field values on the single-task response", async () => {
    const world = await seedTwoWorkspaces();
    const project = await prisma.project.create({
      data: { workspaceId: world.a.workspace.id, name: "CF", slug: `cf-${Math.random().toString(36).slice(2, 7)}` },
    });
    const field = await prisma.customField.create({
      data: { projectId: project.id, name: "Budget", type: "NUMBER", sortOrder: 0 },
    });
    const task = await prisma.task.create({
      data: {
        projectId: project.id,
        workspaceId: world.a.workspace.id,
        title: "Task",
        status: "todo",
        creatorId: world.a.owner.id,
        sortOrder: 1000,
      },
    });
    await bulkSetValues(prisma, field.id, world.a.owner.id, [{ taskId: task.id, value: 42 }]);

    const row = await getTask(prisma, task.id, world.a.owner.id);
    expect(row?.customValues).toEqual([{ customFieldId: field.id, value: 42 }]);
  });
});