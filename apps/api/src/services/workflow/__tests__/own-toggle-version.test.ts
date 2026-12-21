/**
 * The version a workflow's own on/off change answers with (delta 15a, point 3). The editor
 * uses it to tell its own switch from a change by someone else: a switch moves the version
 * by exactly one, and the answer says where it landed.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { setRuleState, updateWorkflow } from "../workflow.service.js";
import { seedTwoWorkspaces, grantCapability } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

let world: TwoWorkspaceWorld;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  await grantCapability(world.a.workspace.id, world.a.member.id, "manage_workflows");
});

async function workflowWithRule(isActive: boolean) {
  const wf = await prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: `toggle-${sfx()}`,
      createdById: world.a.member.id,
      ownerId: world.a.member.id,
    },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: wf.id,
      trigger: { type: "task.created", config: {} },
      conditions: { match: "all", items: [] },
      steps: [],
      layout: {},
      isActive,
      schemaVersion: 2,
    },
  });
  return { wf, rule };
}

async function versionOf(workflowId: string): Promise<number> {
  return (await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId }, select: { version: true } })).version;
}

describe("a rule's on/off switch answers with the workflow's new version", () => {
  it("returns the version the switch landed on, one above the version before it", async () => {
    const { wf, rule } = await workflowWithRule(false);
    const before = await versionOf(wf.id);

    const result = await setRuleState(prisma, wf.id, rule.id, world.a.member.id, true);

    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.data.version).toBe(before + 1);
    expect(result.data.version).toBe(await versionOf(wf.id));
  });

  it("returns the version of each switch in turn, so a second switch starts from the first's answer", async () => {
    const { wf, rule } = await workflowWithRule(false);
    const first = await setRuleState(prisma, wf.id, rule.id, world.a.member.id, true);
    const second = await setRuleState(prisma, wf.id, rule.id, world.a.member.id, false);

    if ("error" in first || "error" in second) throw new Error("a switch was refused");
    expect(second.data.version).toBe(first.data.version + 1);
  });
});

describe("a workflow's header switch answers with the workflow's new version", () => {
  it("returns the detail with the version the switch landed on", async () => {
    const { wf } = await workflowWithRule(false);
    const before = await versionOf(wf.id);

    const result = await updateWorkflow(prisma, wf.id, world.a.member.id, { isActive: true });

    if ("error" in result) throw new Error(result.message);
    expect(result.version).toBe(before + 1);
    expect(result.isActive).toBe(true);
  });
});

describe("a workflow with no rules switches on (080 walk D2)", () => {
  it("is not refused as APPROVAL_REQUIRED: it has nothing to approve and nothing to run", async () => {
    const wf = await prisma.workflow.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `empty-${sfx()}`,
        createdById: world.a.owner.id,
        ownerId: world.a.owner.id,
      },
    });

    const result = await updateWorkflow(prisma, wf.id, world.a.owner.id, { isActive: true });

    if ("error" in result) throw new Error(`${result.error}: ${result.message}`);
    expect(result.isActive).toBe(true);
  });
});
