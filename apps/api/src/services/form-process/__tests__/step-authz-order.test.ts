/**
 * Spec 078 T225 — two authorisation-order / alignment findings in the process
 * surfaces.
 *
 * 1. An external participant (no WorkspaceMember row at all) assigned to one
 *    step of an instance was told the instance's STATUS when calling on
 *    another step: isStrangerToInstance lets them through (they are a step's
 *    assignee), then the `Instance is ${status}` check answered BEFORE
 *    requireStageActor refused them. The step-actor right is now checked
 *    before the state is disclosed — the same order submitStep already
 *    applies to strangers.
 *
 * 2. A checklist run item's assignee whose role holds NO
 *    `act_on_process_stages` could not tick their own item: the route asked
 *    for the capability first (workspaceGuard rights), unlike a process step,
 *    where the assignee may always act (requireStageActor). The capability
 *    right is removed from the route and the service now lets the item's
 *    effective assignee through — everyone else still needs the scoped
 *    capability.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { submitStep, applyAction } from "../engine.service.js";
import { setRunItemStatus } from "../../process-checklist.service.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;
const sfx = (): string => Math.random().toString(36).slice(2, 9);

const STEP_A = "stepA";
const STEP_B = "stepB";

type Fx = { world: TwoWorkspaceWorld; templateId: string; recordId: string };

async function seed(): Promise<Fx> {
  const world = await seedTwoWorkspaces();
  const { a } = world;
  const table = await prisma.baseTable.create({
    data: { workspaceId: a.workspace.id, name: "master", createdById: a.owner.id },
  });
  const record = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: a.owner.id, values: json({}) },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: a.workspace.id,
      slug: `ao-${sfx()}`,
      name: "trigger form",
      tableId: table.id,
      fields: json([]),
      fieldMappings: json({}),
      createdById: a.owner.id,
    },
  });
  const template = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: a.workspace.id,
      name: "process",
      status: "PUBLISHED",
      triggerFormId: form.id,
      triggerFormRef: "trigger",
      masterTableId: table.id,
      slaHours: 168,
      nodes: json([]),
      edges: json([]),
      createdById: a.owner.id,
    },
  });
  return { world, templateId: template.id, recordId: record.id };
}

/** An instance with two active steps: A for the external participant, B for a member. */
async function parallelInstance(
  fx: Fx,
  opts: { externalId: string; bAssignee: string; status?: string },
): Promise<string> {
  const row = await prisma.formProcessInstance.create({
    data: {
      templateId: fx.templateId,
      workspaceId: fx.world.a.workspace.id,
      masterRecordId: fx.recordId,
      triggeredById: fx.world.a.owner.id,
      status: opts.status ?? "ACTIVE",
      activeNodeRefs: json([STEP_A, STEP_B]),
      nodeStates: json([
        { ref: STEP_A, status: "active", assigneeId: opts.externalId, currentRevision: 0, submissions: [] },
        { ref: STEP_B, status: "active", assigneeId: opts.bAssignee, currentRevision: 0, submissions: [] },
      ]),
      completedNodes: json([]),
      transitionLog: json([]),
    },
  });
  return row.id;
}

describe("an external participant learns nothing about the instance's status from another step (T225)", () => {
  let fx: Fx;
  beforeEach(async () => {
    fx = await seed();
  });

  it("calling on a step assigned to someone else answers NOT_FOUND, never the instance status", async () => {
    // The external participant holds no WorkspaceMember row of A at all.
    const external = await prisma.user.create({
      data: { clerkId: `c_ext_${sfx()}`, email: `ext-${sfx()}@local`, name: "External" },
    });
    const id = await parallelInstance(fx, { externalId: external.id, bAssignee: fx.world.a.member.id });
    await prisma.formProcessInstance.update({ where: { id }, data: { status: "COMPLETED" } });

    const submit = await submitStep(prisma, id, STEP_B, external.id, "sub", {});
    expect(submit).toMatchObject({ error: "NOT_FOUND" });

    const action = await applyAction(prisma, id, STEP_B, "request", external.id, {});
    expect(action).toMatchObject({ error: "NOT_FOUND" });
    expect(JSON.stringify(action)).not.toContain("COMPLETED");
  });

  it("control: the external participant still acts on the step assigned to them", async () => {
    const external = await prisma.user.create({
      data: { clerkId: `c_ext_${sfx()}`, email: `ext-${sfx()}@local`, name: "External" },
    });
    const id = await parallelInstance(fx, { externalId: external.id, bAssignee: fx.world.a.member.id });

    // requireStageActor passes; the step's own gates (form submission id) are
    // not what this test exercises — request-actions on an unassigned-form
    // step may refuse for step reasons, but never with NOT_FOUND.
    const action = await applyAction(prisma, id, STEP_A, "request", external.id, {});
    if ("error" in action) {
      expect(action.error).not.toBe("NOT_FOUND");
    }
  });
});

describe("a checklist item's assignee can tick their own item without the capability (T225)", () => {
  let fx: Fx;
  let noRoleIdMember: string;

  beforeEach(async () => {
    fx = await seed();
    // A member whose membership carries NO roleId: capability resolution has
    // nothing to resolve, so they hold no act_on_process_stages at all.
    const m = await prisma.user.create({
      data: { clerkId: `c_norole_${sfx()}`, email: `norole-${sfx()}@local`, name: "No-Role Member" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: fx.world.a.workspace.id, userId: m.id, role: "MEMBER", isActive: true },
    });
    noRoleIdMember = m.id;
  });

  async function runItem(opts: { assignee: string | null }) {
    const { a } = fx.world;
    const template = await prisma.processChecklistTemplate.create({
      data: { workspaceId: a.workspace.id, name: `cl-${sfx()}`, createdById: a.owner.id },
    });
    const item = await prisma.processChecklistItem.create({
      data: { templateId: template.id, title: "step" },
    });
    const run = await prisma.processChecklistRun.create({
      data: { templateId: template.id, workspaceId: a.workspace.id, startedById: a.owner.id },
    });
    const ri = await prisma.processChecklistRunItem.create({
      data: { runId: run.id, itemId: item.id, status: "ready", assigneeId: opts.assignee },
    });
    return ri.id;
  }

  it("the assignee without act_on_process_stages completes their own item", async () => {
    const id = await runItem({ assignee: noRoleIdMember });
    const res = await setRunItemStatus(prisma, {
      runItemId: id,
      actorUserId: noRoleIdMember,
      nextStatus: "completed",
    });
    expect("error" in res, JSON.stringify(res)).toBe(false);
    expect((await prisma.processChecklistRunItem.findUniqueOrThrow({ where: { id } })).status).toBe("completed");
  });

  it("the same member is still refused on an item assigned to someone else", async () => {
    const id = await runItem({ assignee: fx.world.a.member.id });
    const res = await setRunItemStatus(prisma, {
      runItemId: id,
      actorUserId: noRoleIdMember,
      nextStatus: "completed",
    });
    expect(res).toMatchObject({ error: "FORBIDDEN" });
  });
});
