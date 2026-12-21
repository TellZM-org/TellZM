/**
 * The workflow.run action module (spec 080, T040, ruling 3, delta 10b): every active, not-paused,
 * converted rule of the target is enqueued with the current event, whatever its trigger type and
 * whatever its runOnWorkflowChanges. The job carries this run's own origin, so the target's run adds
 * its own hop. A loop and a chain at the depth limit are refused with a plain reason. The target must
 * have this workflow's owner (borrowed authority) and, when it is project-scoped, the event's project.
 * Each job id names the step (workflowJobId, no ":"), so a re-run of the step adds nothing new. Runs
 * against the test database, with the queue replaced by a spy.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import type { WorkflowJobEvent } from "../../../../services/workflow/events.js";
import { workflowJobId } from "../../job-ids.js";
import { workflowRun } from "../workflow-run.js";
import { addMember, contextFor, seedWork, sfx, topLevelOrigin, type Seeded } from "./action-fixtures.js";

const spies = vi.hoisted(() => ({ rules: { addBulk: vi.fn() } }));

vi.mock("../../../queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../queues.js")>()),
  workflowRulesQueue: spies.rules,
}));

let world: TwoWorkspaceWorld;
let seed: Seeded;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  spies.rules.addBulk.mockReset();
});

/** A task.created event on the seeded item task, as the publisher would have queued it. */
function createdEvent(): WorkflowJobEvent {
  return {
    eventId: `evt-${sfx()}`,
    type: "task.created",
    workspaceId: seed.workspaceId,
    projectId: seed.projectId,
    actorId: seed.ownerId,
    item: { kind: "task", id: seed.taskId },
    data: {},
  };
}

type RuleOptions = {
  triggerType?: string;
  runOnWorkflowChanges?: boolean;
  isActive?: boolean;
  pausedReason?: string | null;
  schemaVersion?: number;
  projectId?: string | null;
};

/** A new workflow in the workspace with one rule. The rule's trigger defaults to task.created. */
async function targetWorkflow(
  workspaceId: string,
  ownerId: string,
  options: RuleOptions = {},
): Promise<{ workflowId: string; ruleId: string }> {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId,
      name: `Target ${sfx()}`,
      createdById: ownerId,
      ownerId,
      projectId: options.projectId ?? null,
    },
  });
  const triggerType = options.triggerType ?? "task.created";
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: triggerType, config: {} },
      triggerType,
      conditions: { match: "all", items: [] },
      steps: [],
      schemaVersion: options.schemaVersion ?? 2,
      runOnWorkflowChanges: options.runOnWorkflowChanges ?? true,
      isActive: options.isActive ?? true,
      pausedReason: options.pausedReason ?? null,
    },
  });
  return { workflowId: workflow.id, ruleId: rule.id };
}

type QueuedJob = { name: string; data: Record<string, unknown>; opts: { jobId: string } };

/** The jobs the first addBulk call received. */
function queuedJobs(call = 0): QueuedJob[] {
  return (spies.rules.addBulk.mock.calls[call]?.[0] ?? []) as QueuedJob[];
}

