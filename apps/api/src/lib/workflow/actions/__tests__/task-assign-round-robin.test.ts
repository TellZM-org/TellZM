/**
 * task.assign_round_robin (spec 080, T117, R17): the turn goes to the next active member of the list after the last
 * person assigned; a removed member is skipped; two runs at once never take the same turn; a dry run moves nothing.
 * The claim is the step's effect: a retry assigns the claimed person without claiming again; a claim whose assignment
 * fails is given back, and so is one whose claimed person has left. Runs against the test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { taskAssignRoundRobin } from "../task-assign-round-robin.js";
import { addMember, contextFor, itemTask, seedWork, sfx, type Seeded } from "./action-fixtures.js";

const hooks = vi.hoisted(() => ({ failNextUpdate: false }));

// The assignment itself can be made to fail once, to test the give-back of the claim.
vi.mock("../../../../services/task.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/task.service.js")>();
  return {
    ...actual,
    updateTask: async (...args: Parameters<typeof actual.updateTask>) => {
      if (hooks.failNextUpdate) {
        hooks.failNextUpdate = false;
        throw new Error("connection lost");
      }
      return actual.updateTask(...args);
    },
  };
});

let world: TwoWorkspaceWorld;
let seed: Seeded;
let second: string;
let third: string;

const STEP = "step-rotate";

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  second = await addMember(seed.workspaceId);
  third = await addMember(seed.workspaceId);
  hooks.failNextUpdate = false;
});

/** The rotation, in order: the owner, then the two others. */
function rotation(): string[] {
  return [seed.ownerId, second, third];
}

/** A run of the seeded workflow of its own: each real run is a new run, so each call is a new step. */
async function freshRunId(): Promise<string> {
  const run = await prisma.workflowRun.create({
    data: { workflowId: seed.workflowId, ruleId: seed.ruleId, eventId: `evt-${sfx()}`, eventType: "task.created" },
  });
  return run.id;
}

/** The step of `runId` runs the rotation. */
async function runAs(runId: string, userIds: string[] = rotation()) {
  const ctx = await contextFor(seed, { userIds }, { stepId: STEP });
  return taskAssignRoundRobin.run({ ...ctx, source: { ...ctx.source, runId } });
}

async function turn(): Promise<string | null> {
  const row = await prisma.workflowRoundRobin.findUnique({
    where: { ruleId_stepId: { ruleId: seed.ruleId, stepId: STEP } },
  });
  return row?.lastUserId ?? null;
}

async function effectOf(runId: string) {
  return prisma.workflowStepEffect.findUnique({ where: { runId_stepId: { runId, stepId: STEP } } });
}

async function assignOnce(): Promise<unknown> {
  const result = await runAs(await freshRunId());
  return result.status === "succeeded" ? result.details?.["assigneeId"] : result;
}

