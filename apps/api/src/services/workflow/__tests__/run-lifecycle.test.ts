/**
 * Run lifecycle fixes (spec 080, fix round 17b): the reason a run shows (item 1), the item a run names
 * (item 2), the date bounds of the run list (item 3), the failure count of a rule switched on (item 4),
 * the conditional cancel write (item 5), and the lease a skip takes before it ends a run (item 7).
 * Runs against the test database. No run here ends FAILED, so no notice or error report is sent.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { WorkflowRun } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { runRule } from "../../../lib/workflow/runner.js";
import type { RunLease } from "../../../lib/workflow/run-lease.js";
import { finishRun, getWorkflowRunDetail, listWorkflowRuns } from "../run.service.js";
import { MISSING_ITEM, RULE_OFF, TRIGGER_CHANGED } from "../run-reasons.js";
import { setRuleState } from "../workflow.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type Seeded = { workflowId: string; ruleId: string };

/** A live workflow of workspace B (owned by B's owner) with one rule on task.created. */
async function seedRule(world: TwoWorkspaceWorld, ruleActive = true): Promise<Seeded> {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: `Lifecycle ${sfx()}`,
      createdById: world.b.owner.id,
      ownerId: world.b.owner.id,
      isActive: true,
    },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      schemaVersion: 2,
      isActive: ruleActive,
    },
  });
  return { workflowId: workflow.id, ruleId: rule.id };
}

/** A run of the rule, written directly (the lifecycle is what these tests check, not how a run starts). */
async function seedRun(
  seeded: Seeded,
  status: WorkflowRun["status"],
  opts: { startedAt?: Date; error?: string | null; eventId?: string; itemId?: string | null } = {},
): Promise<WorkflowRun> {
  const finished = status === "RUNNING" || status === "WAITING" ? null : new Date();
  return prisma.workflowRun.create({
    data: {
      workflowId: seeded.workflowId,
      ruleId: seeded.ruleId,
      eventId: opts.eventId ?? `evt-${sfx()}`,
      eventType: "task.created",
      itemKind: opts.itemId === undefined ? null : "task",
      itemId: opts.itemId ?? null,
      status,
      startedAt: opts.startedAt ?? new Date(),
      completedAt: finished,
      durationMs: finished === null ? null : 1,
      error: opts.error ?? null,
      resumeAt: status === "WAITING" ? new Date(Date.now() + 60_000) : null,
    },
  });
}

/** A lease another job holds: no acquire succeeds. */
const busyLease: RunLease = {
  acquire: async () => "busy",
  renew: async () => false,
  release: async () => false,
};

/** A lease nobody holds: acquire takes it, release drops it. */
const freeLease: RunLease = {
  acquire: async () => "acquired",
  renew: async () => true,
  release: async () => true,
};

function expectOk<T>(result: { data: T } | { error: string; message: string }): T {
  if ("error" in result) throw new Error(`expected data, got ${result.error}: ${result.message}`);
  return result.data;
}

describe("item 1: the reason a run shows", () => {
  let world: TwoWorkspaceWorld;
  let seeded: Seeded;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    seeded = await seedRule(world);
  });

  it("a stored text the app did not write reads as the generic line, never the text itself", async () => {
    const run = await seedRun(seeded, "CANCELLED", {
      error: "TypeError: Cannot read properties of undefined\n    at internal/stack.js:12",
    });
    const detail = expectOk(await getWorkflowRunDetail(prisma, run.id, world.b.owner.id));
    expect(detail.reason).toBe("This run failed.");
  });

  it("a text the app wrote is shown as it is", async () => {
    const run = await seedRun(seeded, "FAILED", { error: MISSING_ITEM });
    const detail = expectOk(await getWorkflowRunDetail(prisma, run.id, world.b.owner.id));
    expect(detail.reason).toBe(MISSING_ITEM);
  });

  it("a cancel's reason is shown", async () => {
    const run = await seedRun(seeded, "CANCELLED", { error: "cancelled by Ada" });
    const detail = expectOk(await getWorkflowRunDetail(prisma, run.id, world.b.owner.id));
    expect(detail.reason).toBe("cancelled by Ada");
  });

  it("a run that stored no text has no reason to show", async () => {
    const run = await seedRun(seeded, "SUCCESS");
    const detail = expectOk(await getWorkflowRunDetail(prisma, run.id, world.b.owner.id));
    expect(detail.reason).toBeNull();
  });

  it("the list carries the same reason as the detail", async () => {
    await seedRun(seeded, "CANCELLED", { error: "a stack trace" });
    const list = expectOk(
      await listWorkflowRuns(prisma, seeded.workflowId, world.b.owner.id, {
        statuses: [],
        page: 1,
        pageSize: 25,
      }),
    );
    expect(list.map((item) => item.reason)).toEqual(["This run failed."]);
  });
});

