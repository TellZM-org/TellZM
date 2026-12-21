/**
 * The workflow schedule tick (spec 080, T058 and T059, R9 and R10). Runs against the test database.
 *
 * The tick is driven with a fixed `now` and a recording queue, so no Redis job is made. The
 * database is shared with other files, so every assertion looks only at the jobs of its own rule.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import {
  buildFixture,
  makeTask,
  seedRule,
  uniq,
  type Fixture,
} from "../../__tests__/workflow-triggers.harness.js";
import { seedTwoWorkspaces } from "../../routes/__tests__/authz-harness.js";
import { writeWorkflowDefinition } from "../../services/workflow/definition.service.js";
import { startRun } from "../../services/workflow/run.service.js";
import { RUN_JOB_NAME, isRunJob, type EventOrigin, type RunBulkJob, type WorkflowEvent, type WorkflowQueue } from "../../services/workflow/events.js";
import {
  MAX_NEW_FIRES_PER_RULE,
  runScheduleTick,
  runTimedScan,
  type TickState,
} from "../workflow-schedule.worker.js";

type Job = RunBulkJob;

/** A queue that records what the tick enqueues. `failNext` makes the next enqueue throw. */
function recordingQueue(): { queue: WorkflowQueue; jobs: Job[]; failNext: () => void } {
  const jobs: Job[] = [];
  let fail = false;
  return {
    jobs,
    failNext: () => {
      fail = true;
    },
    queue: {
      addBulk: async (batch) => {
        if (fail) {
          fail = false;
          throw new Error("redis down");
        }
        jobs.push(...batch.filter(isRunJob));
        return batch;
      },
    },
  };
}

/** The jobs of one rule. Other rules in the shared database are not this test's concern. */
function jobsFor(jobs: Job[], ruleId: string): Job[] {
  return jobs.filter((job) => job.data.ruleId === ruleId);
}

const at = (iso: string): Date => new Date(iso);
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** A tick state with no workspace scanned yet. Schedule-only ticks in these tests have no timed rules to scan. */
const quiet = (): TickState => ({ scannedAt: new Map() });

const LONDON_0900 = { frequency: "daily", time: "09:00", timeZone: "Europe/London" };
const LONDON_0130 = { frequency: "daily", time: "01:30", timeZone: "Europe/London" };

let fx: Fixture;

beforeEach(async () => {
  fx = await buildFixture();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A schedule rule whose next occurrence is `nextRunAt`. */
async function scheduleRule(nextRunAt: Date, config: Record<string, string> = LONDON_0900): Promise<string> {
  const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "schedule", config } });
  await prisma.workflowRule.update({ where: { id: rule.ruleId }, data: { nextRunAt } });
  return rule.ruleId;
}

/** An event to start a run with, for the stale-run cases. */
function runEvent(eventId: string): WorkflowEvent {
  return {
    eventId,
    type: "task.created",
    workspaceId: fx.workspaceId,
    projectId: fx.alpha,
    actorId: null,
    item: { kind: "task", id: null },
    data: {},
  };
}

/** A queue that fails only the batches holding this rule's jobs, so other rules in the shared DB are not hit. */
function queueFailingFor(ruleId: string): { queue: WorkflowQueue; jobs: Job[] } {
  const jobs: Job[] = [];
  return {
    jobs,
    queue: {
      addBulk: async (batch) => {
        if (batch.some((job) => isRunJob(job) && job.data.ruleId === ruleId)) throw new Error("redis down");
        jobs.push(...batch.filter(isRunJob));
        return batch;
      },
    },
  };
}

