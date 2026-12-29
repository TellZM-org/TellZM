/**
 * Wire authority, default deny (spec 080, fix round 24d). An action with no row in the wire table is refused at
 * save and at run; each row added for workflow.run, webhook.deliver, task.move_project and the task.create
 * fallback is tested refused and allowed. Runs against the test database.
 */
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { addMember } from "../../../lib/workflow/actions/__tests__/action-fixtures.js";
import { getCapabilityScope } from "../../permission-resolver.service.js";
import type { OwnerContext } from "../../../lib/workflow/actions/registry.js";
import {
  WIRE_ACTION_UNSUPPORTED,
  WIRE_CANNOT_CHANGE_TASK,
  WIRE_CANNOT_CREATE_IN_PROJECT,
  WIRE_CANNOT_MOVE_TO_PROJECT,
  WIRE_NAME_OUTSIDE_WORKSPACE,
  WIRE_OTHER_OWNER,
  type WireItem,
  wireAuthority,
  wireCapabilityRefusal,
} from "../authority.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

let world: TwoWorkspaceWorld;
let workspaceId: string;
let ownerId: string;
let editorId: string;

const creatorOf = (userId: string): OwnerContext => ({ prisma, ownerId: userId, workspaceId });

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.b.workspace.id;
  ownerId = world.b.owner.id;
  // No manage_workflows, no manage_integrations, edit_tasks only on their own tasks.
  editorId = await addMember(workspaceId);
  const memberRole = await prisma.workspaceRole.create({
    data: { workspaceId, name: "Own tasks", capabilities: { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, edit_tasks: "own" } },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId: editorId } },
    data: { roleId: memberRole.id },
  });
  expect(await getCapabilityScope(prisma, editorId, workspaceId, "manage_workflows")).toBe("none");
  expect(await getCapabilityScope(prisma, editorId, workspaceId, "manage_integrations")).toBe("none");
});

async function workflowOwnedBy(ws: string, ownerUserId: string): Promise<string> {
  const row = await prisma.workflow.create({
    data: { workspaceId: ws, name: `target-${sfx()}`, createdById: ownerUserId, ownerId: ownerUserId },
  });
  return row.id;
}

async function endpointIn(ws: string): Promise<string> {
  const row = await prisma.webhookEndpoint.create({ data: { workspaceId: ws, name: `ep-${sfx()}`, secret: "s", events: [] } });
  return row.id;
}

async function projectIn(ws: string): Promise<string> {
  const row = await prisma.project.create({ data: { workspaceId: ws, name: `P ${sfx()}`, slug: `p-${sfx()}` } });
  return row.id;
}

async function taskIn(projectId: string, creatorId: string): Promise<WireItem> {
  const row = await prisma.task.create({
    data: { projectId, workspaceId, title: "T", status: "todo", creatorId },
  });
  return { id: row.id, projectId };
}

describe("default deny: an action with no row is refused", () => {
  it("an unknown action type is refused at save and at run, for the owner too", async () => {
    expect(await wireCapabilityRefusal(creatorOf(ownerId), "not.a.real.action")).toBe(WIRE_ACTION_UNSUPPORTED);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "not.a.real.action", actionConfig: {} }, undefined)).toBe(
      WIRE_ACTION_UNSUPPORTED,
    );
  });

  it("a type with no row (http.request, which no wire accepts) is refused at save and at run", async () => {
    expect(await wireCapabilityRefusal(creatorOf(ownerId), "http.request")).toBe(WIRE_ACTION_UNSUPPORTED);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "http.request", actionConfig: {} }, undefined)).toBe(
      WIRE_ACTION_UNSUPPORTED,
    );
  });
});

describe("workflow.run: manage_workflows, and the target workflow's owner must be the creator", () => {
  it("allowed when the creator holds manage_workflows and owns the target workflow", async () => {
    const target = await workflowOwnedBy(workspaceId, ownerId);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "workflow.run", actionConfig: { workflowId: target } }, undefined)).toBeNull();
  });

  it("refused when the target workflow is owned by someone else", async () => {
    const target = await workflowOwnedBy(workspaceId, editorId);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "workflow.run", actionConfig: { workflowId: target } }, undefined)).toBe(
      WIRE_OTHER_OWNER,
    );
  });

  it("refused when the creator does not hold manage_workflows", async () => {
    const target = await workflowOwnedBy(workspaceId, editorId);
    expect(await wireAuthority(creatorOf(editorId), { targetAction: "workflow.run", actionConfig: { workflowId: target } }, undefined)).toBe(
      "The app's creator does not hold manage workflows",
    );
  });

  it("refused when the target workflow is in another workspace", async () => {
    const target = await workflowOwnedBy(world.a.workspace.id, world.a.owner.id);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "workflow.run", actionConfig: { workflowId: target } }, undefined)).toBe(
      WIRE_NAME_OUTSIDE_WORKSPACE,
    );
  });
});

