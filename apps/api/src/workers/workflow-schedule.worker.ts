import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@axon/db";
import { workflowV2 } from "@axon/shared-types";
import { Redis } from "ioredis";
import { redisConnection, workflowRulesQueue, workflowScheduleQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { reportError } from "../lib/instrument.js";
import { workflowJobId } from "../lib/workflow/job-ids.js";
import { LEASE_TTL_MS, redisRunLease, type RunLease } from "../lib/workflow/run-lease.js";
import { RULE_DELETED, RULE_OFF, WORKFLOW_OFF } from "../services/workflow/run-reasons.js";
import {
  publishWorkflowEvents,
  RUN_JOB_NAME,
  RUN_JOB_OPTIONS,
  type WorkflowEvent,
  type WorkflowQueue,
} from "../services/workflow/events.js";
import { finishRun, findLostWaitingRuns, findStaleRunningRuns, STALE_RUN_MS } from "../services/workflow/run.service.js";
import { cancelWaitingRuns } from "../services/workflow/waiting-runs.js";

// The workflow schedule tick (spec 080, T058 and T059, R9 and R10). One repeatable job, every
// 60 seconds, does three things:
//   a. scheduled rules: each due occurrence is published once, and nextRunAt moves on in the
//      same write, so a second tick at the same time finds nothing;
//   b. stale RUNNING runs: a run whose job was lost is enqueued again, with its origin, and the
//      runner resumes it; waiting runs (T121) whose resume job was lost are enqueued again the same
//      way, and the waiting runs of a rule or workflow that is off or deleted are cancelled;
//   c. due-soon and overdue tasks, per workspace every four minutes (with the 60 s tick, a fire lands within 5 minutes of its time, SC-005): each (rule, task, due date,
//      kind) fires once, recorded in WorkflowTimedFire before its event is queued, and removed
//      again if the queueing fails, so the next scan retries it.

/** The repeatable tick's interval. */
export const TICK_EVERY_MS = 60_000;
/** How often a workspace's due-date scan runs (T059). */
export const TIMED_SCAN_EVERY_MS = 4 * 60_000;
/** Due schedule rules are read this many at a time. */
export const SCHEDULE_BATCH_SIZE = 50;
/** An occurrence this much later than its time is skipped, not run (FR-002). */
export const LATE_OCCURRENCE_MS = 60 * 60_000;
/** An overdue rule looks back this far at most, so a scan that was down for a day still catches up. */
export const OVERDUE_LOOKBACK_MS = 24 * 60 * 60_000;
/** New due-date fires one rule gets in one scan. The rest come on the next scan. */
export const MAX_NEW_FIRES_PER_RULE = 500;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 86_400_000;
const MAX_DUE_SOON_DAYS = 30;

/**
 * The tick's memory: when each workspace's due-date scan last succeeded. A workspace whose scan
 * failed keeps its old entry, so it is scanned again on the next tick.
 */
export type TickState = { scannedAt: Map<string, Date> };
export type TickDeps = {
  /** The tick's instant. Defaults to the current time; tests pass a fixed one. */
  now?: Date;
  /** The queue the jobs go to. Defaults to the real `workflow-rules` queue. */
  queue?: WorkflowQueue;
  /** The due-date scan's memory. The process keeps one; tests pass their own. */
  state?: TickState;
  /**
   * The run lease a cancel of a stale run takes first (the runner's lease). Without it the cancel runs
   * unleased, as the runner does when there is no lease store (tests, or a process with no Redis).
   */
  lease?: RunLease;
};

export type TickSummary = { scheduled: number; skippedLate: number; resumed: number; timedFires: number };

type WorkflowJob = Parameters<WorkflowQueue["addBulk"]>[0][number];

const processState: TickState = { scannedAt: new Map() };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `config` of a stored `{ type, config }` trigger. */
function configOf(trigger: unknown): unknown {
  return isRecord(trigger) ? trigger["config"] : undefined;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

// ─── a. Scheduled rules ─────────────────────────────────────────────────────

type DueRow = {
  id: string;
  trigger: unknown;
  nextRunAt: Date | null;
  workflow: { workspaceId: string; projectId: string | null };
};

/**
 * Publishes the due occurrence of one schedule rule, then moves nextRunAt to the next occurrence.
 * The publish comes first: nextRunAt moves on only when the publish reports no error, so a failed
 * publish leaves the occurrence due and the next tick retries it (the deterministic event id
 * dedupes a publish that went through). An occurrence more than an hour late is skipped, not
 * published. The move is a compare-and-set on the old nextRunAt, so only one tick advances a given
 * occurrence, even with two API replicas.
 */
async function fireScheduledRule(
  prisma: PrismaClient,
  row: DueRow,
  now: Date,
  queue: WorkflowQueue,
): Promise<"published" | "skipped-late" | "failed" | "none"> {
  const due = row.nextRunAt;
  if (due === null) return "none";

  const parsed = workflowV2.ScheduleConfigSchema.safeParse(configOf(row.trigger));
  if (!parsed.success) {
    reportError(new Error("schedule rule has an invalid schedule config"), {
      tags: { area: "workflow-schedule", reason: "invalid-config" },
      extra: { ruleId: row.id },
    });
    await prisma.workflowRule.update({ where: { id: row.id }, data: { nextRunAt: null } });
    return "none";
  }

  const late = now.getTime() - due.getTime() > LATE_OCCURRENCE_MS;
  const next = workflowV2.nextOccurrence(parsed.data, late ? now : due);
  const advance = (): Promise<{ count: number }> =>
    prisma.$transaction((tx) =>
      tx.workflowRule.updateMany({ where: { id: row.id, nextRunAt: due }, data: { nextRunAt: next } }),
    );

  if (late) {
    const skipped = await advance();
    if (skipped.count !== 1) return "none";
    console.warn(
      `[workflow-schedule] skipped rule ${row.id}: occurrence ${due.toISOString()} was more than an hour late`,
    );
    return "skipped-late";
  }

  const occurrence = due.toISOString();
  const event: WorkflowEvent = {
    eventId: `sched:${row.id}:${occurrence}`,
    type: "schedule",
    workspaceId: row.workflow.workspaceId,
    projectId: row.workflow.projectId,
    actorId: null,
    item: { kind: "none", id: null },
    data: { scheduledFor: occurrence },
  };
  // Only this rule: a schedule trigger has no filter, so the publisher would otherwise run every
  // schedule rule of the workspace for this occurrence.
  const result = await publishWorkflowEvents(prisma, [event], undefined, { queue, onlyRuleId: row.id });
  if (result.error === true) return "failed";

  const claimed = await advance();
  return claimed.count === 1 ? "published" : "none";
}

async function publishDueSchedules(
  prisma: PrismaClient,
  now: Date,
  queue: WorkflowQueue,
): Promise<{ scheduled: number; skippedLate: number }> {
  let scheduled = 0;
  let skippedLate = 0;
  let after: string | undefined;
  for (;;) {
    const batch: DueRow[] = await prisma.workflowRule.findMany({
      where: {
        triggerType: "schedule",
        isActive: true,
        pausedReason: null,
        schemaVersion: 2,
        nextRunAt: { lte: now },
        workflow: { isActive: true },
        id: after === undefined ? undefined : { gt: after },
      },
      select: {
        id: true,
        trigger: true,
        nextRunAt: true,
        workflow: { select: { workspaceId: true, projectId: true } },
      },
      orderBy: { id: "asc" },
      take: SCHEDULE_BATCH_SIZE,
    });
    for (const row of batch) {
      try {
        const outcome = await fireScheduledRule(prisma, row, now, queue);
        if (outcome === "published") scheduled += 1;
        if (outcome === "skipped-late") skippedLate += 1;
      } catch (err) {
        reportError(err, { tags: { area: "workflow-schedule", reason: "schedule-rule" }, extra: { ruleId: row.id } });
      }
    }
    if (batch.length < SCHEDULE_BATCH_SIZE) return { scheduled, skippedLate };
    after = batch[batch.length - 1]?.id;
  }
}

// ─── b. Stale RUNNING runs ──────────────────────────────────────────────────

/**
 * Enqueues again each RUNNING run whose job was lost (findStaleRunningRuns), with the origin the
 * run stored, so a chained run keeps its chain. The job id is keyed by the sweep's minute, so a
 * run that goes stale again later is not dropped by BullMQ's dedupe.
 */
async function resumeStaleRuns(prisma: PrismaClient, now: Date, queue: WorkflowQueue): Promise<number> {
  const stale = await findStaleRunningRuns(prisma, undefined, now);
  const minute = now.toISOString().slice(0, 16);
  const jobs: WorkflowJob[] = [];
  for (const run of stale) {
    if (run.event === null) {
      reportError(new Error("stale run has no readable event"), {
        tags: { area: "workflow-schedule", reason: "stale-run-event" },
        extra: { runId: run.runId },
      });
      continue;
    }
    jobs.push({
      name: RUN_JOB_NAME,
      data: { ruleId: run.ruleId, eventId: run.eventId, event: run.event, origin: run.origin },
      opts: { jobId: workflowJobId("resume", "stale", run.runId, minute), ...RUN_JOB_OPTIONS },
    });
  }
  if (jobs.length > 0) await queue.addBulk(jobs);
  return jobs.length;
}

/**
 * Runs `work` under the run's lease, when there is a lease store: a run another job holds is left
 * alone (false). A lease store that throws runs the work unleased, as the runner does (true).
 */
async function underLease(lease: RunLease | undefined, runId: string, work: () => Promise<void>): Promise<boolean> {
  if (lease === undefined) {
    await work();
    return true;
  }
  const token = randomUUID();
  let held: boolean;
  try {
    held = (await lease.acquire(runId, token, LEASE_TTL_MS)) === "acquired";
  } catch {
    await work();
    return true;
  }
  if (!held) return false;
  try {
    await work();
  } finally {
    await lease.release(runId, token);
  }
  return true;
}

/**
 * Cancels each RUNNING run that has been stale for a while and whose rule was deleted, or whose rule
 * or workflow is now off. The stale query does not resume these runs, so without this they would stay
 * RUNNING for good. Oldest first. A run another job holds the lease of is left to that job.
 */
async function cancelInactiveStaleRuns(prisma: PrismaClient, now: Date, lease?: RunLease): Promise<number> {
  const rows = await prisma.workflowRun.findMany({
    where: {
      status: "RUNNING",
      startedAt: { lt: new Date(now.getTime() - STALE_RUN_MS) },
      resumeAt: null,
      OR: [{ ruleId: null }, { rule: { isActive: false } }, { workflow: { isActive: false } }],
    },
    select: {
      id: true,
      startedAt: true,
      ruleId: true,
      rule: { select: { isActive: true } },
      workflow: { select: { isActive: true } },
    },
    orderBy: { startedAt: "asc" },
    take: 100,
  });
  let cancelled = 0;
  for (const row of rows) {
    const error = row.ruleId === null ? RULE_DELETED : row.rule?.isActive === false ? RULE_OFF : WORKFLOW_OFF;
    const ran = await underLease(lease, row.id, async () => {
      await finishRun(prisma, row.id, {
        status: "CANCELLED",
        finishedAt: now,
        durationMs: now.getTime() - row.startedAt.getTime(),
        error,
      });
    });
    if (ran) cancelled += 1;
  }
  return cancelled;
}

// ─── b2. Waiting runs (T121, R10) ───────────────────────────────────────────

/**
 * Enqueues again the resume job of each WAITING run whose resume time passed more than five minutes ago (the job was
 * lost). The job id is the wait's own, so a resume job still in the queue dedupes the enqueue, and the resume's claim
 * makes a second one harmless. Runs whose rule or workflow is off are cancelled by cancelInactiveWaitingRuns instead.
 */
async function resumeLostWaitingRuns(prisma: PrismaClient, now: Date, queue: WorkflowQueue): Promise<number> {
  const lost = await findLostWaitingRuns(prisma, now);
  const jobs: WorkflowJob[] = [];
  for (const run of lost) {
    if (run.event === null) {
      reportError(new Error("waiting run has no readable event"), {
        tags: { area: "workflow-schedule", reason: "waiting-run-event" },
        extra: { runId: run.runId },
      });
      continue;
    }
    jobs.push({
      name: RUN_JOB_NAME,
      data: { ruleId: run.ruleId, eventId: run.eventId, event: run.event, origin: run.origin, resumeStepId: run.stepId },
      opts: { jobId: workflowJobId("resume", run.runId, run.stepId), ...RUN_JOB_OPTIONS },
    });
  }
  if (jobs.length > 0) await queue.addBulk(jobs);
  return jobs.length;
}

/**
 * Cancels each WAITING run whose rule was deleted, or whose rule or workflow is now off. A resume would cancel these
 * too, but only once its time comes; the hooks that switch a rule off cancel at once, and this catches the rest.
 */
async function cancelInactiveWaitingRuns(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.workflowRun.findMany({
    where: {
      status: "WAITING",
      OR: [{ ruleId: null }, { rule: { isActive: false } }, { workflow: { isActive: false } }],
    },
    select: { id: true, ruleId: true, rule: { select: { isActive: true } } },
    orderBy: { startedAt: "asc" },
    take: 100,
  });
  let cancelled = 0;
  for (const row of rows) {
    const reason = row.ruleId === null ? RULE_DELETED : row.rule?.isActive === false ? RULE_OFF : WORKFLOW_OFF;
    cancelled += await cancelWaitingRuns(prisma, { id: row.id }, reason);
  }
  return cancelled;
}

// ─── c. Due-soon and overdue tasks (T059) ───────────────────────────────────

type TimedKind = "due_soon" | "overdue";

type TimedRule = {
  id: string;
  kind: TimedKind;
  workspaceId: string;
  projectId: string | null;
  /** The rule's last save or switch. An overdue rule ignores due dates from before it. */
  updatedAt: Date;
  /** The due-soon day count; null for an overdue rule. */
  days: number | null;
};

type TimedTask = { id: string; projectId: string; dueDate: Date };

function timedRuleOf(row: {
  id: string;
  triggerType: string;
  trigger: unknown;
  updatedAt: Date;
  workflow: { workspaceId: string; projectId: string | null };
}): TimedRule | null {
  const scope = {
    id: row.id,
    workspaceId: row.workflow.workspaceId,
    projectId: row.workflow.projectId,
    updatedAt: row.updatedAt,
  };
  if (row.triggerType === "task.overdue") return { ...scope, kind: "overdue", days: null };
  if (row.triggerType !== "task.due_soon") return null;
  const config = configOf(row.trigger);
  const days = isRecord(config) ? config["days"] : undefined;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_DUE_SOON_DAYS) return null;
  return { ...scope, kind: "due_soon", days };
}

/**
 * The kind a task's due date fires a rule of this kind for, or null when it is outside the rule's
 * window. Due soon: within the chosen days ahead. Overdue: passed since the later of the rule's last
 * save and 24 hours ago, and not after now. A rule switched on does not fire for tasks that were
 * overdue before then; a scan that was down for up to a day still catches up.
 */
function matchingKind(rule: TimedRule, due: Date, now: Date): TimedKind | null {
  const at = due.getTime();
  if (rule.kind === "due_soon") {
    if (rule.days === null) return null;
    return at >= now.getTime() && at <= now.getTime() + rule.days * DAY_MS ? "due_soon" : null;
  }
  const from = Math.max(rule.updatedAt.getTime(), now.getTime() - OVERDUE_LOOKBACK_MS);
  return at >= from && at <= now.getTime() ? "overdue" : null;
}

function fireKey(ruleId: string, taskId: string, dueDate: Date, kind: string): string {
  return `${ruleId}|${taskId}|${dueDate.toISOString()}|${kind}`;
}

function timedEvent(rule: TimedRule, task: TimedTask, kind: TimedKind): WorkflowEvent {
  return {
    eventId: `timed:${kind}:${rule.id}:${task.id}:${task.dueDate.toISOString()}`,
    type: kind === "due_soon" ? "task.due_soon" : "task.overdue",
    workspaceId: rule.workspaceId,
    projectId: task.projectId,
    actorId: null,
    item: { kind: "task", id: task.id },
    data: kind === "due_soon" ? { days: rule.days } : {},
  };
}

/**
 * One workspace's rules against its tasks. Tasks are read once for the widest window. Each rule's
 * fires are recorded (WorkflowTimedFire, unique) before its events are queued; if the queueing
 * reports an error, those records are removed, so the next scan retries them. Returns the number
 * of fires that stayed. Throws when the workspace's read fails.
 */
async function scanWorkspace(
  prisma: PrismaClient,
  rules: TimedRule[],
  now: Date,
  queue: WorkflowQueue,
): Promise<number> {
  const workspaceId = rules[0]?.workspaceId;
  if (workspaceId === undefined) return 0;
  const maxDays = Math.max(0, ...rules.map((rule) => rule.days ?? 0));
  // Completed tasks are left out in SQL, so a workspace's finished work is not read into memory.
  const rows = await prisma.task.findMany({
    where: {
      workspaceId,
      deletedAt: null,
      dueDate: {
        gte: new Date(now.getTime() - OVERDUE_LOOKBACK_MS),
        lte: new Date(now.getTime() + maxDays * DAY_MS),
      },
      NOT: workflowV2.COMPLETED_STATUSES.map((status) => ({
        status: { equals: status, mode: Prisma.QueryMode.insensitive },
      })),
    },
    select: { id: true, projectId: true, dueDate: true },
    orderBy: { dueDate: "asc" },
  });
  const tasks: TimedTask[] = rows.flatMap((task) =>
    task.dueDate === null ? [] : [{ id: task.id, projectId: task.projectId, dueDate: task.dueDate }],
  );
  if (tasks.length === 0) return 0;

  const existing = await prisma.workflowTimedFire.findMany({
    where: { ruleId: { in: rules.map((rule) => rule.id) }, taskId: { in: tasks.map((task) => task.id) } },
    select: { ruleId: true, taskId: true, dueDate: true, kind: true },
  });
  const fired = new Set(existing.map((fire) => fireKey(fire.ruleId, fire.taskId, fire.dueDate, fire.kind)));

  let fires = 0;
  for (const rule of rules) {
    // The rule's new fires, earliest due first, at most MAX_NEW_FIRES_PER_RULE. The rest come on a later scan.
    const batch: Array<{ task: TimedTask; kind: TimedKind }> = [];
    for (const task of tasks) {
      if (batch.length >= MAX_NEW_FIRES_PER_RULE) break;
      if (rule.projectId !== null && rule.projectId !== task.projectId) continue;
      const kind = matchingKind(rule, task.dueDate, now);
      if (kind === null) continue;
      if (fired.has(fireKey(rule.id, task.id, task.dueDate, kind))) continue;
      batch.push({ task, kind });
    }
    if (batch.length === 0) continue;

    // One record at a time, so each id is known. A record made before a failure is removed again,
    // so the next scan finds its occurrence rather than finding it recorded and never queued.
    const pending: Array<{ fireId: string; event: WorkflowEvent }> = [];
    const discard = (): Promise<unknown> =>
      prisma.workflowTimedFire.deleteMany({ where: { id: { in: pending.map((item) => item.fireId) } } });
    for (const { task, kind } of batch) {
      let fireId: string;
      try {
        const row = await prisma.workflowTimedFire.create({
          data: { ruleId: rule.id, taskId: task.id, dueDate: task.dueDate, kind },
        });
        fireId = row.id;
      } catch (err) {
        // Another scan recorded this occurrence first: it is not this scan's to queue.
        if (isUniqueViolation(err)) continue;
        await discard();
        throw err;
      }
      fired.add(fireKey(rule.id, task.id, task.dueDate, kind));
      pending.push({ fireId, event: timedEvent(rule, task, kind) });
    }
    if (pending.length === 0) continue;

    const result = await publishWorkflowEvents(
      prisma,
      pending.map((item) => item.event),
      undefined,
      { queue, onlyRuleId: rule.id },
    );
    if (result.error === true) {
      // The fires were not queued: drop their records, so the next scan finds them again.
      await discard();
      continue;
    }
    fires += pending.length;
  }
  return fires;
}

/**
 * The due-date scan. Each workspace is scanned at most every four minutes, and its entry in `scanned`
 * moves on only when its scan succeeded: a workspace whose scan failed is scanned again on the next
 * tick. Without `scanned`, every workspace is scanned. Returns the number of fires that stayed.
 * A failing workspace is reported and the others still run.
 */
export async function runTimedScan(
  prisma: PrismaClient,
  opts: { now: Date; queue?: WorkflowQueue; scanned?: Map<string, Date> },
): Promise<number> {
  const queue = opts.queue ?? workflowRulesQueue;
  const rows = await prisma.workflowRule.findMany({
    where: {
      triggerType: { in: ["task.due_soon", "task.overdue"] },
      isActive: true,
      pausedReason: null,
      schemaVersion: 2,
      workflow: { isActive: true },
    },
    select: {
      id: true,
      triggerType: true,
      trigger: true,
      updatedAt: true,
      workflow: { select: { workspaceId: true, projectId: true } },
    },
  });

  const byWorkspace = new Map<string, TimedRule[]>();
  for (const row of rows) {
    const rule = timedRuleOf(row);
    if (rule === null) continue;
    const group = byWorkspace.get(rule.workspaceId) ?? [];
    group.push(rule);
    byWorkspace.set(rule.workspaceId, group);
  }

  let fires = 0;
  for (const [workspaceId, rules] of byWorkspace) {
    const last = opts.scanned?.get(workspaceId);
    if (last !== undefined && opts.now.getTime() - last.getTime() < TIMED_SCAN_EVERY_MS) continue;
    try {
      fires += await scanWorkspace(prisma, rules, opts.now, queue);
      opts.scanned?.set(workspaceId, opts.now);
    } catch (err) {
      reportError(err, { tags: { area: "workflow-schedule", reason: "timed-scan" }, extra: { workspaceId } });
    }
  }
  return fires;
}

// ─── The tick ───────────────────────────────────────────────────────────────

/**
 * One tick: scheduled rules, the stale sweep, and the due-date scan of each workspace that is due.
 * Each part is isolated, so a failure in one leaves the others to run.
 */
export async function runScheduleTick(prisma: PrismaClient, deps: TickDeps = {}): Promise<TickSummary> {
  const now = deps.now ?? new Date();
  const queue = deps.queue ?? workflowRulesQueue;
  const state = deps.state ?? processState;
  const summary: TickSummary = { scheduled: 0, skippedLate: 0, resumed: 0, timedFires: 0 };

  try {
    const due = await publishDueSchedules(prisma, now, queue);
    summary.scheduled = due.scheduled;
    summary.skippedLate = due.skippedLate;
  } catch (err) {
    reportError(err, { tags: { area: "workflow-schedule", reason: "schedules" } });
  }

  try {
    await cancelInactiveStaleRuns(prisma, now, deps.lease);
  } catch (err) {
    reportError(err, { tags: { area: "workflow-schedule", reason: "inactive-stale-runs" } });
  }

  try {
    summary.resumed = await resumeStaleRuns(prisma, now, queue);
  } catch (err) {
    reportError(err, { tags: { area: "workflow-schedule", reason: "stale-runs" } });
  }

  try {
    await cancelInactiveWaitingRuns(prisma);
  } catch (err) {
    reportError(err, { tags: { area: "workflow-schedule", reason: "inactive-waiting-runs" } });
  }

  try {
    summary.resumed += await resumeLostWaitingRuns(prisma, now, queue);
  } catch (err) {
    reportError(err, { tags: { area: "workflow-schedule", reason: "lost-resume-jobs" } });
  }

  try {
    summary.timedFires = await runTimedScan(prisma, { now, queue, scanned: state.scannedAt });
  } catch (err) {
    reportError(err, { tags: { area: "workflow-schedule", reason: "timed-scan" } });
  }

  return summary;
}

/** The run lease this process uses, made on first use (one Redis client per process). */
let cachedLease: RunLease | null = null;
function scheduleLease(): RunLease {
  if (cachedLease === null) cachedLease = redisRunLease(new Redis(redisConnection));
  return cachedLease;
}

const worker = createWorker("workflow-schedule", async () => runScheduleTick(prisma, { lease: scheduleLease() }), {
  concurrency: 1,
});

fireAndForget(
  workflowScheduleQueue.upsertJobScheduler("workflow-schedule-tick", { every: TICK_EVERY_MS }),
  "workflow-schedule:register-tick",
);

export { worker };
