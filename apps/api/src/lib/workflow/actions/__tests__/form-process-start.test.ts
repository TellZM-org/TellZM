/**
 * form_process.start (spec 080, T084): the start is the engine's own trigger, so the instance has its first
 * step active and its deadline set. A template of another workspace is refused and starts nothing; a dry run
 * names the process and writes nothing. Runs against the test database, on the sample fixture the engine
 * acceptance tests use.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { loadProcessFixture, seedProcessFixture, type ProcessSeedResult } from "../../../../__tests__/fixtures/process-template.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { formProcessStart } from "../form-process-start.js";
import { contextIn, eventFor, seedRunIn, type RunIn } from "./create-actions-fixtures.js";

let seeded: ProcessSeedResult;
let world: TwoWorkspaceWorld;
let run: RunIn;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seeded = await seedProcessFixture(prisma);
  // The sample fixture's owner has no workspace role, and capabilities come only from a role (spec 035
  // backfilled one for every real member). Give the owner one that can start processes.
  const role = await prisma.workspaceRole.create({
    data: { workspaceId: seeded.workspaceId, name: `Process starter ${Math.random().toString(36).slice(2, 9)}`, capabilities: { trigger_processes: "workspace" } },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: seeded.workspaceId, userId: seeded.userId } },
    data: { roleId: role.id },
  });
  run = await seedRunIn(seeded.workspaceId, seeded.userId);
});

/** The values a person would type on the sample trigger form (every required field filled). */
function triggerValues(): Record<string, string> {
  return {
    activity_name: "Holiday Promo",
    department_owner: "ecommerce_lead",
    account: "B2C",
    request_date: "2026-04-26",
    activity_objective: "Drive seasonal traffic",
    channel: "WhatsApp",
    activity_type: "Promo",
    communication_type: "Broadcast",
    template_category: "Seasonal",
    trigger: "manual",
    target_outcomes: "10% lift",
    start_date: "2026-05-01",
    end_date: "2026-05-15",
  };
}

function startCtx(templateId: string, workspaceId: string, ownerId: string) {
  return contextIn(
    run,
    workspaceId,
    ownerId,
    { templateId, values: triggerValues() },
    { event: eventFor(workspaceId, ownerId, { kind: "none", id: null }) },
  );
}

async function instanceCount(): Promise<number> {
  return prisma.formProcessInstance.count();
}

describe("form_process.start", () => {
  it("starts the process: the first steps are active, the deadline is set, and the owner triggered it", async () => {
    const result = await formProcessStart.run(startCtx(seeded.templateId, seeded.workspaceId, seeded.userId));

    expect(result.status).toBe("succeeded");
    const instanceId = String(result.status === "succeeded" ? result.outputs?.["instanceId"] : "");
    const instance = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } });
    expect(instance.status).toBe("ACTIVE");
    expect(instance.activeNodeRefs).toHaveLength(2);
    expect(instance.activeNodeRefs).toEqual(expect.arrayContaining(["stage_2_audience", "stage_3_design"]));
    expect(instance.slaDeadline).not.toBeNull();
    expect(instance.triggeredById).toBe(seeded.userId);
    expect(loadProcessFixture().template.slaHours).toBeGreaterThan(0);
  });

  it("refuses a template of another workspace, and starts nothing", async () => {
    const before = await instanceCount();
    const otherRun = await seedRunIn(world.b.workspace.id, world.b.owner.id);
    const ctx = contextIn(
      otherRun,
      world.b.workspace.id,
      world.b.owner.id,
      { templateId: seeded.templateId, values: triggerValues() },
      { event: eventFor(world.b.workspace.id, world.b.owner.id, { kind: "none", id: null }) },
    );

    const result = await formProcessStart.run(ctx);

    expect(result).toMatchObject({ status: "failed", plainReason: "That process template is not in this workspace" });
    expect(await instanceCount()).toBe(before);
  });

  it("a dry run names the process and starts nothing", async () => {
    const before = await instanceCount();

    const result = await formProcessStart.plan(startCtx(seeded.templateId, seeded.workspaceId, seeded.userId));

    expect(result).toMatchObject({
      status: "succeeded",
      details: { dryRun: true, plan: `Would start process ${loadProcessFixture().template.name}` },
    });
    expect(await instanceCount()).toBe(before);
  });

  it("authority refuses a template that is not in the owner's workspace", async () => {
    const decision = await formProcessStart.authority(
      { prisma, ownerId: seeded.userId, workspaceId: world.b.workspace.id },
      { templateId: seeded.templateId },
    );

    expect(decision.allowed).toBe(false);
  });
});