describe("scheduled rules (T058)", () => {
  it("two ticks at the same instant publish the occurrence once", async () => {
    const ruleId = await scheduleRule(at("2027-03-01T09:00:00Z"));
    const { queue, jobs } = recordingQueue();
    const now = at("2027-03-01T09:00:30Z");

    await runScheduleTick(prisma, { now, queue, state: quiet() });
    await runScheduleTick(prisma, { now, queue, state: quiet() });

    const mine = jobsFor(jobs, ruleId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.name).toBe(RUN_JOB_NAME);
    expect(mine[0]?.data.eventId).toBe(`sched:${ruleId}:2027-03-01T09:00:00.000Z`);
    expect(mine[0]?.data.event.type).toBe("schedule");
    expect(mine[0]?.data.event.item).toEqual({ kind: "none", id: null });
  });

  it("a missed occurrence two hours old is skipped, and the rule moves to its next occurrence", async () => {
    const ruleId = await scheduleRule(at("2027-03-01T09:00:00Z"));
    const { queue, jobs } = recordingQueue();
    const now = at("2027-03-01T11:00:00Z");

    const summary = await runScheduleTick(prisma, { now, queue, state: quiet() });

    expect(jobsFor(jobs, ruleId)).toHaveLength(0);
    expect(summary.skippedLate).toBeGreaterThanOrEqual(1);
    const row = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(row.nextRunAt?.toISOString()).toBe("2027-03-02T09:00:00.000Z");
  });

  it("a 01:30 London schedule runs once on the spring-forward day, at the first valid minute", async () => {
    // 2027-03-28 is the last Sunday of March: clocks go from 01:00 UTC to 02:00 BST, so 01:30 does not exist.
    const ruleId = await scheduleRule(at("2027-03-27T01:30:00Z"), LONDON_0130);
    const { queue, jobs } = recordingQueue();

    await runScheduleTick(prisma, { now: at("2027-03-27T01:30:10Z"), queue, state: quiet() });
    const afterFirst = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(afterFirst.nextRunAt?.toISOString()).toBe("2027-03-28T01:00:00.000Z");

    await runScheduleTick(prisma, { now: at("2027-03-28T01:00:30Z"), queue, state: quiet() });
    await runScheduleTick(prisma, { now: at("2027-03-28T12:00:00Z"), queue, state: quiet() });

    const eventIds = jobsFor(jobs, ruleId).map((job) => job.data.eventId);
    expect(eventIds).toEqual([
      `sched:${ruleId}:2027-03-27T01:30:00.000Z`,
      `sched:${ruleId}:2027-03-28T01:00:00.000Z`,
    ]);
    const afterSecond = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    // 01:30 BST on 29 March is 00:30 UTC.
    expect(afterSecond.nextRunAt?.toISOString()).toBe("2027-03-29T00:30:00.000Z");
  });

  it("the stale sweep re-enqueues a run that started 20 minutes ago, and not a fresh one", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    const { queue, jobs } = recordingQueue();
    const now = at("2027-03-01T10:00:00Z");
    const staleEvent = `stale-${uniq("event")}`;
    const freshEvent = `fresh-${uniq("event")}`;

    await startRun(prisma, {
      ruleId: rule.ruleId,
      workflowId: rule.workflowId,
      eventId: staleEvent,
      event: runEvent(staleEvent),
      definitionHash: "hash-stale",
      causedByWorkflowId: null,
      startedAt: new Date(now.getTime() - 20 * MINUTE_MS),
    });
    await startRun(prisma, {
      ruleId: rule.ruleId,
      workflowId: rule.workflowId,
      eventId: freshEvent,
      event: runEvent(freshEvent),
      definitionHash: "hash-fresh",
      causedByWorkflowId: null,
      startedAt: new Date(now.getTime() - 2 * MINUTE_MS),
    });

    await runScheduleTick(prisma, { now, queue, state: quiet() });

    const resumed = jobsFor(jobs, rule.ruleId);
    expect(resumed.map((job) => job.data.eventId)).toEqual([staleEvent]);
    expect(resumed[0]?.opts.jobId).toMatch(/^resume_[0-9a-f]{40}$/);
  });

  it("a stale resume keeps the origin of the chain its run started from", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    const { queue, jobs } = recordingQueue();
    const now = at("2027-03-01T10:00:00Z");
    const eventId = `chained-${uniq("event")}`;
    const origin: EventOrigin = {
      workflowId: "upstream-workflow",
      ruleId: "upstream-rule",
      runId: "upstream-run",
      chain: ["upstream-workflow"],
      depth: 2,
    };

    await startRun(prisma, {
      ruleId: rule.ruleId,
      workflowId: rule.workflowId,
      eventId,
      event: runEvent(eventId),
      definitionHash: "hash-chained",
      causedByWorkflowId: origin.workflowId,
      origin,
      startedAt: new Date(now.getTime() - 20 * MINUTE_MS),
    });

    await runScheduleTick(prisma, { now, queue, state: quiet() });

    const resumed = jobsFor(jobs, rule.ruleId);
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.data.origin).toEqual(origin);
  });

  it("a publish that fails leaves the occurrence due, and the next tick publishes it once (point 1)", async () => {
    const ruleId = await scheduleRule(at("2027-03-01T09:00:00Z"));
    const now = at("2027-03-01T09:00:30Z");
    const failing = queueFailingFor(ruleId);

    await runScheduleTick(prisma, { now, queue: failing.queue, state: quiet() });

    expect(failing.jobs).toHaveLength(0);
    const stillDue = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(stillDue.nextRunAt?.toISOString()).toBe("2027-03-01T09:00:00.000Z");

    const { queue, jobs } = recordingQueue();
    await runScheduleTick(prisma, { now, queue, state: quiet() });
    await runScheduleTick(prisma, { now, queue, state: quiet() });

    expect(jobsFor(jobs, ruleId)).toHaveLength(1);
    const advanced = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(advanced.nextRunAt?.toISOString()).toBe("2027-03-02T09:00:00.000Z");
  });

  it("a stale run whose rule was turned off is cancelled with a plain reason, not resumed (point 3)", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    const { queue, jobs } = recordingQueue();
    const now = at("2027-03-01T10:00:00Z");
    const eventId = `off-${uniq("event")}`;
    const started = await startRun(prisma, {
      ruleId: rule.ruleId,
      workflowId: rule.workflowId,
      eventId,
      event: runEvent(eventId),
      definitionHash: "hash-off",
      causedByWorkflowId: null,
      startedAt: new Date(now.getTime() - 20 * MINUTE_MS),
    });
    await prisma.workflowRule.update({ where: { id: rule.ruleId }, data: { isActive: false } });

    await runScheduleTick(prisma, { now, queue, state: quiet() });

    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(0);
    const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: started.run.id } });
    expect(run.status).toBe("CANCELLED");
    expect(run.error).toBe("The rule was turned off before this run finished");
  });

  it("a stale run whose workflow was turned off is cancelled with a plain reason (point 3)", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    const { queue, jobs } = recordingQueue();
    const now = at("2027-03-01T10:00:00Z");
    const eventId = `wf-off-${uniq("event")}`;
    const started = await startRun(prisma, {
      ruleId: rule.ruleId,
      workflowId: rule.workflowId,
      eventId,
      event: runEvent(eventId),
      definitionHash: "hash-wf-off",
      causedByWorkflowId: null,
      startedAt: new Date(now.getTime() - 20 * MINUTE_MS),
    });
    await prisma.workflow.update({ where: { id: rule.workflowId }, data: { isActive: false } });

    await runScheduleTick(prisma, { now, queue, state: quiet() });

    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(0);
    const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: started.run.id } });
    expect(run.status).toBe("CANCELLED");
    expect(run.error).toBe("The workflow was turned off before this run finished");
  });

  it("an unrelated save keeps a due occurrence that has not run yet (ruling 7, point 7)", async () => {
    const world = await seedTwoWorkspaces();
    const owner = world.b.owner.id;
    const workflow = await prisma.workflow.create({
      data: { workspaceId: world.b.workspace.id, name: "Keeps its occurrence", createdById: owner, ownerId: owner },
    });
    const conditions = { match: "all" as const, items: [] };
    const first = await prisma.$transaction((tx) =>
      writeWorkflowDefinition(tx, {
        workflowId: workflow.id,
        actorId: owner,
        save: {
          version: 1,
          name: "Keeps its occurrence",
          projectId: null,
          rules: [
            { trigger: { type: "schedule", config: LONDON_0900 }, conditions, steps: [], layout: {}, isActive: true, runOnWorkflowChanges: false },
          ],
        },
      }),
    );
    expect(first.ok).toBe(true);
    const created = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: workflow.id } });
    // The 09:00 occurrence is due and not yet published.
    await prisma.workflowRule.update({ where: { id: created.id }, data: { nextRunAt: at("2027-03-01T09:00:00Z") } });

    // An unrelated save: the layout changes, the trigger does not.
    const second = await prisma.$transaction((tx) =>
      writeWorkflowDefinition(tx, {
        workflowId: workflow.id,
        actorId: owner,
        save: {
          version: 2,
          name: "Keeps its occurrence",
          projectId: null,
          rules: [
            {
              id: created.id,
              trigger: { type: "schedule", config: LONDON_0900 },
              conditions,
              steps: [],
              layout: { [`trigger:${created.id}`]: { x: 40, y: 80 } },
              isActive: true,
              runOnWorkflowChanges: false,
            },
          ],
        },
      }),
    );

    expect(second.ok).toBe(true);
    const kept = await prisma.workflowRule.findUniqueOrThrow({ where: { id: created.id } });
    expect(kept.nextRunAt?.toISOString()).toBe("2027-03-01T09:00:00.000Z");
  });

  it("saving a schedule rule sets its nextRunAt, and a rule of another trigger clears it", async () => {
    const world = await seedTwoWorkspaces();
    const owner = world.b.owner.id;
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: "Scheduled workflow",
        createdById: owner,
        ownerId: owner,
      },
    });
    const conditions = { match: "all" as const, items: [] };
    const before = new Date();

    const result = await prisma.$transaction((tx) =>
      writeWorkflowDefinition(tx, {
        workflowId: workflow.id,
        actorId: owner,
        save: {
          version: 1,
          name: "Scheduled workflow",
          projectId: null,
          rules: [
            {
              trigger: { type: "schedule", config: LONDON_0900 },
              conditions,
              steps: [],
              layout: {},
              isActive: true,
              runOnWorkflowChanges: false,
            },
            {
              trigger: { type: "task.created", config: {} },
              conditions,
              steps: [],
              layout: {},
              isActive: true,
              runOnWorkflowChanges: false,
            },
          ],
        },
      }),
    );

    expect(result.ok).toBe(true);
    const rules = await prisma.workflowRule.findMany({ where: { workflowId: workflow.id }, orderBy: { sortOrder: "asc" } });
    const expected = workflowV2.nextOccurrence(
      { frequency: "daily", time: "09:00", timeZone: "Europe/London" },
      before,
    );
    expect(rules[0]?.nextRunAt?.toISOString()).toBe(expected.toISOString());
    expect(rules[1]?.nextRunAt).toBeNull();
  });
});

