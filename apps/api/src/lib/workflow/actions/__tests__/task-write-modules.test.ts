/**
 * task.add_comment, task.add_checklist_item, task.add_tag, task.remove_tag and task.set_custom_field (spec 080, T117):
 * each makes its change as the owner with the run's source, refuses a target outside the workspace (boundary) and an
 * owner with no right (capability), writes nothing on a dry run, and makes a create once per run step. The custom
 * field's publish carries the run's origin. Runs against the test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { publishTaskChange } from "../../../../services/task-events.js";
import { taskAddComment } from "../task-add-comment.js";
import { taskAddChecklistItem } from "../task-add-checklist-item.js";
import { taskAddTag, taskRemoveTag } from "../task-tags.js";
import { taskSetCustomField } from "../task-set-custom-field.js";
import type { ActionModule } from "../registry.js";
import { contextFor, seedWork, sfx, type Seeded } from "./action-fixtures.js";

vi.mock("../../../../services/task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/task-events.js")>();
  return { ...actual, publishTaskChange: vi.fn(actual.publishTaskChange) };
});

const publish = vi.mocked(publishTaskChange);

let world: TwoWorkspaceWorld;
let seed: Seeded;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  publish.mockClear();
});

async function run(module: ActionModule, config: unknown, options: Parameters<typeof contextFor>[2] = {}) {
  return module.run(await contextFor(seed, config, options));
}

/** The authority an owner with no role in the seeded workspace gets: refused, with the capability named. */
function guestOfA(): string {
  return world.a.guest.id;
}

describe("task.add_comment", () => {
  it("posts the comment as the owner, and the activity row names the workflow", async () => {
    const result = await run(taskAddComment, { text: "Shipped by the workflow" });

    expect(result).toMatchObject({ status: "succeeded" });
    const comment = await prisma.comment.findFirstOrThrow({ where: { taskId: seed.taskId } });
    expect(comment.authorId).toBe(seed.ownerId);
    expect(JSON.stringify(comment.body)).toContain("Shipped by the workflow");
    const log = await prisma.activityLog.findFirst({ where: { taskId: seed.taskId, type: "commented" } });
    expect(log?.workflowId).toBe(seed.workflowId);
  });

  it("a dry run writes nothing", async () => {
    const result = await taskAddComment.plan(await contextFor(seed, { text: "Only a test" }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true } });
    expect(await prisma.comment.count({ where: { taskId: seed.taskId } })).toBe(0);
  });

  it("an owner who cannot open the task writes nothing, and one with View Projects 'Own only' comments on tasks of others", async () => {
    const as = async (ownerId: string) => ({ ...(await contextFor(seed, { text: "Hello" })), ownerId });
    expect(await taskAddComment.run(await as(guestOfA()))).toMatchObject({ status: "failed", plainReason: "The workflow's owner cannot comment on this task" });
    expect(await prisma.comment.count({ where: { taskId: seed.taskId } })).toBe(0);

    const role = await prisma.workspaceRole.create({ data: { workspaceId: seed.workspaceId, name: `Own ${sfx()}`, capabilities: { view_projects: "own" } } });
    const user = await prisma.user.create({ data: { clerkId: `c-${sfx()}`, email: `own-${sfx()}@example.com`, name: "Own only" } });
    await prisma.workspaceMember.create({ data: { workspaceId: seed.workspaceId, userId: user.id, role: "MEMBER", roleId: role.id, isActive: true } });
    expect(await taskAddComment.run(await as(user.id))).toMatchObject({ status: "failed" });
    await prisma.projectMember.create({ data: { projectId: seed.projectId, userId: user.id, role: "MEMBER" } });
    expect(await taskAddComment.run(await as(user.id))).toMatchObject({ status: "succeeded" });
  });

  it("a retried step makes the comment once", async () => {
    await run(taskAddComment, { text: "Once" });
    const retry = await run(taskAddComment, { text: "Once" });

    expect(retry).toMatchObject({ status: "succeeded", details: { reused: true } });
    expect(await prisma.comment.count({ where: { taskId: seed.taskId } })).toBe(1);
  });
});

