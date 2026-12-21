/**
 * The save's authority check (spec 080, I1, T100). `saveWorkflowDefinition` checks each action step against the
 * owner and the person saving. A capability one of them lacks makes the step elevated: the save goes through and
 * a PENDING approval waits for an admin. A boundary (a template in another workspace) is refused for everyone.
 * Runs against the test database.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, grantCapability, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { addMember } from "../../../lib/workflow/actions/__tests__/action-fixtures.js";
import { getCapabilityScope } from "../../permission-resolver.service.js";
import { saveWorkflowDefinition } from "../workflow.service.js";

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

/** A project-from-template step; `templateId` is the template the step creates the project from. */
function createFromTemplate(templateId: string): Step {
  return {
    id: "p1",
    kind: "action",
    type: "project.create_from_template",
    config: { templateId, name: "{{task.title}} launch" },
    stopOnError: true,
  };
}

const SAVE_CAPABILITY_REASON = "This step needs rights the workflow's owner (or you) do not have";

let world: TwoWorkspaceWorld;
let workspaceId: string;
let adminId: string;
let workflowId: string;
let templateInB: string;
let templateInA: string;
let editorId: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.b.workspace.id;
  adminId = world.b.owner.id;

  // A member granted manage_workflows (the editor), who has no create_projects.
  editorId = await addMember(workspaceId);
  await grantCapability(workspaceId, editorId, "manage_workflows");
  expect(await getCapabilityScope(prisma, editorId, workspaceId, "create_projects")).toBe("none");

  const workflow = await prisma.workflow.create({
    data: { workspaceId, name: `save-auth-${sfx()}`, createdById: adminId, ownerId: adminId },
  });
  workflowId = workflow.id;

  const inB = await prisma.template.create({
    data: { workspaceId, name: `Launch ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
  });
  templateInB = inB.id;
  const inA = await prisma.template.create({
    data: { workspaceId: world.a.workspace.id, name: `Other ${sfx()}`, structure: { sections: [] } as Prisma.InputJsonValue },
  });
  templateInA = inA.id;
});

describe("I1: the save checks each action step against the owner and the saver", () => {
  it("an editor without create_projects may save a project.create_from_template step; it waits for an admin (T100)", async () => {
    const result = await saveWorkflowDefinition(prisma, {
      workflowId,
      save: { version: 1, name: "Launch", rules: [rule([createFromTemplate(templateInB)])] },
      actorId: editorId,
    });

    // A capability refusal no longer refuses the save: the step is elevated and a PENDING approval is made.
    expect(result.ok).toBe(true);
    const pending = await prisma.workflowApproval.findMany({ where: { workflowId, status: "PENDING" } });
    expect(pending).toHaveLength(1);
    expect(pending[0]?.requestedById).toBe(editorId);
    expect(JSON.stringify(pending[0]?.elevatedSteps)).toContain('"stepId":"p1"');
  });

  it("the owner, who holds create_projects, can save the same step", async () => {
    const result = await saveWorkflowDefinition(prisma, {
      workflowId,
      save: { version: 1, name: "Launch", rules: [rule([createFromTemplate(templateInB)])] },
      actorId: adminId,
    });

    expect(result.ok).toBe(true);
  });

  it("a boundary refusal (a template of another workspace) refuses the save for everyone, owner included", async () => {
    const byOwner = await saveWorkflowDefinition(prisma, {
      workflowId,
      save: { version: 1, name: "Launch", rules: [rule([createFromTemplate(templateInA)])] },
      actorId: adminId,
    });
    const byEditor = await saveWorkflowDefinition(prisma, {
      workflowId,
      save: { version: 1, name: "Launch", rules: [rule([createFromTemplate(templateInA)])] },
      actorId: editorId,
    });

    for (const result of [byOwner, byEditor]) {
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBe("VALIDATION_ERROR");
      expect(result.details).toMatchObject({ ruleIndex: 0, stepId: "p1" });
      // A boundary is not a capability: the admin-approval wording never appears for it.
      expect(result.message).not.toContain(SAVE_CAPABILITY_REASON);
    }
  });
});