describe("workflow.run", () => {
  it("enqueues the target's rule as a run job, with this run's own origin and a job id that names the step", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId);
    const event = createdEvent();

    const result = await workflowRun.run(await contextFor(seed, { workflowId: target.workflowId }, { event }));

    expect(result).toMatchObject({ status: "succeeded", details: { queued: 1, depth: 1 } });
    expect(spies.rules.addBulk).toHaveBeenCalledTimes(1);
    const jobs = queuedJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.name).toBe("run-workflow-rule");
    const expectedId = workflowJobId("via", target.ruleId, event.eventId, seed.runId, "step-1");
    expect(jobs[0]?.opts.jobId).toBe(expectedId);
    expect(jobs[0]?.opts.jobId).not.toContain(":");
    expect(jobs[0]?.data).toMatchObject({
      ruleId: target.ruleId,
      eventId: event.eventId,
      event: { eventId: event.eventId, type: "task.created" },
      origin: topLevelOrigin(seed),
    });
  });

  it("a target rule with another trigger type and runOnWorkflowChanges off still runs", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId, {
      triggerType: "task.status_changed",
      runOnWorkflowChanges: false,
    });

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent() }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { queued: 1 } });
    expect(queuedJobs().map((job) => job.data["ruleId"])).toEqual([target.ruleId]);
  });

  it("enqueues every eligible rule of the target and none of the ineligible ones", async () => {
    const workflow = await prisma.workflow.create({
      data: { workspaceId: seed.workspaceId, name: "Several", createdById: seed.ownerId, ownerId: seed.ownerId },
    });
    const base = {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      steps: [],
    };
    const eligibleA = await prisma.workflowRule.create({ data: { ...base, schemaVersion: 2 } });
    const eligibleB = await prisma.workflowRule.create({
      data: { ...base, schemaVersion: 2, runOnWorkflowChanges: false },
    });
    await prisma.workflowRule.create({ data: { ...base, schemaVersion: 2, isActive: false } });
    await prisma.workflowRule.create({ data: { ...base, schemaVersion: 2, pausedReason: "paused" } });
    await prisma.workflowRule.create({ data: { ...base, schemaVersion: 1 } });

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: workflow.id }, { event: createdEvent() }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { queued: 2 } });
    expect(queuedJobs().map((job) => job.data["ruleId"]).sort()).toEqual([eligibleA.id, eligibleB.id].sort());
  });

  it("the job id names the step, so a re-run of the same step queues the same job ids", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId);
    const ctx = await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent() });

    await workflowRun.run(ctx);
    await workflowRun.run(ctx);

    expect(queuedJobs(0)[0]?.opts.jobId).toBe(queuedJobs(1)[0]?.opts.jobId);
  });

  it("a workflow that would run itself is refused as a loop, and nothing is queued", async () => {
    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: seed.workflowId }, { event: createdEvent() }),
    );

    expect(result).toMatchObject({
      status: "failed",
      plainReason: "That workflow is already in this chain, so running it again would loop",
    });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("a workflow already in the chain that caused this run is refused as a loop", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId);
    // The change that started this run came from the target, so this run's own chain holds it.
    const causedBy = { workflowId: target.workflowId, ruleId: target.ruleId, runId: "upstream", chain: [target.workflowId], depth: 1 };

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent(), origin: causedBy }),
    );

    expect(result).toMatchObject({ status: "failed" });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("a chain whose own changes are at the depth limit refuses another workflow", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId);
    // This run's changes would be depth 5: the upstream change was depth 4.
    const causedBy = { workflowId: "upstream-wf", ruleId: "upstream-rule", runId: "upstream", chain: ["upstream-wf"], depth: 4 };

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent(), origin: causedBy }),
    );

    expect(result).toMatchObject({ status: "failed", plainReason: "The chain is already too deep to run another workflow" });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("a target with no eligible rule is skipped, not failed", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId, { schemaVersion: 1 });

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent() }),
    );

    expect(result).toMatchObject({ status: "skipped" });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("an inactive target workflow is refused as not in this workspace", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId);
    await prisma.workflow.update({ where: { id: target.workflowId }, data: { isActive: false } });

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent() }),
    );

    expect(result).toMatchObject({ status: "failed" });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("a target owned by someone else is refused with the same-owner reason, and nothing is queued", async () => {
    const target = await targetWorkflow(seed.workspaceId, (await addMember(seed.workspaceId)));

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent() }),
    );

    expect(result).toEqual({
      status: "failed",
      plainReason: "This workflow can only run workflows with the same owner",
    });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("a target scoped to another project is skipped; one scoped to the event's project runs", async () => {
    const other = await prisma.project.create({
      data: { workspaceId: seed.workspaceId, name: "Elsewhere", slug: `oth-${sfx()}` },
    });
    const elsewhere = await targetWorkflow(seed.workspaceId, seed.ownerId, { projectId: other.id });
    const here = await targetWorkflow(seed.workspaceId, seed.ownerId, { projectId: seed.projectId });

    const skipped = await workflowRun.run(
      await contextFor(seed, { workflowId: elsewhere.workflowId }, { event: createdEvent() }),
    );
    expect(skipped).toMatchObject({ status: "skipped" });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();

    const ran = await workflowRun.run(
      await contextFor(seed, { workflowId: here.workflowId }, { event: createdEvent() }),
    );
    expect(ran).toMatchObject({ status: "succeeded", details: { queued: 1 } });
  });

  it("a dry run checks the chain and queues nothing", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId);

    const result = await workflowRun.plan(
      await contextFor(seed, { workflowId: target.workflowId }, { event: createdEvent() }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, depth: 1 } });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("a workflow of another workspace is refused as not in this workspace", async () => {
    const foreign = await targetWorkflow(world.a.workspace.id, world.a.owner.id);

    const result = await workflowRun.run(
      await contextFor(seed, { workflowId: foreign.workflowId }, { event: createdEvent() }),
    );

    expect(result).toEqual({
      status: "failed",
      plainReason: "That workflow is not in this workspace or is switched off",
    });
    expect(spies.rules.addBulk).not.toHaveBeenCalled();
  });

  it("authority: an owner without manage_workflows is refused, with the capability named", async () => {
    const target = await targetWorkflow(seed.workspaceId, seed.ownerId);

    const decision = await workflowRun.authority(
      { prisma, ownerId: world.a.guest.id, workspaceId: seed.workspaceId },
      { workflowId: target.workflowId },
    );

    expect(decision).toMatchObject({ allowed: false, requirement: "manage_workflows" });
  });

  it("authority: a target with another owner is refused at authority too", async () => {
    const target = await targetWorkflow(seed.workspaceId, (await addMember(seed.workspaceId)));

    const decision = await workflowRun.authority(
      { prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId },
      { workflowId: target.workflowId },
    );

    expect(decision).toEqual({
      allowed: false,
      reason: "This workflow can only run workflows with the same owner",
      requirement: "manage_workflows",
      kind: "boundary",
    });
  });
});
