/**
 * The workflow authority service (spec 080, T088, R6, I1-I4). Runs against the test database.
 * Fake authority rules are registered under real catalogue types, so the config parse in
 * analyseDefinition runs against the real schemas. Each test unregisters what it added.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import {
  getActionModule,
  registerActionModule,
  unregisterActionModule,
  type ActionModule,
  type OwnerContext,
} from "../../../lib/workflow/actions/registry.js";
import {
  analyseDefinition,
  approvedStepFor,
  checkStep,
  WIRE_ACTION_UNSUPPORTED,
  WIRE_NAME_OUTSIDE_WORKSPACE,
  WIRE_NO_TASK,
  wireAuthority,
  wireCapabilityRefusal,
} from "../authority.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** A module whose authority allows only the user ids in `allowed`. Its run is never called here. */
function gatedModule(
  type: string,
  allowed: string[],
  reason = "The owner cannot do this",
  kind: "capability" | "boundary" = "capability",
): ActionModule {
  return {
    type,
    authority: async (owner: OwnerContext) =>
      allowed.includes(owner.ownerId)
        ? { allowed: true }
        : { allowed: false, reason, requirement: "edit_tasks", kind },
    plan: async () => ({ status: "skipped" }),
    run: async () => ({ status: "succeeded" }),
  };
}

const registered: string[] = [];

function register(module: ActionModule): void {
  if (getActionModule(module.type) !== undefined) unregisterActionModule(module.type);
  registerActionModule(module);
  registered.push(module.type);
}

function step(id: string, config: Record<string, unknown> = { status: "done" }): workflowV2.ActionStep {
  return { id, kind: "action", type: "task.set_status", config, stopOnError: false };
}