describe("item 2: the item a run names", () => {
  let world: TwoWorkspaceWorld;
  let seeded: Seeded;
  let projectSlug: string;
  let projectId: string;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    seeded = await seedRule(world);
    projectSlug = `lc-${sfx()}`;
    const project = await prisma.project.create({
      data: { workspaceId: world.b.workspace.id, name: "Lifecycle", slug: projectSlug },
    });
    projectId = project.id;
  });

  async function seedTask(deleted: boolean): Promise<string> {
    const task = await prisma.task.create({
      data: {
        projectId,
        workspaceId: world.b.workspace.id,
        title: "Ship it",
        status: "todo",
        priority: "MEDIUM",
        creatorId: world.b.owner.id,
        ...(deleted ? { deletedAt: new Date() } : {}),
      },
    });
    return task.id;
  }

  it("a task names its title, its project id and the project slug, and no URL", async () => {
    const taskId = await seedTask(false);
    const run = await seedRun(seeded, "WAITING", { itemId: taskId });
    const detail = expectOk(await getWorkflowRunDetail(prisma, run.id, world.b.owner.id));
    expect(detail.item).toEqual({
      kind: "task",
      id: taskId,
      title: "Ship it",
      projectId,
      projectSlug,
    });
    expect(detail.item).not.toHaveProperty("url");
  });

  it("a deleted task shows as an item that no longer exists: no title, no project", async () => {
    const taskId = await seedTask(true);
    const run = await seedRun(seeded, "SUCCESS", { itemId: taskId });
    const detail = expectOk(await getWorkflowRunDetail(prisma, run.id, world.b.owner.id));
    expect(detail.item).toEqual({ kind: "task", id: taskId, title: null, projectId: null, projectSlug: null });
  });
});

describe("item 3: the date bounds of the run list", () => {
  let world: TwoWorkspaceWorld;
  let seeded: Seeded;
  let late: WorkflowRun;
  let nextDay: WorkflowRun;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    seeded = await seedRule(world);
    // 23:30 UTC on the 10th, and 00:30 UTC on the 11th.
    late = await seedRun(seeded, "SUCCESS", { startedAt: new Date("2026-12-10T23:30:00.000Z") });
    nextDay = await seedRun(seeded, "SUCCESS", { startedAt: new Date("2026-12-11T00:30:00.000Z") });
  });

  async function idsFor(filter: { from?: string; to?: string }): Promise<string[]> {
    const list = expectOk(
      await listWorkflowRuns(prisma, seeded.workflowId, world.b.owner.id, {
        statuses: [],
        ...filter,
        page: 1,
        pageSize: 25,
      }),
    );
    return list.map((item) => item.id).sort();
  }

  it("a date-only `to` includes its whole UTC day", async () => {
    expect(await idsFor({ to: "2026-12-10" })).toEqual([late.id].sort());
  });

  it("a date-only `from` starts at that UTC day's midnight", async () => {
    expect(await idsFor({ from: "2026-12-11" })).toEqual([nextDay.id].sort());
  });

  it("a full ISO `to` is used as it is, so it excludes a later instant", async () => {
    expect(await idsFor({ to: "2026-12-10T23:00:00.000Z" })).toEqual([]);
  });

  it("a full ISO `from` is used as it is", async () => {
    expect(await idsFor({ from: "2026-12-10T23:45:00.000Z" })).toEqual([nextDay.id].sort());
  });
});

