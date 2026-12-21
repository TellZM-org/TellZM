/**
 * Approvals of workflow definitions (spec 080, T100, R6, SC-013). Runs against the test database.
 *
 * The elevated step is a project.create_from_template step: the owner (a plain member, no create_projects) cannot do
 * it, so the save elevates it. Admins are the seeded OWNER of the workspace.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { addMember } from "../../../lib/workflow/actions/__tests__/action-fixtures.js";
import { saveWorkflowDefinition } from "../workflow.service.js";
import {
  approve,
  reject,
  runnableDefinition,
  contentHashOf,
} from "../approval.service.js";

type Rule = workflowV2.RuleInput;
type Step = workflowV2.Step;

const sfx = (): string => Math.random().toString(36).slice(2, 9);

function rule(steps: Step[]): Rule {
  return {
    trigger: { type: "task.created", config: {} },
    conditions: { match: "all", items: [] },
    steps,
    layout: {},
    isActive: false,
    runOnWorkflowChanges: false,
  };
}

/** A project-from-template step whose name changes with `label`, so each save is a different definition. */
function elevatedStep(templateId: string, label: string): Step {
  return {
    id: "p1",
    kind: "action",
    type: "project.create_from_template",
    config: { templateId, name: `${label} launch` },
    stopOnError: true,
  };
}

let world: TwoWorkspaceWorld;
let workspaceId: string;
let adminId: string;
let ownerId: string;
let workflowId: string;
let templateId: string;