describe("T088: the workflow authority service", () => {
  let world: TwoWorkspaceWorld;
  let workspaceId: string;
  let ownerId: string;
  let saverId: string;
  let workflowId: string;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    workspaceId = world.b.workspace.id;
    ownerId = world.b.owner.id;
    // A plain MEMBER of workspace B who is not the owner: the person who saves a definition someone else owns.
    const saver = await prisma.user.create({
      data: { clerkId: `saver_${sfx()}`, email: `saver-${sfx()}@local`, name: "Saver" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: saver.id, role: "MEMBER", isActive: true },
    });
    saverId = saver.id;
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `Authority ${sfx()}`, createdById: ownerId, ownerId },
    });
    workflowId = workflow.id;
  });

  afterEach(() => {
    for (const type of registered.splice(0)) unregisterActionModule(type);
  });

  describe("analyseDefinition (I1)", () => {
    it("a step the owner can do is neither elevated nor a boundary", async () => {
      register(gatedModule("task.set_status", [ownerId]));
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [step("s1")] }] },
      );
      expect(analysis).toEqual({ elevated: [], boundary: [] });
    });

    it("a capability refusal makes the step elevated, with the owner's reason", async () => {
      register(gatedModule("task.set_status", [], "Edit rights are missing"));
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [step("s1")] }] },
      );
      expect(analysis.elevated).toEqual([
        { ruleId: "r1", stepId: "s1", actionType: "task.set_status", reason: "Edit rights are missing" },
      ]);
      expect(analysis.boundary).toEqual([]);
    });

    it("a boundary refusal is listed apart from the elevated steps, and no approval can lift it", async () => {
      register(gatedModule("task.set_status", [], "The target is not in this workspace", "boundary"));
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [step("s1")] }] },
      );
      expect(analysis.elevated).toEqual([]);
      expect(analysis.boundary).toEqual([
        { ruleId: "r1", stepId: "s1", actionType: "task.set_status", reason: "The target is not in this workspace" },
      ]);
    });

    it("walks the steps inside both arms of a branch", async () => {
      register(gatedModule("task.set_status", []));
      const branch: workflowV2.BranchStep = {
        id: "b1",
        kind: "branch",
        conditions: { match: "all", items: [] },
        then: [step("inThen")],
        else: [step("inElse")],
      };
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [branch] }] },
      );
      expect(analysis.elevated.map((entry) => entry.stepId).sort()).toEqual(["inElse", "inThen"]);
    });

    it("a step the saver cannot do is elevated even when the owner can do it (borrowed authority)", async () => {
      register(gatedModule("task.set_status", [ownerId]));
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [step("s1")] }] },
        saverId,
      );
      expect(analysis.elevated).toHaveLength(1);
      expect(analysis.elevated[0]).toMatchObject({ stepId: "s1" });
    });

    it("a boundary refusal from the saver is a boundary, and what the owner lacks still needs the decision", async () => {
      register({
        ...gatedModule("task.set_status", [], "owner lacks it"),
        authority: async (owner: OwnerContext) =>
          owner.ownerId === ownerId
            ? { allowed: false, reason: "owner lacks it", requirement: "edit_tasks", kind: "capability" }
            : { allowed: false, reason: "saver has no access", requirement: "edit_tasks", kind: "boundary" },
      });
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [step("s1")] }] },
        saverId,
      );
      expect(analysis.elevated).toMatchObject([{ stepId: "s1", reason: "owner lacks it" }]);
      expect(analysis.boundary).toMatchObject([{ stepId: "s1", reason: "saver has no access" }]);
    });

    it("the saver is not checked when they are the owner", async () => {
      register(gatedModule("task.set_status", [ownerId]));
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [step("s1")] }] },
        ownerId,
      );
      expect(analysis).toEqual({ elevated: [], boundary: [] });
    });

    it("a step with no registered module is not elevated (it fails at run time as unavailable)", async () => {
      const analysis = await analyseDefinition(
        prisma,
        { id: workflowId, workspaceId, ownerId },
        { rules: [{ id: "r1", steps: [step("s1")] }] },
      );
      expect(analysis).toEqual({ elevated: [], boundary: [] });
    });
  });

  describe("wireAuthority (app wires act with the creator's authority, I3)", () => {
    const creator = (): OwnerContext => ({ prisma, ownerId, workspaceId });

    it("default deny: an action with no row is refused for the owner too, before any lookup", async () => {
      const refusal = await wireAuthority(creator(), { targetAction: "http.request", actionConfig: {} }, undefined);
      expect(refusal).toBe(WIRE_ACTION_UNSUPPORTED);
    });

    it("a task action with no item in the event is refused: nothing to check the scope against", async () => {
      const refusal = await wireAuthority(
        creator(),
        { targetAction: "task.set_status", actionConfig: { status: "done" } },
        undefined,
      );
      expect(refusal).toBe(WIRE_NO_TASK);
    });

    it("a legacy id the settings name that is not in the workspace is refused (one lookup, scoped)", async () => {
      const refusal = await wireAuthority(
        creator(),
        { targetAction: "project.create_from_template", actionConfig: { projectTemplateId: `missing-${sfx()}` } },
        undefined,
      );
      expect(refusal).toBe(WIRE_NAME_OUTSIDE_WORKSPACE);
    });

    it("the saver's refusal reads 'You do not hold <capability>' (fix round 24d)", async () => {
      // A MEMBER who holds no create_projects: the saver is told what they hold not, in their own words.
      const member = { prisma, ownerId: saverId, workspaceId };
      expect(await wireCapabilityRefusal(member, "project.create_from_template")).toBe("You do not hold create projects");
      expect(await wireCapabilityRefusal(creator(), "project.create_from_template")).toBeNull();
    });

    it("the creator's run-time refusal keeps the creator's wording", async () => {
      const member = { prisma, ownerId: saverId, workspaceId };
      expect(await wireAuthority(member, { targetAction: "project.create_from_template", actionConfig: {} }, undefined)).toBe(
        "The app's creator does not hold create projects",
      );
    });
  });

  describe("approvedStepFor (T102: the approved path, called directly)", () => {
    const definitionHash = "definition-hash-1";

    async function approve(
      elevatedSteps: unknown,
      options: { status?: string; contentHash?: string } = {},
    ): Promise<string> {
      const status = options.status ?? "APPROVED";
      const row = await prisma.workflowApproval.create({
        data: {
          workflowId,
          contentHash: options.contentHash ?? definitionHash,
          definition: {} as Prisma.InputJsonValue,
          elevatedSteps: elevatedSteps as Prisma.InputJsonValue,
          status,
          requestedById: ownerId,
          decidedById: status === "APPROVED" ? world.b.owner.id : null,
          decidedAt: status === "APPROVED" ? new Date() : null,
        },
      });
      return row.id;
    }

    const entry = (stepId: string, ruleId = "r1", actionType = "task.set_status") => ({
      ruleId,
      stepId,
      actionType,
      reason: "No rights",
    });
    const lookup = (overrides: Partial<{ stepId: string; ruleId: string; actionType: string; definitionHash: string }> = {}) => ({
      workflowId,
      ruleId: "r1",
      stepId: "s1",
      actionType: "task.set_status",
      definitionHash,
      ...overrides,
    });

    it("returns the approval when the latest APPROVED approval lists this step, action and definition", async () => {
      const approvalId = await approve([entry("s1")]);
      expect(await approvedStepFor(prisma, lookup())).toBe(approvalId);
    });

    it("null when the approval was made for another definition (content hash)", async () => {
      await approve([entry("s1")], { contentHash: "another-definition" });
      expect(await approvedStepFor(prisma, lookup())).toBeNull();
    });

    it("null when the stored elevated step has another action type", async () => {
      await approve([entry("s1", "r1", "task.set_priority")]);
      expect(await approvedStepFor(prisma, lookup())).toBeNull();
    });

    it("null when the approval lists a different step", async () => {
      await approve([entry("other")]);
      expect(await approvedStepFor(prisma, lookup())).toBeNull();
    });

    it("null when the approval lists the step of another rule with the same step id", async () => {
      await approve([entry("s1", "other-rule")]);
      expect(await approvedStepFor(prisma, lookup())).toBeNull();
    });

    it("null when only a PENDING approval lists the step", async () => {
      await approve([entry("s1")], { status: "PENDING" });
      expect(await approvedStepFor(prisma, lookup())).toBeNull();
    });

    it("null when the approval's elevated steps do not parse", async () => {
      await approve({ not: "a list" });
      expect(await approvedStepFor(prisma, lookup())).toBeNull();
    });
  });

  describe("checkStep (T102: approved authority on)", () => {
    const module = (allowed: string[]) => gatedModule("task.set_status", allowed, "No rights");
    const owner = (): OwnerContext => ({ prisma, ownerId, workspaceId });

    it("allowed when the owner's authority allows the step", async () => {
      const result = await checkStep(prisma, {
        workflowId,
        ruleId: "r1",
        owner: owner(),
        stepId: "s1",
        actionType: "task.set_status",
        module: module([ownerId]),
        config: { status: "done" },
      });
      expect(result).toEqual({ kind: "allowed" });
    });

    it("refused with the owner's reason", async () => {
      const result = await checkStep(prisma, {
        workflowId,
        ruleId: "r1",
        owner: owner(),
        stepId: "s1",
        actionType: "task.set_status",
        module: module([]),
        config: { status: "done" },
      });
      expect(result).toEqual({ kind: "refused", reason: "No rights", refusal: "capability" });
    });

    it("an approval that lists the step does not lift a boundary: the project stays closed (spec 086)", async () => {
      await prisma.workflowApproval.create({
        data: {
          workflowId,
          contentHash: "definition-hash-3",
          definition: {} as Prisma.InputJsonValue,
          elevatedSteps: [{ ruleId: "r1", stepId: "s1", actionType: "task.set_status", reason: "Closed" }],
          status: "APPROVED",
          requestedById: ownerId,
          decidedById: world.b.owner.id,
          decidedAt: new Date(),
        },
      });
      const result = await checkStep(prisma, {
        workflowId,
        ruleId: "r1",
        owner: owner(),
        stepId: "s1",
        actionType: "task.set_status",
        definitionHash: "definition-hash-3",
        module: gatedModule("task.set_status", [], "Closed", "boundary"),
        config: { status: "done" },
      });
      expect(result).toEqual({ kind: "refused", reason: "Closed", refusal: "boundary" });
    });

    it("approved when an APPROVED approval with the matching hash lists the step (T102)", async () => {
      const row = await prisma.workflowApproval.create({
        data: {
          workflowId,
          contentHash: "definition-hash-2",
          definition: {} as Prisma.InputJsonValue,
          elevatedSteps: [{ ruleId: "r1", stepId: "s1", actionType: "task.set_status", reason: "No rights" }],
          status: "APPROVED",
          requestedById: ownerId,
          decidedById: world.b.owner.id,
          decidedAt: new Date(),
        },
      });
      const result = await checkStep(prisma, {
        workflowId,
        ruleId: "r1",
        owner: owner(),
        stepId: "s1",
        actionType: "task.set_status",
        definitionHash: "definition-hash-2",
        module: module([]),
        config: { status: "done" },
      });
      expect(result).toEqual({ kind: "approved", approvalId: row.id });
    });

    it("refused when the approval in force does not list this step (the rights shrank for another step)", async () => {
      await prisma.workflowApproval.create({
        data: {
          workflowId,
          contentHash: "definition-hash-3",
          definition: {} as Prisma.InputJsonValue,
          elevatedSteps: [{ ruleId: "r1", stepId: "other", actionType: "task.set_status", reason: "No rights" }],
          status: "APPROVED",
          requestedById: ownerId,
          decidedById: world.b.owner.id,
          decidedAt: new Date(),
        },
      });
      const result = await checkStep(prisma, {
        workflowId,
        ruleId: "r1",
        owner: owner(),
        stepId: "s1",
        actionType: "task.set_status",
        definitionHash: "definition-hash-3",
        module: module([]),
        config: { status: "done" },
      });
      expect(result).toEqual({ kind: "refused", reason: "No rights", refusal: "capability" });
    });
  });
});