describe("task.add_checklist_item", () => {
  it("adds the item at the end of the checklist, mandatory when asked, and names the workflow in the activity", async () => {
    const result = await run(taskAddChecklistItem, { text: "Sign off", mandatory: true });

    expect(result).toMatchObject({ status: "succeeded" });
    const item = await prisma.checklistItem.findFirstOrThrow({ where: { taskId: seed.taskId, title: "Sign off" } });
    expect(item.mandatory).toBe(true);
    const log = await prisma.activityLog.findFirst({ where: { taskId: seed.taskId, type: "checklist_added" } });
    expect(log?.workflowId).toBe(seed.workflowId);
  });

  it("a dry run writes nothing", async () => {
    const result = await taskAddChecklistItem.plan(await contextFor(seed, { text: "Only a test" }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true } });
    expect(await prisma.checklistItem.count({ where: { taskId: seed.taskId } })).toBe(0);
  });

  it("an owner with no role in the workspace is refused at authority, with the capability named", async () => {
    const decision = await taskAddChecklistItem.authority(
      { prisma, ownerId: guestOfA(), workspaceId: seed.workspaceId },
      { text: "x" },
    );

    expect(decision).toMatchObject({ allowed: false, requirement: "edit_tasks", kind: "capability" });
  });

  it("a retried step makes the item once", async () => {
    await run(taskAddChecklistItem, { text: "Once" });
    const retry = await run(taskAddChecklistItem, { text: "Once" });

    expect(retry).toMatchObject({ status: "succeeded", details: { reused: true } });
    expect(await prisma.checklistItem.count({ where: { taskId: seed.taskId, title: "Once" } })).toBe(1);
  });
});

describe("task.add_tag and task.remove_tag", () => {
  it("adds a tag of the workspace, then removes it, and names the workflow in the activity", async () => {
    const tag = await prisma.tag.create({ data: { workspaceId: seed.workspaceId, name: `t-${sfx()}`, color: "#111111" } });

    expect(await run(taskAddTag, { tagId: tag.id })).toMatchObject({ status: "succeeded" });
    expect(await prisma.taskTag.count({ where: { taskId: seed.taskId, tagId: tag.id } })).toBe(1);
    const added = await prisma.activityLog.findFirst({ where: { taskId: seed.taskId, type: "tag_added" } });
    expect(added?.workflowId).toBe(seed.workflowId);

    expect(await run(taskRemoveTag, { tagId: tag.id })).toMatchObject({ status: "succeeded" });
    expect(await prisma.taskTag.count({ where: { taskId: seed.taskId, tagId: tag.id } })).toBe(0);
  });

  it("a tag of another workspace is a boundary refusal at authority, and the run adds nothing", async () => {
    const foreign = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: `f-${sfx()}`, color: "#222222" } });

    const decision = await taskAddTag.authority({ prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId }, { tagId: foreign.id });
    const result = await run(taskAddTag, { tagId: foreign.id });

    expect(decision).toMatchObject({ allowed: false, kind: "boundary" });
    expect(result).toMatchObject({ status: "failed", plainReason: "That tag is not in this workspace" });
    expect(await prisma.taskTag.count({ where: { taskId: seed.taskId, tagId: foreign.id } })).toBe(0);
  });

  it("a dry run writes nothing", async () => {
    const tag = await prisma.tag.create({ data: { workspaceId: seed.workspaceId, name: `d-${sfx()}`, color: "#333333" } });

    const result = await taskAddTag.plan(await contextFor(seed, { tagId: tag.id }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true } });
    expect(await prisma.taskTag.count({ where: { taskId: seed.taskId } })).toBe(0);
  });

  it("an owner with no role in the workspace is refused at authority, with the capability named", async () => {
    const tag = await prisma.tag.create({ data: { workspaceId: seed.workspaceId, name: `g-${sfx()}`, color: "#444444" } });

    const decision = await taskAddTag.authority({ prisma, ownerId: guestOfA(), workspaceId: seed.workspaceId }, { tagId: tag.id });

    expect(decision).toMatchObject({ allowed: false, kind: "capability" });
  });
});