describe("task.assign_round_robin", () => {
  it("assigns in turn: the first person, then the next, then back to the first", async () => {
    expect(await assignOnce()).toBe(seed.ownerId);
    expect((await itemTask(seed.taskId)).assigneeId).toBe(seed.ownerId);

    expect(await assignOnce()).toBe(second);
    expect(await assignOnce()).toBe(third);
    expect(await assignOnce()).toBe(seed.ownerId);
  });

  it("a removed member is skipped: the turn goes on to the next active person", async () => {
    expect(await assignOnce()).toBe(seed.ownerId);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: seed.workspaceId, userId: second } },
      data: { isActive: false },
    });

    expect(await assignOnce()).toBe(third);
  });

  it("two runs at once pick two different people, and the turn ends after both", async () => {
    const [runA, runB] = [await freshRunId(), await freshRunId()];
    const [a, b] = await Promise.all([runAs(runA), runAs(runB)]);

    expect(a.status).toBe("succeeded");
    expect(b.status).toBe("succeeded");
    const picked = [a, b].map((outcome) => (outcome.status === "succeeded" ? outcome.details?.["assigneeId"] : null));
    expect(new Set(picked).size).toBe(2);
    expect(rotation()).toEqual(expect.arrayContaining(picked as string[]));
  });

  it("records the claim as the step's effect, with the turn it replaced", async () => {
    const runId = await freshRunId();

    await runAs(runId);

    const effect = await effectOf(runId);
    expect(effect).toMatchObject({ itemId: seed.ownerId, itemKind: "round_robin:" });
  });

  it("a retry of the step assigns the claimed person and does not claim another turn", async () => {
    // The state a lost job leaves: the first attempt claimed `second` and recorded it, then stopped.
    await prisma.workflowRoundRobin.create({ data: { ruleId: seed.ruleId, stepId: STEP, lastUserId: second } });
    await prisma.workflowStepEffect.create({
      data: { runId: seed.runId, stepId: STEP, itemKind: `round_robin:${seed.ownerId}`, itemId: second },
    });

    const result = await runAs(seed.runId);

    expect(result).toMatchObject({ status: "succeeded", details: { assigneeId: second } });
    expect(await turn()).toBe(second);
    expect((await itemTask(seed.taskId)).assigneeId).toBe(second);
  });

  it("when the assignment fails, the claim is given back and its effect removed, and the error is raised", async () => {
    const runId = await freshRunId();
    hooks.failNextUpdate = true;

    await expect(runAs(runId)).rejects.toThrow("connection lost");

    expect(await turn()).toBeNull();
    expect(await effectOf(runId)).toBeNull();
    expect((await itemTask(seed.taskId)).assigneeId).toBeNull();
    // The next run starts the rotation again, from the top: nothing was lost.
    expect(await assignOnce()).toBe(seed.ownerId);
  });

  it("a claimed person who has left before a retry is given back, and the retry claims the next active person", async () => {
    await prisma.workflowRoundRobin.create({ data: { ruleId: seed.ruleId, stepId: STEP, lastUserId: second } });
    await prisma.workflowStepEffect.create({
      data: { runId: seed.runId, stepId: STEP, itemKind: `round_robin:${seed.ownerId}`, itemId: second },
    });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: seed.workspaceId, userId: second } },
      data: { isActive: false },
    });

    const result = await runAs(seed.runId);

    expect(result).toMatchObject({ status: "succeeded", details: { assigneeId: third } });
    expect(await turn()).toBe(third);
    expect((await effectOf(seed.runId))?.itemId).toBe(third);
  });

  it("a dry run reports the person it would pick, and moves nothing and records no effect", async () => {
    const result = await taskAssignRoundRobin.plan(await contextFor(seed, { userIds: rotation() }, { stepId: STEP }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, assigneeId: seed.ownerId } });
    expect(await turn()).toBeNull();
    expect(await effectOf(seed.runId)).toBeNull();
    expect((await itemTask(seed.taskId)).assigneeId).toBeNull();
  });

  it("an owner with no role in the workspace is refused at authority, with the capability named", async () => {
    const decision = await taskAssignRoundRobin.authority(
      { prisma, ownerId: world.a.guest.id, workspaceId: seed.workspaceId },
      { userIds: rotation() },
    );

    expect(decision).toMatchObject({ allowed: false, requirement: "edit_tasks", kind: "capability" });
  });

  it("when no listed person is still a member, the step fails with the reason and the turn does not move", async () => {
    // The owner stays a member (so the owner's own check passes); the list holds only the two people removed.
    for (const userId of [second, third]) {
      await prisma.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: seed.workspaceId, userId } },
        data: { isActive: false },
      });
    }
    const result = await runAs(seed.runId, [second, third]);

    expect(result).toMatchObject({
      status: "failed",
      plainReason: "None of the members in turn can be given a task: they left the workspace, or their role shows no projects",
    });
    expect(await turn()).toBeNull();
    expect(await effectOf(seed.runId)).toBeNull();
    expect((await itemTask(seed.taskId)).assigneeId).toBeNull();
  });
});
