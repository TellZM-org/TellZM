/**
 * The runner and approvals (spec 080, T102, R6). Runs against the test database.
 *
 * - A never-approved elevated workflow does not run and records no run.
 * - An elevated step listed in the approval in force runs with approved authority.
 * - A step the approval does not list, which the owner can no longer do (their rights shrank), fails with the owner's
 *   reason, the other steps run, and ONE new PENDING request is raised for the definition, not one per run.
 * - Every run that starts acting counts once against the month's allowance (T106).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { grantCapability, seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { addMember } from "../actions/__tests__/action-fixtures.js";
import {
  getActionModule,
  registerActionModule,
  unregisterActionModule,
  type ActionModule,
} from "../actions/registry.js";
import { runRule, type RunRuleJob } from "../runner.js";
import {
  getWorkflowDetail,
  saveWorkflowDefinition,
  setRuleState,
  updateWorkflow,
} from "../../../services/workflow/workflow.service.js";
import { approve, reject, runnableDefinition } from "../../../services/workflow/approval.service.js";
import { handleOwnerLeft, notifyOwnerLeft } from "../../../services/workflow/owner-left.service.js";
import { SAVED_HEADER_VALUE } from "../header-secrets.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

const S1_TYPE = "task.set_status";
const S2_TYPE = "task.set_priority";
const SHRUNK_REASON = "The owner no longer holds this right";

/** Steps the fake modules ran, in order. */
let ran: string[] = [];
/** Whether the owner may do each step right now. Changing these is the rights change. */
const rights: Record<string, { value: boolean }> = {
  [S1_TYPE]: { value: true },
  [S2_TYPE]: { value: true },
};

function fakeModule(type: string): ActionModule {
  return {
    type,
    authority: async () =>
      rights[type]?.value === true
        ? { allowed: true }
        : { allowed: false, reason: SHRUNK_REASON, requirement: "edit_tasks", kind: "capability" },
    plan: async () => ({ status: "skipped" }),
    run: async () => {
      ran.push(type);
      return { status: "succeeded" };
    },
  };
}

/** The real modules of the two types, put back after each test. */
const displaced = new Map<string, ActionModule>();

function useFakes(): void {
  for (const type of [S1_TYPE, S2_TYPE]) {
    const real = getActionModule(type);
    if (real !== undefined) displaced.set(type, real);
    unregisterActionModule(type);
    registerActionModule(fakeModule(type));
  }
}

function restoreModules(): void {
  for (const type of [S1_TYPE, S2_TYPE]) {
    unregisterActionModule(type);
    const real = displaced.get(type);
    if (real !== undefined) registerActionModule(real);
  }
  displaced.clear();
}

function action(id: string, type: string, config: Record<string, unknown>): Prisma.InputJsonObject {
  return { id, kind: "action", type, config: config as Prisma.InputJsonObject, stopOnError: false };
}