describe("due-soon and overdue tasks (T059)", () => {
  const now = at("2027-03-01T10:00:00Z");
  const hoursFromNow = (hours: number): Date => new Date(now.getTime() + hours * HOUR_MS);

  it("a due-soon rule fires once per task and due date", async () => {
    const task = await makeTask(fx, { dueDate: hoursFromNow(24) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });
    await runTimedScan(prisma, { now, queue });

    const mine = jobsFor(jobs, rule.ruleId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.data.event.item).toEqual({ kind: "task", id: task.id });
    expect(mine[0]?.data.event.data).toEqual({ days: 2 });
  });

  it("fires again after the due date changes", async () => {
    const task = await makeTask(fx, { dueDate: hoursFromNow(24) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });
    await prisma.task.update({ where: { id: task.id }, data: { dueDate: hoursFromNow(30) } });
    await runTimedScan(prisma, { now, queue });

    const eventIds = jobsFor(jobs, rule.ruleId).map((job) => job.data.eventId);
    expect(eventIds).toHaveLength(2);
    expect(new Set(eventIds).size).toBe(2);
  });

  it("never fires for a completed or a deleted task", async () => {
    await makeTask(fx, { dueDate: hoursFromNow(24), status: "done" });
    await makeTask(fx, { dueDate: hoursFromNow(24), deletedAt: now });
    await makeTask(fx, { dueDate: hoursFromNow(-1), status: "completed" });
    const dueSoon = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const overdue = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.overdue" } });
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });

    expect(jobsFor(jobs, dueSoon.ruleId)).toHaveLength(0);
    expect(jobsFor(jobs, overdue.ruleId)).toHaveLength(0);
  });

  it("due-soon respects the chosen number of days", async () => {
    await makeTask(fx, { dueDate: hoursFromNow(24 * 5) });
    const near = await makeTask(fx, { dueDate: hoursFromNow(24) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });

    const mine = jobsFor(jobs, rule.ruleId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.data.event.item).toEqual({ kind: "task", id: near.id });
  });
});

