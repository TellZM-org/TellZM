/**
 * Workflow changes show in the task's activity (spec 080, T082, T083). A comment, a tag change or a
 * custom field value written with a workflow source names that workflow on its activity row; the
 * same write without a source is unchanged. getTaskActivity names the workflow of each row, and a
 * deleted workflow keeps its id with a null name. A custom field value that changes is logged and
 * sent to the socket as a task update; an unchanged one is neither. Runs against the test database,
 * with the live socket replaced by a spy.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { contextFor, seedWork, sfx, type Seeded } from "../../lib/workflow/actions/__tests__/action-fixtures.js";
import type { ActionSource } from "../../lib/workflow/actions/registry.js";
import { createComment } from "../comment.service.js";
import { addTagToTask, removeTagFromTask } from "../tag.service.js";
import { setValue } from "../custom-field.service.js";
import { getTask, getTaskActivity } from "../task.service.js";

const spies = vi.hoisted(() => ({
  socket: { emitToProject: vi.fn(), emitToUser: vi.fn() },
}));

vi.mock("../../lib/realtime-slot.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/realtime-slot.js")>()),
  getRealtimeSocketService: () => spies.socket,
}));

let world: TwoWorkspaceWorld;
let seed: Seeded;
let source: ActionSource;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  source = (await contextFor(seed, {})).source;
  spies.socket.emitToProject.mockReset();
  spies.socket.emitToUser.mockReset();
});

/** The one activity row of a type on the seeded task. */
async function rowOf(type: string) {
  return prisma.activityLog.findFirstOrThrow({ where: { taskId: seed.taskId, type }, orderBy: { createdAt: "desc" } });
}

describe("activity rows name the workflow that made the change (T082)", () => {
  it("a comment written with a source carries the workflow id; without one it carries none", async () => {
    await createComment(prisma, seed.taskId, seed.ownerId, { text: "from a rule" }, { source });
    await createComment(prisma, seed.taskId, seed.ownerId, { text: "from a person" });

    const rows = await prisma.activityLog.findMany({ where: { taskId: seed.taskId, type: "commented" }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.workflowId)).toEqual([seed.workflowId, null]);
  });

  it("adding and removing a tag with a source name the workflow on both rows", async () => {
    const tag = await prisma.tag.create({ data: { workspaceId: seed.workspaceId, name: `t-${sfx()}`, color: "#7C6FF7" } });

    await addTagToTask(prisma, seed.taskId, tag.id, seed.ownerId, { source });
    await removeTagFromTask(prisma, seed.taskId, tag.id, seed.ownerId, { source });

    expect((await rowOf("tag_added")).workflowId).toBe(seed.workflowId);
    expect((await rowOf("tag_removed")).workflowId).toBe(seed.workflowId);
  });

  it("a custom field value written with a source logs the change with the workflow id", async () => {
    const field = await prisma.customField.create({ data: { projectId: seed.projectId, name: "Region", type: "TEXT" } });

    await setValue(prisma, seed.taskId, field.id, seed.ownerId, "North", { source });

    const row = await rowOf("custom_field_changed");
    expect(row.workflowId).toBe(seed.workflowId);
    expect(row.after).toEqual({ fieldId: field.id, value: "North" });
    expect(row.before).toEqual({ fieldId: field.id, value: null });
  });
});

describe("getTaskActivity names the workflow of each row (T082)", () => {
  it("returns the workflow's name, and a null name for a workflow that was deleted", async () => {
    await createComment(prisma, seed.taskId, seed.ownerId, { text: "live" }, { source });
    await prisma.activityLog.create({
      data: { taskId: seed.taskId, actorId: seed.ownerId, type: "commented", workflowId: "wf-deleted-gone" },
    });
    await createComment(prisma, seed.taskId, seed.ownerId, { text: "by a person" });

    const rows = await getTaskActivity(prisma, seed.taskId, seed.ownerId);
    if (rows === null) throw new Error("the owner should see the task's activity");

    const byWorkflow = rows.map((r) => r.workflow);
    expect(byWorkflow).toContainEqual({ id: seed.workflowId, name: "Under test" });
    expect(byWorkflow).toContainEqual({ id: "wf-deleted-gone", name: null });
    expect(byWorkflow).toContainEqual(null);
  });

  it("the task detail embeds the same workflow field on its activity", async () => {
    await createComment(prisma, seed.taskId, seed.ownerId, { text: "live" }, { source });

    const task = await getTask(prisma, seed.taskId, seed.ownerId);
    if (task === null) throw new Error("the owner should see the task");

    expect(task.activityLog.find((r) => r.workflowId === seed.workflowId)?.workflow).toEqual({
      id: seed.workflowId,
      name: "Under test",
    });
  });
});

describe("a custom field value write is logged and published (T083)", () => {
  it("a changed value is logged, and the socket gets a task update naming the field", async () => {
    const field = await prisma.customField.create({ data: { projectId: seed.projectId, name: "Size", type: "TEXT" } });

    await setValue(prisma, seed.taskId, field.id, seed.ownerId, "Large");

    expect(await prisma.activityLog.count({ where: { taskId: seed.taskId, type: "custom_field_changed" } })).toBe(1);
    expect(spies.socket.emitToProject).toHaveBeenCalledWith(
      seed.workspaceId,
      { projectId: seed.projectId, taskIds: [seed.taskId] },
      "task:updated",
      { taskId: seed.taskId, changes: { customFields: { [field.id]: "Large" } } },
      undefined,
    );
  });

  it("writing the value it already has logs nothing and publishes nothing", async () => {
    const field = await prisma.customField.create({ data: { projectId: seed.projectId, name: "Size", type: "TEXT" } });
    await setValue(prisma, seed.taskId, field.id, seed.ownerId, "Large");
    spies.socket.emitToProject.mockClear();

    await setValue(prisma, seed.taskId, field.id, seed.ownerId, "Large", { source });

    expect(await prisma.activityLog.count({ where: { taskId: seed.taskId, type: "custom_field_changed" } })).toBe(1);
    expect(spies.socket.emitToProject).not.toHaveBeenCalled();
  });
});
