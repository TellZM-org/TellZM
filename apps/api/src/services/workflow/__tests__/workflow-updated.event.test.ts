import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { addMember } from "../../../lib/workflow/actions/__tests__/action-fixtures.js";
import {
  createWorkflow,
  deleteWorkflow,
  duplicateWorkflow,
  saveWorkflowDefinition,
  setRuleState,
  updateWorkflow,
} from "../workflow.service.js";
import { approve } from "../approval.service.js";
import { notifyOwnerLeft, type OwnerLeftNotice } from "../owner-left.service.js";
import { publishWorkflowUpdated } from "../socket-emit.js";

// `workflow:updated` (spec 080, T125): each workflow mutation publishes exactly once, after its commit, with the
// sender's socket left out. The publisher is replaced by a spy; the mutations run for real against the test database.

vi.mock("../socket-emit.js", () => ({ publishWorkflowUpdated: vi.fn() }));

type Rule = workflowV2.RuleInput;
type Step = workflowV2.Step;

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const SENDER = "sock-sender";

function plainRule(): Rule {
  return {
    trigger: { type: "task.created", config: {} },
    conditions: { match: "all", items: [] },
    steps: [],
    layout: {},
    isActive: false,
    runOnWorkflowChanges: false,
  };
}

function elevatedRule(templateId: string, label: string): Rule {
  const step: Step = {
    id: "p1",
    kind: "action",
    type: "project.create_from_template",
    config: { templateId, name: `${label} launch` },
    stopOnError: true,
  };
  return { ...plainRule(), steps: [step] };
}

const spy = vi.mocked(publishWorkflowUpdated);

let world: TwoWorkspaceWorld;
let workspaceId: string;
let adminId: string;
let memberId: string;
let workflowId: string;
let templateId: string;

async function versionOf(id: string): Promise<number> {
  return (await prisma.workflow.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
}

beforeEach(async () => {
  spy.mockReset();
  world = await seedTwoWorkspaces();
  workspaceId = world.b.workspace.id;
  adminId = world.b.owner.id;
  memberId = await addMember(workspaceId);

  const template = await prisma.template.create({
    data: { workspaceId, name: `Launch ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
  });
  templateId = template.id;

  const workflow = await prisma.workflow.create({
    data: { workspaceId, name: `updated-${sfx()}`, createdById: adminId, ownerId: adminId },
  });
  workflowId = workflow.id;
});

describe("workflow:updated is published once per mutation, with the sender left out (T125)", () => {
  it("createWorkflow publishes once for the new workflow", async () => {
    const created = await createWorkflow(prisma, workspaceId, adminId, { name: `New ${sfx()}` }, SENDER);
    expect("error" in created).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, expect.any(String), SENDER);
  });

  it("duplicateWorkflow publishes once for the copy", async () => {
    const copy = await duplicateWorkflow(prisma, workflowId, adminId, {}, SENDER);
    expect("error" in copy).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, expect.any(String), SENDER);
  });

  it("updateWorkflow publishes once when the header changes", async () => {
    const result = await updateWorkflow(prisma, workflowId, adminId, { name: "Renamed" }, SENDER);
    expect("error" in result).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, workflowId, SENDER);
  });

  it("updateWorkflow publishes nothing for an empty patch", async () => {
    await updateWorkflow(prisma, workflowId, adminId, {}, SENDER);
    expect(spy).not.toHaveBeenCalled();
  });

  it("saveWorkflowDefinition publishes once after the save commits", async () => {
    const result = await saveWorkflowDefinition(prisma, {
      workflowId,
      save: { version: await versionOf(workflowId), name: "Saved", rules: [plainRule()] },
      actorId: adminId,
      senderSocketId: SENDER,
    });
    expect("ok" in result && result.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, workflowId, SENDER);
  });

  it("setRuleState publishes once for the rule switch", async () => {
    await saveWorkflowDefinition(prisma, {
      workflowId,
      save: { version: await versionOf(workflowId), name: "Saved", rules: [plainRule()] },
      actorId: adminId,
    });
    spy.mockClear();
    const rule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId }, select: { id: true } });

    const result = await setRuleState(prisma, workflowId, rule.id, adminId, true, SENDER);
    expect("error" in result).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, workflowId, SENDER);
  });

  it("deleteWorkflow publishes once, after the delete", async () => {
    const result = await deleteWorkflow(prisma, workflowId, adminId, SENDER);
    expect("error" in result).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, workflowId, SENDER);
  });

  it("an approve publishes once for the workflow it decides", async () => {
    // A member owns the workflow, so an elevated step waits for an admin (T100).
    const owned = await prisma.workflow.create({
      data: { workspaceId, name: `approve-${sfx()}`, createdById: memberId, ownerId: memberId },
    });
    const saved = await saveWorkflowDefinition(prisma, {
      workflowId: owned.id,
      save: { version: await versionOf(owned.id), name: "Launch", rules: [elevatedRule(templateId, "First")] },
      actorId: memberId,
    });
    expect("ok" in saved && saved.ok).toBe(true);
    const pending = await prisma.workflowApproval.findFirstOrThrow({
      where: { workflowId: owned.id, status: "PENDING" },
      select: { id: true },
    });
    spy.mockClear();

    const decided = await approve(prisma, {
      workflowId: owned.id,
      approvalId: pending.id,
      adminId,
      senderSocketId: SENDER,
    });
    expect("ok" in decided && decided.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, owned.id, SENDER);
  });

  it("an owner who leaves publishes once per workflow handed on or paused (notifyOwnerLeft, after the commit)", async () => {
    const notice: OwnerLeftNotice = {
      workflowId,
      workflowName: "Left behind",
      workspaceId,
      reason: "left",
      newOwnerId: null,
      url: null,
      recipientIds: [],
      leavingUserId: memberId,
    };
    await notifyOwnerLeft(prisma, [notice]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(workspaceId, workflowId);
  });
});