describe("overdue window (ruling 1)", () => {
  // The overdue window is measured from the real clock, because the rule's updatedAt is set in real time.
  const clock = (): Date => new Date();
  const ago = (base: Date, hours: number): Date => new Date(base.getTime() - hours * HOUR_MS);

  /** An overdue rule whose last save was `savedAt`. */
  async function overdueRuleSavedAt(savedAt: Date): Promise<string> {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.overdue" } });
    await prisma.workflowRule.update({ where: { id: rule.ruleId }, data: { updatedAt: savedAt } });
    return rule.ruleId;
  }

  it("a task that became overdue after the rule was saved fires once", async () => {
    const now = clock();
    const task = await makeTask(fx, { dueDate: ago(now, 0.5) });
    const ruleId = await overdueRuleSavedAt(ago(now, 1));
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });
    await runTimedScan(prisma, { now, queue });

    const mine = jobsFor(jobs, ruleId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.data.event.item).toEqual({ kind: "task", id: task.id });
    expect(await prisma.workflowTimedFire.count({ where: { ruleId } })).toBe(1);
  });

  it("a rule switched on does not fire for a task that was overdue before it was saved", async () => {
    const now = clock();
    await makeTask(fx, { dueDate: ago(now, 2) });
    const ruleId = await overdueRuleSavedAt(ago(now, 1));
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });

    expect(jobsFor(jobs, ruleId)).toHaveLength(0);
  });

  it("a task overdue within the last 24 hours fires when the scan was down for a while", async () => {
    const now = clock();
    const task = await makeTask(fx, { dueDate: ago(now, 23) });
    const ruleId = await overdueRuleSavedAt(ago(now, 30));
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });

    const mine = jobsFor(jobs, ruleId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.data.event.item).toEqual({ kind: "task", id: task.id });
  });

  it("a task overdue for more than 24 hours does not fire", async () => {
    const now = clock();
    await makeTask(fx, { dueDate: ago(now, 25) });
    const ruleId = await overdueRuleSavedAt(ago(now, 30));
    const { queue, jobs } = recordingQueue();

    await runTimedScan(prisma, { now, queue });

    expect(jobsFor(jobs, ruleId)).toHaveLength(0);
  });
});