describe("webhook.deliver: manage_integrations, and the endpoint must be in the workspace", () => {
  it("allowed for the creator who holds manage_integrations, with an endpoint of the workspace", async () => {
    const endpoint = await endpointIn(workspaceId);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "webhook.deliver", actionConfig: { endpointId: endpoint } }, undefined)).toBeNull();
  });

  it("refused when the endpoint is in another workspace", async () => {
    const endpoint = await endpointIn(world.a.workspace.id);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "webhook.deliver", actionConfig: { endpointId: endpoint } }, undefined)).toBe(
      WIRE_NAME_OUTSIDE_WORKSPACE,
    );
  });

  it("refused when the creator does not hold manage_integrations", async () => {
    const endpoint = await endpointIn(workspaceId);
    expect(await wireAuthority(creatorOf(editorId), { targetAction: "webhook.deliver", actionConfig: { endpointId: endpoint } }, undefined)).toBe(
      "The app's creator does not hold manage integrations",
    );
  });
});

describe("task.move_project: edit_tasks on the item, and the creator must see the target project", () => {
  it("allowed for the owner on a task they created, moving it to a project they see", async () => {
    const project = await projectIn(workspaceId);
    const item = await taskIn(project, ownerId);
    expect(
      await wireAuthority(creatorOf(ownerId), { targetAction: "task.move_project", actionConfig: { projectId: project } }, item),
    ).toBeNull();
  });

  it("refused without a projectId in the settings", async () => {
    const project = await projectIn(workspaceId);
    const item = await taskIn(project, ownerId);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "task.move_project", actionConfig: {} }, item)).toBe(
      WIRE_CANNOT_MOVE_TO_PROJECT,
    );
  });

  it("refused when the creator sees the target project and may not add tasks to it", async () => {
    const [from, to] = [await projectIn(workspaceId), await projectIn(workspaceId)];
    const reader = await prisma.workspaceRole.create({
      data: { workspaceId, name: "No new tasks", capabilities: { view_projects: "workspace", edit_tasks: "workspace" } },
    });
    await prisma.workspaceMember.updateMany({ where: { workspaceId, userId: editorId }, data: { roleId: reader.id } });
    expect(
      await wireAuthority(
        creatorOf(editorId),
        { targetAction: "task.move_project", actionConfig: { projectId: to } },
        await taskIn(from, ownerId),
      ),
    ).toBe(WIRE_CANNOT_MOVE_TO_PROJECT);
  });

  it("refused when the creator's edit_tasks scope ('own') does not cover the task", async () => {
    const project = await projectIn(workspaceId);
    const item = await taskIn(project, ownerId);
    expect(
      await wireAuthority(creatorOf(editorId), { targetAction: "task.move_project", actionConfig: { projectId: project } }, item),
    ).toBe(WIRE_CANNOT_CHANGE_TASK);
  });

  it("refused when the target project is in another workspace", async () => {
    const foreign = await projectIn(world.a.workspace.id);
    const project = await projectIn(workspaceId);
    const item = await taskIn(project, ownerId);
    expect(
      await wireAuthority(creatorOf(ownerId), { targetAction: "task.move_project", actionConfig: { projectId: foreign } }, item),
    ).toBe(WIRE_NAME_OUTSIDE_WORKSPACE);
  });
});

describe("task.create with no projectId: the event task's project is checked too", () => {
  it("allowed when the creator may create in the event task's project", async () => {
    const project = await projectIn(workspaceId);
    const item = await taskIn(project, ownerId);
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "task.create", actionConfig: { title: "Child" } }, item)).toBeNull();
  });

  it("refused when the event task's project is not one the creator sees", async () => {
    const foreignProject = await projectIn(world.a.workspace.id);
    const item: WireItem = { id: "none", projectId: foreignProject };
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "task.create", actionConfig: { title: "Child" } }, item)).toBe(
      WIRE_CANNOT_CREATE_IN_PROJECT,
    );
  });
});