describe("T102: the runner and approvals", () => {
  let world: TwoWorkspaceWorld;
  let workspaceId: string;
  let adminId: string;
  let taskId: string;
  let projectId: string;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    workspaceId = world.b.workspace.id;
    adminId = world.b.owner.id;
    ran = [];
    rights[S1_TYPE] = { value: true };
    rights[S2_TYPE] = { value: true };
    useFakes();
    const project = await prisma.project.create({
      data: { workspaceId, name: "Approvals project", slug: `appr-${sfx()}` },
    });
    projectId = project.id;
    const task = await prisma.task.create({
      data: { projectId, workspaceId, title: "Approvals task", status: "todo", priority: "MEDIUM", creatorId: adminId },
    });
    taskId = task.id;
  });

  afterEach(() => {
    restoreModules();
  });

  function jobFor(ruleId: string): RunRuleJob {
    const eventId = `evt-${sfx()}`;
    return {
      ruleId,
      eventId,
      event: {
        eventId,
        type: "task.created",
        workspaceId,
        projectId,
        actorId: adminId,
        item: { kind: "task", id: taskId },
        data: {},
      },
    };
  }

  /** A workflow with one active rule of the given steps, owned by `ownerId`. */
  async function workflowWithRule(ownerId: string, steps: Prisma.InputJsonObject[]) {
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `runner-${sfx()}`, createdById: ownerId, ownerId },
    });
    const rule = await prisma.workflowRule.create({
      data: {
        workflowId: workflow.id,
        trigger: { type: "task.created", config: {} },
        triggerType: "task.created",
        conditions: { match: "all", items: [] },
        steps,
        layout: {},
        isActive: true,
        runOnWorkflowChanges: false,
        schemaVersion: 2,
      },
    });
    return { workflowId: workflow.id, ruleId: rule.id };
  }

  it("a never-approved elevated workflow does not run and records no run", async () => {
    // A plain member owns the workflow; they cannot create projects from a template, so the save elevates the step.
    const owner = await addMember(workspaceId);
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `elevated-${sfx()}`, createdById: owner, ownerId: owner },
    });
    const template = await prisma.template.create({
      data: { workspaceId, name: `T ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
    });
    const saved = await saveWorkflowDefinition(prisma, {
      workflowId: workflow.id,
      save: {
        version: 1,
        name: "Elevated",
        rules: [
          {
            trigger: { type: "task.created", config: {} },
            conditions: { match: "all", items: [] },
            steps: [
              {
                id: "p1",
                kind: "action",
                type: "project.create_from_template",
                config: { templateId: template.id, name: "Launch" },
                stopOnError: true,
              },
            ],
            layout: {},
            isActive: true,
            runOnWorkflowChanges: false,
          },
        ],
      },
      actorId: owner,
    });
    expect(saved.ok).toBe(true);
    const rule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: workflow.id } });

    const result = await runRule(prisma, jobFor(rule.id));

    // The result carries the reason the runner gave (endSkipped returns the first argument); no run records it.
    expect(result).toEqual({ skipped: "The workflow waits for an admin's approval" });
    expect(await prisma.workflowRun.count({ where: { ruleId: rule.id } })).toBe(0);
  });

  it("an approved elevated step runs with approved authority; a step the approval does not list fails with the owner's reason", async () => {
    // The owner cannot do step 1 at the start: the first run asks for its approval.
    rights[S1_TYPE] = { value: false };
    const { ruleId, workflowId } = await workflowWithRule(adminId, [
      action("s1", S1_TYPE, { status: "done" }),
      action("s2", S2_TYPE, { priority: "HIGH" }),
    ]);

    // Run 1: step 1 is refused (no approval yet), step 2 runs. One PENDING request for the definition.
    const first = await runRule(prisma, jobFor(ruleId));
    expect(first).toMatchObject({ status: "PARTIAL" });
    expect(ran).toEqual([S2_TYPE]);
    const pending = await prisma.workflowApproval.findFirst({ where: { workflowId, status: "PENDING" } });
    expect(pending).not.toBeNull();
    expect(JSON.stringify(pending?.elevatedSteps)).toContain('"stepId":"s1"');

    // An admin approves it. Step 1 now runs with approved authority.
    if (pending === null) throw new Error("expected a pending approval");
    expect(await approve(prisma, { approvalId: pending.id, workflowId, adminId })).toEqual({ ok: true });
    ran = [];
    const second = await runRule(prisma, jobFor(ruleId));
    expect(second).toMatchObject({ status: "SUCCESS" });
    expect(ran).toEqual([S1_TYPE, S2_TYPE]);

    // The owner's rights shrink for step 2, which the approval never listed. Step 2 fails with the owner's reason,
    // step 1 still runs, and the one new request is raised.
    rights[S2_TYPE] = { value: false };
    ran = [];
    const third = await runRule(prisma, jobFor(ruleId));
    expect(third).toMatchObject({ status: "PARTIAL" });
    expect(ran).toEqual([S1_TYPE]);
    const runId = (third as { runId: string }).runId;
    const stored = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(JSON.stringify(stored.steps)).toContain(SHRUNK_REASON);

    // Another run, and still one PENDING request for this definition (not one per run).
    const fourth = await runRule(prisma, jobFor(ruleId));
    expect(fourth).toMatchObject({ status: "PARTIAL" });
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "PENDING" } })).toBe(1);
    // One decision by the admin. The run-1 row that records the version as needing no decision (ruling c) is also
    // APPROVED, with no decider; the admin's decision is the only one with a decider.
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "APPROVED", decidedById: adminId } })).toBe(1);
    expect(
      await prisma.workflowApproval.count({
        where: { workflowId, status: "APPROVED", decidedById: null, reason: "No approval was needed for this version" },
      }),
    ).toBe(1);
  });

  it("a refused step with no earlier approval fails only that step: the version keeps running, one request is raised (ruling c)", async () => {
    // No approval row exists for this definition: it ran because it needed no decision.
    rights[S1_TYPE] = { value: false };
    const { ruleId, workflowId } = await workflowWithRule(adminId, [
      action("s1", S1_TYPE, { status: "done" }),
      action("s2", S2_TYPE, { priority: "HIGH" }),
    ]);

    // Run 1: step 1 is refused, step 2 runs, and the request is raised.
    const first = await runRule(prisma, jobFor(ruleId));
    expect(first).toMatchObject({ status: "PARTIAL" });
    expect(ran).toEqual([S2_TYPE]);
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "PENDING" } })).toBe(1);

    // Run 2: the same definition still runs (its recorded row keeps it runnable), step 2 runs, and no second request.
    ran = [];
    const second = await runRule(prisma, jobFor(ruleId));
    expect(second).toMatchObject({ status: "PARTIAL" });
    expect(ran).toEqual([S2_TYPE]);
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "PENDING" } })).toBe(1);
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "APPROVED" } })).toBe(1);
  });

  it("a save that needs a decision keeps the version it replaces running until the decision (ruling b)", async () => {
    // The version the workflow starts with needed no decision, so it has no approval row.
    const owner = await addMember(workspaceId);
    const { workflowId } = await workflowWithRule(owner, [action("s2", S2_TYPE, { priority: "HIGH" })]);
    const template = await prisma.template.create({
      data: { workspaceId, name: `T ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
    });
    const scope = { id: workflowId, workspaceId, projectId: null, ownerId: owner };
    expect(await prisma.workflowApproval.count({ where: { workflowId } })).toBe(0);

    // A save that adds a step the owner cannot run: it needs a decision, and the version it replaces is recorded.
    const saved = await saveWorkflowDefinition(prisma, {
      workflowId,
      save: {
        version: 1,
        name: "Changed",
        rules: [
          {
            trigger: { type: "task.created", config: {} },
            conditions: { match: "all", items: [] },
            steps: [
              {
                id: "p1",
                kind: "action",
                type: "project.create_from_template",
                config: { templateId: template.id, name: "Launch" },
                stopOnError: true,
              },
            ],
            layout: {},
            isActive: true,
            runOnWorkflowChanges: false,
          },
        ],
      },
      actorId: owner,
    });
    expect(saved.ok).toBe(true);
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "PENDING" } })).toBe(1);
    expect(
      await prisma.workflowApproval.count({
        where: { workflowId, status: "APPROVED", reason: "No approval was needed for this version" },
      }),
    ).toBe(1);

    // While the change waits, the replaced version (s2 only) is what runs; the changed one does not.
    const waiting = await runnableDefinition(prisma, scope);
    expect(waiting).not.toBeNull();
    expect(waiting?.approvalId).not.toBeNull();
    expect(JSON.stringify(waiting?.definition.rules)).toContain(S2_TYPE);
    expect(JSON.stringify(waiting?.definition.rules)).not.toContain("project.create_from_template");

    // Once an admin approves the change, the changed version runs.
    const pending = await prisma.workflowApproval.findFirstOrThrow({ where: { workflowId, status: "PENDING" } });
    expect(await approve(prisma, { approvalId: pending.id, workflowId, adminId })).toEqual({ ok: true });
    const after = await runnableDefinition(prisma, scope);
    expect(JSON.stringify(after?.definition.rules)).toContain("project.create_from_template");
  });

  // ─── Fail closed (fix round 32d) ───────────────────────────────

  function elevatedRule(templateId: string): Record<string, unknown> {
    return {
      trigger: { type: "task.created", config: {} },
      conditions: { match: "all", items: [] },
      steps: [
        { id: "p1", kind: "action", type: "project.create_from_template", config: { templateId, name: "Launch" }, stopOnError: true },
      ],
      layout: {},
      isActive: true,
      runOnWorkflowChanges: false,
    };
  }

  function plainRule(): Record<string, unknown> {
    return {
      trigger: { type: "task.created", config: {} },
      conditions: { match: "all", items: [] },
      steps: [],
      layout: {},
      isActive: true,
      runOnWorkflowChanges: false,
    };
  }

  /** The rule rows of a workflow in order, so a test can name each by its place. */
  async function ruleIdsOf(workflowId: string): Promise<string[]> {
    const rows = await prisma.workflowRule.findMany({ where: { workflowId }, orderBy: { sortOrder: "asc" } });
    return rows.map((row) => row.id);
  }

  it("fail closed: a version no approval row has yet raises its request and does not run (item 1)", async () => {
    const owner = await addMember(workspaceId);
    const template = await prisma.template.create({
      data: { workspaceId, name: `T ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
    });
    // The rule is stored directly, so no save recorded an approval row for it.
    const { workflowId, ruleId } = await workflowWithRule(owner, [
      { id: "p1", kind: "action", type: "project.create_from_template", config: { templateId: template.id, name: "Launch" }, stopOnError: true },
    ]);

    const result = await runRule(prisma, jobFor(ruleId));

    expect(result).toMatchObject({ skipped: expect.any(String) });
    expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "PENDING" } })).toBe(1);
  });

  it("C1: an unrelated switch while a change waits does not run the editor's elevated step (item 1, item 2)", async () => {
    const editor = await addMember(workspaceId);
    // Switching a rule needs manage_workflows (a plain member lacks it): the editor is granted it.
    await grantCapability(workspaceId, editor, "manage_workflows");
    const template = await prisma.template.create({
      data: { workspaceId, name: `T ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
    });
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `c1-${sfx()}`, createdById: editor, ownerId: editor },
    });
    const saved = await saveWorkflowDefinition(prisma, {
      workflowId: workflow.id,
      save: { version: 1, name: "C1", rules: [elevatedRule(template.id), plainRule()] },
      actorId: editor,
    });
    expect(saved.ok).toBe(true);
    const [elevatedId, plainId] = await ruleIdsOf(workflow.id);
    if (elevatedId === undefined || plainId === undefined) throw new Error("expected two rules");
    expect(await prisma.workflowApproval.count({ where: { workflowId: workflow.id, status: "PENDING" } })).toBe(1);

    // The editor switches the unrelated rule off: the definition changes, and the switch is reviewed with the editor as saver.
    expect(await setRuleState(prisma, workflow.id, plainId, editor, false)).toMatchObject({ data: { isActive: false } });

    const result = await runRule(prisma, jobFor(elevatedId));
    expect(result).toMatchObject({ skipped: expect.any(String) });
    expect(await prisma.workflowRun.count({ where: { ruleId: elevatedId } })).toBe(0);
  });

  it("C2: a rejected definition handed to the owner does not run after an editor switches its rules back on (item 2)", async () => {
    const editor = await addMember(workspaceId);
    const otherEditor = await addMember(workspaceId);
    // Switching a rule needs manage_workflows: the other editor is granted it (the first editor only saves).
    await grantCapability(workspaceId, otherEditor, "manage_workflows");
    const template = await prisma.template.create({
      data: { workspaceId, name: `T ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
    });
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `c2-${sfx()}`, createdById: editor, ownerId: editor },
    });
    await saveWorkflowDefinition(prisma, {
      workflowId: workflow.id,
      save: { version: 1, name: "C2", rules: [elevatedRule(template.id)] },
      actorId: editor,
    });
    const pending = await prisma.workflowApproval.findFirstOrThrow({ where: { workflowId: workflow.id, status: "PENDING" } });
    expect(await reject(prisma, { approvalId: pending.id, workflowId: workflow.id, adminId, reason: "No" })).toEqual({ ok: true });

    // The editor leaves: the workflow goes to the workspace owner and its rules are paused.
    const notices = await prisma.$transaction((tx) => handleOwnerLeft(tx, { workspaceId, userId: editor, reason: "deactivated" }));
    await notifyOwnerLeft(prisma, notices);
    const handed = await prisma.workflow.findUniqueOrThrow({ where: { id: workflow.id } });
    expect(handed.ownerId).toBe(adminId);

    // Another editor switches the rule off and back on. The switch-on is reviewed: nothing runs until an admin decides.
    const [ruleId] = await ruleIdsOf(workflow.id);
    if (ruleId === undefined) throw new Error("expected a rule");
    expect(await setRuleState(prisma, workflow.id, ruleId, otherEditor, false)).toMatchObject({ data: { isActive: false } });
    expect(await setRuleState(prisma, workflow.id, ruleId, otherEditor, true)).toMatchObject({ data: { isActive: true } });

    const result = await runRule(prisma, jobFor(ruleId));
    expect(result).toMatchObject({ skipped: expect.any(String) });
    expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
  });

  it("an owner change does not fall back to a version approved for the previous owner (item 4)", async () => {
    const editor = await addMember(workspaceId);
    const newOwner = await addMember(workspaceId);
    const template = await prisma.template.create({
      data: { workspaceId, name: `T ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
    });
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `own-${sfx()}`, createdById: editor, ownerId: editor },
    });
    await saveWorkflowDefinition(prisma, {
      workflowId: workflow.id,
      save: { version: 1, name: "Owned", rules: [elevatedRule(template.id)] },
      actorId: editor,
    });
    const pending = await prisma.workflowApproval.findFirstOrThrow({ where: { workflowId: workflow.id, status: "PENDING" } });
    expect(await approve(prisma, { approvalId: pending.id, workflowId: workflow.id, adminId })).toEqual({ ok: true });
    const [ruleId] = await ruleIdsOf(workflow.id);
    if (ruleId === undefined) throw new Error("expected a rule");
    // The approved version runs (the step's own outcome does not matter here: a run was started).
    expect(await runRule(prisma, jobFor(ruleId))).toHaveProperty("runId");

    // The admin hands the workflow to a plain member: the new owner's review is pending, and nothing runs.
    const handed = await updateWorkflow(prisma, workflow.id, adminId, { ownerId: newOwner });
    expect(handed).not.toHaveProperty("error");
    const result = await runRule(prisma, jobFor(ruleId));
    expect(result).toMatchObject({ skipped: expect.any(String) });
    expect(await prisma.workflowApproval.count({ where: { workflowId: workflow.id, status: "PENDING" } })).toBe(1);
  });

  it("a request made after a rights change keeps the steps an earlier approval covered (item 5)", async () => {
    rights[S1_TYPE] = { value: false };
    const { ruleId, workflowId } = await workflowWithRule(adminId, [
      action("s1", S1_TYPE, { status: "done" }),
      action("s2", S2_TYPE, { priority: "HIGH" }),
    ]);
    await runRule(prisma, jobFor(ruleId));
    const first = await prisma.workflowApproval.findFirstOrThrow({ where: { workflowId, status: "PENDING" } });
    expect(await approve(prisma, { approvalId: first.id, workflowId, adminId })).toEqual({ ok: true });

    // The owner loses step 2: the new request must still cover step 1, which was approved.
    rights[S2_TYPE] = { value: false };
    await runRule(prisma, jobFor(ruleId));
    const second = await prisma.workflowApproval.findFirstOrThrow({ where: { workflowId, status: "PENDING" } });
    expect(await approve(prisma, { approvalId: second.id, workflowId, adminId })).toEqual({ ok: true });

    // The second request covers both steps: step 1 (approved earlier) still runs with its own right gone, and step 2,
    // approved now, runs too. Nothing was refused.
    ran = [];
    await runRule(prisma, jobFor(ruleId));
    expect(ran).toEqual([S1_TYPE, S2_TYPE]);
  });

  it("a pending invitee cannot be made the owner of a workflow (item 6)", async () => {
    const invitee = await addMember(workspaceId);
    await prisma.workspaceMember.updateMany({
      where: { workspaceId, userId: invitee },
      data: { inviteTokenHash: "pending-invite-hash" },
    });
    const { workflowId } = await workflowWithRule(adminId, [action("s2", S2_TYPE, { priority: "HIGH" })]);

    const result = await updateWorkflow(prisma, workflowId, adminId, { ownerId: invitee });

    expect(result).toMatchObject({ error: "VALIDATION" });
    expect(await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } })).toMatchObject({ ownerId: adminId });
  });

  it("a rule switched off does not run the steps of a version that has it on (item 8)", async () => {
    const { ruleId, workflowId } = await workflowWithRule(adminId, [action("s2", S2_TYPE, { priority: "HIGH" })]);
    expect(await setRuleState(prisma, workflowId, ruleId, adminId, false)).toMatchObject({ data: { isActive: false } });

    ran = [];
    const result = await runRule(prisma, jobFor(ruleId));

    expect(result).toMatchObject({ skipped: expect.any(String) });
    expect(ran).toEqual([]);
  });

  it("the detail of a workflow with an http.request step shows masked header values (item 10)", async () => {
    const { workflowId } = await workflowWithRule(adminId, [
      {
        id: "h1",
        kind: "action",
        type: "http.request",
        config: { method: "GET", url: "https://example.com/hook", headers: [{ name: "Authorization", value: "Bearer secret-token" }] },
        stopOnError: true,
      },
    ]);

    const detail = await getWorkflowDetail(prisma, workflowId, adminId);

    const text = JSON.stringify(detail);
    expect(text).not.toContain("secret-token");
    // The placeholder is there only if the step parsed: a detail that dropped the rule would fail this too.
    expect(text).toContain(SAVED_HEADER_VALUE);
  });

  it("each run that starts acting counts once against the month's workflow runs (T106)", async () => {
    const { ruleId } = await workflowWithRule(adminId, [action("s2", S2_TYPE, { priority: "HIGH" })]);
    await runRule(prisma, jobFor(ruleId));
    await runRule(prisma, jobFor(ruleId));
    const { companyId } = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { companyId: true },
    });
    const usage = await prisma.workflowUsage.findMany({ where: { companyId } });
    expect(usage.reduce((total, row) => total + row.runs, 0)).toBe(2);
  });
});