async function versionOf(id: string): Promise<number> {
  return (await prisma.workflow.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
}

/** Saves the workflow as `actorId`, with one rule of one elevated step labelled `label`. */
async function save(label: string, actorId: string = ownerId) {
  return saveWorkflowDefinition(prisma, {
    workflowId,
    save: { version: await versionOf(workflowId), name: "Launch", rules: [rule([elevatedStep(templateId, label)])] },
    actorId,
  });
}

async function pendingOf(id: string) {
  return prisma.workflowApproval.findFirst({ where: { workflowId: id, status: "PENDING" } });
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.b.workspace.id;
  adminId = world.b.owner.id;
  ownerId = await addMember(workspaceId);

  const template = await prisma.template.create({
    data: { workspaceId, name: `Launch ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
  });
  templateId = template.id;

  const workflow = await prisma.workflow.create({
    data: { workspaceId, name: `approvals-${sfx()}`, createdById: ownerId, ownerId },
  });
  workflowId = workflow.id;
});

describe("T100: a save with elevated steps waits for an admin", () => {
  it("a non-admin owner's elevated step makes a PENDING approval, and nothing runs until it is approved", async () => {
    const result = await save("First");
    expect(result.ok).toBe(true);

    const pending = await pendingOf(workflowId);
    expect(pending).not.toBeNull();
    expect(pending?.status).toBe("PENDING");
    expect(JSON.stringify(pending?.elevatedSteps)).toContain('"stepId":"p1"');

    // Never approved, with elevated steps: the runner gets no definition at all.
    expect(await runnableDefinition(prisma, { id: workflowId, workspaceId, projectId: null, ownerId })).toBeNull();
  });

  it("an admin-owned workflow with an editor who saves elevated steps still needs an approval (borrowed authority)", async () => {
    const adminOwned = await prisma.workflow.create({
      data: { workspaceId, name: `admin-owned-${sfx()}`, createdById: adminId, ownerId: adminId },
    });
    const editor = await addMember(workspaceId);
    const result = await saveWorkflowDefinition(prisma, {
      workflowId: adminOwned.id,
      save: { version: 1, name: "Launch", rules: [rule([elevatedStep(templateId, "Borrowed")])] },
      actorId: editor,
    });
    expect(result.ok).toBe(true);
    const pending = await prisma.workflowApproval.findFirst({ where: { workflowId: adminOwned.id, status: "PENDING" } });
    expect(pending?.requestedById).toBe(editor);
  });

  it("an admin-owned workflow saved by an admin needs no approval", async () => {
    const adminOwned = await prisma.workflow.create({
      data: { workspaceId, name: `admin-own-${sfx()}`, createdById: adminId, ownerId: adminId },
    });
    const result = await saveWorkflowDefinition(prisma, {
      workflowId: adminOwned.id,
      save: { version: 1, name: "Launch", rules: [rule([elevatedStep(templateId, "Admin")])] },
      actorId: adminId,
    });
    expect(result.ok).toBe(true);
    expect(await prisma.workflowApproval.count({ where: { workflowId: adminOwned.id } })).toBe(0);
  });

  it("a save without elevated steps needs no approval and runs", async () => {
    // No action steps at all: nothing can be elevated.
    const plain = rule([]);
    const result = await saveWorkflowDefinition(prisma, {
      workflowId,
      save: { version: await versionOf(workflowId), name: "Plain", rules: [plain] },
      actorId: ownerId,
    });
    expect(result.ok).toBe(true);
    expect(await pendingOf(workflowId)).toBeNull();
    const runnable = await runnableDefinition(prisma, { id: workflowId, workspaceId, projectId: null, ownerId });
    expect(runnable).not.toBeNull();
    // Fail closed (fix round 32d): the first read records the version as approved, with the no-approval reason.
    expect(runnable?.approvalId).not.toBeNull();
    const recorded = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: runnable?.approvalId ?? "" } });
    expect(recorded).toMatchObject({ status: "APPROVED", decidedById: null, reason: "No approval was needed for this version" });
  });
});

describe("approve and reject", () => {
  it("approve makes the pending definition the runnable one; a second decision answers APPROVAL_NOT_PENDING", async () => {
    await save("Approve me");
    const pending = await pendingOf(workflowId);
    if (pending === null) throw new Error("expected a pending approval");

    const decided = await approve(prisma, { approvalId: pending.id, workflowId, adminId });
    expect(decided).toEqual({ ok: true });

    const runnable = await runnableDefinition(prisma, { id: workflowId, workspaceId, projectId: null, ownerId });
    expect(runnable?.approvalId).toBe(pending.id);
    expect(runnable?.contentHash).toBe(pending.contentHash);

    const again = await approve(prisma, { approvalId: pending.id, workflowId, adminId });
    expect(again).toMatchObject({ error: "APPROVAL_NOT_PENDING" });
  });

  it("only an admin may decide: the owner is refused", async () => {
    await save("Owner tries");
    const pending = await pendingOf(workflowId);
    if (pending === null) throw new Error("expected a pending approval");
    const refused = await approve(prisma, { approvalId: pending.id, workflowId, adminId: ownerId });
    expect(refused).toMatchObject({ error: "FORBIDDEN" });
    expect((await prisma.workflowApproval.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("PENDING");
  });

  it("reject records the reason; a never-approved workflow stays off the runner", async () => {
    await save("Reject me");
    const pending = await pendingOf(workflowId);
    if (pending === null) throw new Error("expected a pending approval");

    const refused = await reject(prisma, { approvalId: pending.id, workflowId, adminId, reason: "   " });
    expect(refused).toMatchObject({ error: "VALIDATION" });

    const rejected = await reject(prisma, { approvalId: pending.id, workflowId, adminId, reason: "Too broad" });
    expect(rejected).toEqual({ ok: true });
    const row = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: pending.id } });
    expect(row).toMatchObject({ status: "REJECTED", reason: "Too broad", decidedById: adminId });
    expect(await runnableDefinition(prisma, { id: workflowId, workspaceId, projectId: null, ownerId })).toBeNull();
  });

  it("another workflow's approval id answers NOT_FOUND", async () => {
    await save("Mine");
    const pending = await pendingOf(workflowId);
    if (pending === null) throw new Error("expected a pending approval");
    const other = await prisma.workflow.create({
      data: { workspaceId, name: `other-${sfx()}`, createdById: ownerId, ownerId },
    });
    expect(await approve(prisma, { approvalId: pending.id, workflowId: other.id, adminId })).toMatchObject({
      error: "NOT_FOUND",
    });
  });
});

describe("SC-013: 20 edit and approve cycles never run an unapproved version", () => {
  it("at every point the runnable definition is an approved version or one that needs none", async () => {
    const approvedIds = new Set<string>();

    for (let cycle = 0; cycle < 20; cycle += 1) {
      // Edit: a new definition (its step carries a new name), which waits for an admin.
      const saved = await save(`Cycle ${cycle}`);
      expect(saved.ok).toBe(true);

      // Between the edit and the decision, the runner's definition is an approved version, never the edit.
      const waiting = await runnableDefinition(prisma, { id: workflowId, workspaceId, projectId: null, ownerId });
      if (waiting !== null) {
        expect(waiting.approvalId).not.toBeNull();
        expect(approvedIds.has(waiting.approvalId ?? "")).toBe(true);
        const row = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: waiting.approvalId ?? "" } });
        expect(row.status).toBe("APPROVED");
        // The definition that runs is the approved snapshot: it hashes to the approval's hash.
        expect(contentHashOf(waiting.definition)).toBe(row.contentHash);
        expect(waiting.contentHash).toBe(row.contentHash);
      }

      const pending = await pendingOf(workflowId);
      if (pending === null) throw new Error(`cycle ${cycle}: expected a pending approval`);
      expect(await approve(prisma, { approvalId: pending.id, workflowId, adminId })).toEqual({ ok: true });
      approvedIds.add(pending.id);

      // After the decision the runner runs exactly the approved definition.
      const runnable = await runnableDefinition(prisma, { id: workflowId, workspaceId, projectId: null, ownerId });
      expect(runnable?.approvalId).toBe(pending.id);
      expect(runnable?.contentHash).toBe(pending.contentHash);
    }

    expect(approvedIds.size).toBe(20);
  });
});