describe("recording and retrying timed fires (rulings 4 and 6)", () => {
  const now = at("2027-03-01T10:00:00Z");

  it("a fire whose event could not be queued is removed, and the next scan queues it", async () => {
    await makeTask(fx, { dueDate: new Date(now.getTime() + 24 * HOUR_MS) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const failing = recordingQueue();
    failing.failNext();

    const firstFires = await runTimedScan(prisma, { now, queue: failing.queue });

    expect(firstFires).toBe(0);
    expect(jobsFor(failing.jobs, rule.ruleId)).toHaveLength(0);
    expect(await prisma.workflowTimedFire.count({ where: { ruleId: rule.ruleId } })).toBe(0);

    const working = recordingQueue();
    const secondFires = await runTimedScan(prisma, { now, queue: working.queue });

    expect(secondFires).toBe(1);
    expect(jobsFor(working.jobs, rule.ruleId)).toHaveLength(1);
    expect(await prisma.workflowTimedFire.count({ where: { ruleId: rule.ruleId } })).toBe(1);
  });

  it("a create that fails part way leaves no record for the rule, and the next scan queues every fire (point 2)", async () => {
    await makeTask(fx, { dueDate: new Date(now.getTime() + 20 * HOUR_MS) });
    const later = await makeTask(fx, { dueDate: new Date(now.getTime() + 24 * HOUR_MS) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const realCreate = prisma.workflowTimedFire.create.bind(prisma.workflowTimedFire);
    vi.spyOn(prisma.workflowTimedFire, "create").mockImplementation(((args: { data: { taskId: string } }) =>
      args.data.taskId === later.id ? Promise.reject(new Error("disk full")) : realCreate(args as never)) as never);
    const failing = recordingQueue();

    await runTimedScan(prisma, { now, queue: failing.queue });

    // The record made for the earlier task before the failure is removed too.
    expect(jobsFor(failing.jobs, rule.ruleId)).toHaveLength(0);
    expect(await prisma.workflowTimedFire.count({ where: { ruleId: rule.ruleId } })).toBe(0);

    vi.restoreAllMocks();
    const working = recordingQueue();
    const fires = await runTimedScan(prisma, { now, queue: working.queue });

    expect(fires).toBe(2);
    expect(jobsFor(working.jobs, rule.ruleId)).toHaveLength(2);
  });

  it("one rule gets at most 500 new fires per scan, and the rest come on the next scan (point 6)", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    await prisma.task.createMany({
      data: Array.from({ length: MAX_NEW_FIRES_PER_RULE + 1 }, (_, index) => ({
        workspaceId: fx.workspaceId,
        projectId: fx.alpha,
        title: `Bulk task ${index}`,
        status: "todo",
        creatorId: fx.ownerId,
        sectionId: fx.sectionA,
        dueDate: new Date(now.getTime() + (60 + index) * MINUTE_MS),
      })),
    });

    const first = recordingQueue();
    expect(await runTimedScan(prisma, { now, queue: first.queue })).toBe(MAX_NEW_FIRES_PER_RULE);
    expect(jobsFor(first.jobs, rule.ruleId)).toHaveLength(MAX_NEW_FIRES_PER_RULE);

    const second = recordingQueue();
    expect(await runTimedScan(prisma, { now, queue: second.queue })).toBe(1);
    expect(jobsFor(second.jobs, rule.ruleId)).toHaveLength(1);
  });

  it("a workspace is scanned at most every four minutes", async () => {
    await makeTask(fx, { dueDate: new Date(now.getTime() + 24 * HOUR_MS) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const { queue, jobs } = recordingQueue();
    const scanned = new Map([[fx.workspaceId, new Date(now.getTime() - MINUTE_MS)]]);

    expect(await runTimedScan(prisma, { now, queue, scanned })).toBe(0);
    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(0);
    expect(scanned.get(fx.workspaceId)?.getTime()).toBe(now.getTime() - MINUTE_MS);

    scanned.set(fx.workspaceId, new Date(now.getTime() - 6 * MINUTE_MS));
    expect(await runTimedScan(prisma, { now, queue, scanned })).toBe(1);
    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(1);
    expect(scanned.get(fx.workspaceId)?.getTime()).toBe(now.getTime());
  });

  it("a workspace whose scan fails is not marked as scanned, and is scanned on the next tick", async () => {
    await makeTask(fx, { dueDate: new Date(now.getTime() + 24 * HOUR_MS) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const { queue, jobs } = recordingQueue();
    const scanned = new Map<string, Date>();

    vi.spyOn(prisma.task, "findMany").mockRejectedValueOnce(new Error("scan read failed"));
    expect(await runTimedScan(prisma, { now, queue, scanned })).toBe(0);
    expect(scanned.has(fx.workspaceId)).toBe(false);
    vi.restoreAllMocks();

    expect(await runTimedScan(prisma, { now, queue, scanned })).toBe(1);
    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(1);
    expect(scanned.get(fx.workspaceId)?.getTime()).toBe(now.getTime());
  });
});

describe("re-enabling a schedule (ruling 5)", () => {
  const LONDON = { frequency: "daily" as const, time: "09:00", timeZone: "Europe/London" };

  it("turning a schedule rule on recomputes its next occurrence from now", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "schedule", config: LONDON } });
    await prisma.workflowRule.update({
      where: { id: rule.ruleId },
      data: { isActive: false, nextRunAt: at("2026-12-01T09:00:00Z") },
    });

    const { setRuleState } = await import("../../services/workflow/workflow.service.js");
    const result = await setRuleState(prisma, rule.workflowId, rule.ruleId, fx.ownerId, true);
    expect("data" in result).toBe(true);

    const row = await prisma.workflowRule.findUniqueOrThrow({ where: { id: rule.ruleId } });
    expect(row.isActive).toBe(true);
    expect(row.nextRunAt?.toISOString()).toBe(workflowV2.nextOccurrence(LONDON, new Date()).toISOString());
  });

  it("turning a workflow on recomputes the next occurrence of its active schedule rules", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "schedule", config: LONDON } });
    await prisma.workflow.update({ where: { id: rule.workflowId }, data: { isActive: false } });
    await prisma.workflowRule.update({ where: { id: rule.ruleId }, data: { nextRunAt: at("2026-12-01T09:00:00Z") } });

    const { updateWorkflow } = await import("../../services/workflow/workflow.service.js");
    const result = await updateWorkflow(prisma, rule.workflowId, fx.ownerId, { isActive: true });
    expect("error" in result).toBe(false);

    const row = await prisma.workflowRule.findUniqueOrThrow({ where: { id: rule.ruleId } });
    expect(row.nextRunAt?.getTime() ?? 0).toBeGreaterThan(Date.now());
  });
});

describe("the tick's due-date scan cadence", () => {
  it("the tick scans every four minutes, not on every tick", async () => {
    const now = at("2027-03-01T10:00:00Z");
    await makeTask(fx, { dueDate: new Date(now.getTime() + 24 * HOUR_MS) });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    const { queue, jobs } = recordingQueue();

    const recent: TickState = { scannedAt: new Map([[fx.workspaceId, new Date(now.getTime() - MINUTE_MS)]]) };
    const early = await runScheduleTick(prisma, { now, queue, state: recent });
    expect(early.timedFires).toBe(0);
    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(0);

    const stale: TickState = { scannedAt: new Map([[fx.workspaceId, new Date(now.getTime() - 6 * MINUTE_MS)]]) };
    await runScheduleTick(prisma, { now, queue, state: stale });
    expect(jobsFor(jobs, rule.ruleId)).toHaveLength(1);
    expect(stale.scannedAt.get(fx.workspaceId)?.getTime()).toBe(now.getTime());
  });
});