describe("task.set_custom_field", () => {
  async function numberField(projectId: string): Promise<string> {
    const field = await prisma.customField.create({ data: { projectId, name: `N ${sfx()}`, type: "NUMBER" } });
    return field.id;
  }

  async function storedValue(fieldId: string): Promise<unknown> {
    const row = await prisma.customFieldValue.findUnique({
      where: { customFieldId_taskId: { customFieldId: fieldId, taskId: seed.taskId } },
    });
    return row?.value;
  }

  it("sets a number field, shaped from its text, and the publish carries the run's origin", async () => {
    const fieldId = await numberField(seed.projectId);
    const ctx = await contextFor(seed, { fieldId, value: "42" });

    const result = await taskSetCustomField.run(ctx);

    expect(result).toMatchObject({ status: "succeeded", details: { fieldId, value: 42 } });
    expect(await storedValue(fieldId)).toBe(42);
    const calls = publish.mock.calls.filter((call) => "changes" in call[1]);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call[2]).toMatchObject({ origin: ctx.source.origin });
    }
  });

  it("a field of another workspace is a boundary refusal at authority, and nothing is written", async () => {
    const otherProject = await prisma.project.create({
      data: { workspaceId: world.a.workspace.id, name: "Elsewhere", slug: `e-${sfx()}` },
    });
    const fieldId = await numberField(otherProject.id);

    const decision = await taskSetCustomField.authority({ prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId }, { fieldId, value: "1" });
    const result = await run(taskSetCustomField, { fieldId, value: "1" });

    expect(decision).toMatchObject({ allowed: false, kind: "boundary" });
    expect(result).toMatchObject({ status: "failed", plainReason: "That custom field is not in this workspace" });
    expect(await storedValue(fieldId)).toBeUndefined();
  });

  it("a field of another project of the same workspace is refused when the step runs, and nothing is written", async () => {
    const otherProject = await prisma.project.create({
      data: { workspaceId: seed.workspaceId, name: "Other", slug: `o-${sfx()}` },
    });
    const fieldId = await numberField(otherProject.id);

    const result = await run(taskSetCustomField, { fieldId, value: "1" });

    expect(result).toMatchObject({ status: "failed", plainReason: "That custom field is not a field of this task's project" });
    expect(await storedValue(fieldId)).toBeUndefined();
  });

  it("a person who is not a member of the workspace is refused for a person field", async () => {
    const field = await prisma.customField.create({ data: { projectId: seed.projectId, name: `P ${sfx()}`, type: "PERSON" } });
    const outsider = await prisma.user.create({ data: { clerkId: `c_${sfx()}`, email: `o-${sfx()}@local`, name: "Outsider" } });

    const result = await run(taskSetCustomField, { fieldId: field.id, value: outsider.id });

    expect(result).toMatchObject({ status: "failed", plainReason: "That person is not a member of this workspace" });
    expect(await storedValue(field.id)).toBeUndefined();
  });

  it("a dry run writes nothing", async () => {
    const fieldId = await numberField(seed.projectId);

    const result = await taskSetCustomField.plan(await contextFor(seed, { fieldId, value: "5" }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true } });
    expect(await storedValue(fieldId)).toBeUndefined();
  });

  it("an owner with no role in the workspace is refused at authority, with the capability named", async () => {
    const fieldId = await numberField(seed.projectId);

    const decision = await taskSetCustomField.authority({ prisma, ownerId: guestOfA(), workspaceId: seed.workspaceId }, { fieldId, value: "1" });

    expect(decision).toMatchObject({ allowed: false, requirement: "edit_tasks", kind: "capability" });
  });
});

/** Confirms the module is registered under its catalogue type, which the index relies on. */
describe("module types", () => {
  it("each module carries its catalogue type", () => {
    expect([taskAddComment.type, taskAddChecklistItem.type, taskAddTag.type, taskRemoveTag.type, taskSetCustomField.type]).toEqual([
      "task.add_comment",
      "task.add_checklist_item",
      "task.add_tag",
      "task.remove_tag",
      "task.set_custom_field",
    ]);
  });
});