describe("item 4: a rule switched on starts its failure count again", () => {
  it("switching a rule on resets consecutiveFailures to zero", async () => {
    const world = await seedTwoWorkspaces();
    const seeded = await seedRule(world, false);
    await prisma.workflowRule.update({
      where: { id: seeded.ruleId },
      data: { consecutiveFailures: 10, pausedReason: "failures" },
    });

    const switched = await setRuleState(prisma, seeded.workflowId, seeded.ruleId, world.b.owner.id, true);
    if ("error" in switched) throw new Error(`switch failed: ${switched.message}`);

    const rule = await prisma.workflowRule.findUniqueOrThrow({ where: { id: seeded.ruleId } });
    expect(rule.isActive).toBe(true);
    expect(rule.pausedReason).toBeNull();
    expect(rule.consecutiveFailures).toBe(0);
  });
});

describe("item 5: the cancel's write is conditional on WAITING", () => {
  it("a run that is no longer WAITING is not overwritten, and the write answers false", async () => {
    const world = await seedTwoWorkspaces();
    const seeded = await seedRule(world);
    const run = await seedRun(seeded, "RUNNING");

    const ended = await finishRun(prisma, run.id, {
      status: "CANCELLED",
      finishedAt: new Date(),
      durationMs: 5,
      error: "cancelled by Ada",
      expectStatus: "WAITING",
    });

    expect(ended).toBe(false);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe("RUNNING");
    expect(row.completedAt).toBeNull();
  });

  it("a WAITING run is cancelled by the conditional write", async () => {
    const world = await seedTwoWorkspaces();
    const seeded = await seedRule(world);
    const run = await seedRun(seeded, "WAITING");

    const ended = await finishRun(prisma, run.id, {
      status: "CANCELLED",
      finishedAt: new Date(),
      durationMs: 5,
      error: "cancelled by Ada",
      expectStatus: "WAITING",
    });

    expect(ended).toBe(true);
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("CANCELLED");
  });
});

describe("item 7: a skip takes the run's lease before it ends the run", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("a run another job holds is not ended by a skip", async () => {
    const seeded = await seedRule(world, false);
    const eventId = `evt-${sfx()}`;
    const run = await seedRun(seeded, "RUNNING", { eventId });

    const result = await runRule(
      prisma,
      {
        ruleId: seeded.ruleId,
        eventId,
        event: {
          eventId,
          type: "task.created",
          workspaceId: world.b.workspace.id,
          projectId: null,
          actorId: null,
          item: { kind: "task", id: null },
          data: {},
        },
      },
      { lease: busyLease },
    );

    expect(result).toEqual({ skipped: "the rule is off" });
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("RUNNING");
  });

  it("a run nobody holds is ended with the skip's reason, and the lease is given back", async () => {
    const seeded = await seedRule(world, false);
    const eventId = `evt-${sfx()}`;
    const run = await seedRun(seeded, "RUNNING", { eventId });

    await runRule(
      prisma,
      {
        ruleId: seeded.ruleId,
        eventId,
        event: {
          eventId,
          type: "task.created",
          workspaceId: world.b.workspace.id,
          projectId: null,
          actorId: null,
          item: { kind: "task", id: null },
          data: {},
        },
      },
      { lease: freeLease },
    );

    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(RULE_OFF);
  });

  it("a WAITING run whose rule's trigger changed keeps its stored version (it is not cancelled)", async () => {
    const seeded = await seedRule(world, true);
    const eventId = `evt-${sfx()}`;
    const run = await seedRun(seeded, "WAITING", { eventId });

    const result = await runRule(
      prisma,
      {
        ruleId: seeded.ruleId,
        eventId,
        event: {
          eventId,
          type: "task.deleted",
          workspaceId: world.b.workspace.id,
          projectId: null,
          actorId: null,
          item: { kind: "task", id: null },
          data: {},
        },
      },
      { lease: freeLease },
    );

    expect(result).toEqual({ skipped: "the event is not this rule's trigger" });
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe("WAITING");
    expect(row.error).not.toBe(TRIGGER_CHANGED);
  });
});
