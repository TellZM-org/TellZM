import type { Prisma, RunStatus } from "@prisma/client";
import { prisma } from "@axon/db";
import { reportError } from "../lib/instrument.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { mcpRetentionQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";

/**
 * Nightly log-retention worker (spec 078 T133, privacy promise P11; spec 080 T095).
 *
 * Prunes OPERATIONAL log tables and never touches RECORD tables.
 * The two full lists live in specs/078-market-launch-readiness/data-model.md
 * §"Log retention":
 *
 *   Operational (pruned): assistant invocations, workflow runs, workflow timed
 *   fires and notices, integration sync logs, webhook deliveries, data-API
 *   access logs, formula execution logs, page automation logs.
 *
 *   Customer history (kept; removed with its parent): ActivityLog,
 *   BaseRecordActivity, SpaceActivity, SpaceVisit, PageView, ProcessErrorLog.
 *
 *   Record (kept, never pruned here): BillingEvent, BillingAuditLog,
 *   PermissionAuditLog, UserArchivalAudit, OwnershipTransfer, DraftAdminAudit,
 *   AuthPolicyViolation, ProcessOwnerHistory, ProcessMetricSnapshot.
 *
 * Windows:
 *   - assistant invocations: MCP_RETENTION_DAYS (default 90), batches of 5,000;
 *   - workflow runs (spec 080 R8/R12): status NOT_MATCHED after 7 days; every
 *     other status after LOG_RETENTION_DAYS (default 90); a RUNNING or WAITING
 *     run is never deleted. Batches of 5,000, oldest first. A run's step
 *     effects go with it (WorkflowStepEffect is onDelete: Cascade);
 *   - workflow timed fires after 90 days; workflow notices after 30 days;
 *   - everything else: LOG_RETENTION_DAYS, one deleteMany each.
 *
 * A large burst of activity must not exceed Postgres's lock budget, so the
 * big tables are deleted in batches. A failure on one table is reported and
 * does not stop the others.
 *
 * Schedule: the worker registers a repeatable job on the `mcp-retention`
 * queue that fires once every 24 hours.
 */

const RETENTION_DAYS = Number.parseInt(
  process.env["MCP_RETENTION_DAYS"] ?? "90",
  10,
);
const LOG_RETENTION_DAYS = Number.parseInt(
  process.env["LOG_RETENTION_DAYS"] ?? "90",
  10,
);
const BATCH_SIZE = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const REPEAT_EVERY_MS = 24 * 60 * 60 * 1000; // 24h
const NOT_MATCHED_RUN_DAYS = 7;

/** Days a NOT_MATCHED run is kept: min(7, LOG_RETENTION_DAYS) (fix round 26a). */
export function notMatchedKeepDays(logRetentionDays: number): number {
  return Math.min(NOT_MATCHED_RUN_DAYS, logRetentionDays);
}
const TIMED_FIRE_DAYS = 90;
const NOTICE_DAYS = 30;
/** Live runs: never deleted, whatever their age. */
const LIVE_RUN_STATUSES: RunStatus[] = ["RUNNING", "WAITING"];

export type RetentionOptions = {
  /** Rows per delete batch. Default 5,000; tests pass a small number. */
  batchSize?: number;
};

/** What one sweep works from: the clock, the operational-log cutoff and the batch size. */
type Sweep = {
  now: Date;
  /** LOG_RETENTION_DAYS ago. */
  logCutoff: Date;
  /**
   * NOT_MATCHED runs are kept for min(7, LOG_RETENTION_DAYS) days (fix round 26a): a shorter operator setting
   * shortens this window too, and the 7-day window never outlives the operational log setting.
   */
  notMatchedCutoff: Date;
  batchSize: number;
};

/** One operational table: its name and how one sweep prunes it (returns the rows deleted). */
type LogTarget = { model: string; prune: (sweep: Sweep) => Promise<number> };

// NOT in this list, on purpose: ActivityLog, BaseRecordActivity, SpaceActivity,
// SpaceVisit, PageView and ProcessErrorLog. They are the history customers
// read in the product (task and record history, the space feed, page view
// figures, errors logged against a process), not logs of the system's own
// operation. They go when their parent is deleted.
//
// WorkflowStepEffect is not listed: it is a child of WorkflowRun and cascades.
const OPERATIONAL_LOGS: LogTarget[] = [
  { model: "WorkflowRun", prune: pruneWorkflowRuns },
  { model: "WorkflowTimedFire", prune: pruneWorkflowTimedFires },
  { model: "WorkflowNotice", prune: pruneWorkflowNotices },
  { model: "IntegrationSyncLog", prune: (s) => prisma.integrationSyncLog.deleteMany({ where: { startedAt: { lt: s.logCutoff } } }).then((r) => r.count) },
  { model: "WebhookDelivery", prune: (s) => prisma.webhookDelivery.deleteMany({ where: { createdAt: { lt: s.logCutoff } } }).then((r) => r.count) },
  { model: "DataTableApiAccessLog", prune: (s) => prisma.dataTableApiAccessLog.deleteMany({ where: { at: { lt: s.logCutoff } } }).then((r) => r.count) },
  { model: "FormulaExecutionLog", prune: (s) => prisma.formulaExecutionLog.deleteMany({ where: { at: { lt: s.logCutoff } } }).then((r) => r.count) },
  { model: "PageAutomationLog", prune: (s) => prisma.pageAutomationLog.deleteMany({ where: { executedAt: { lt: s.logCutoff } } }).then((r) => r.count) },
];

export type RetentionFailure = { model: string; message: string };
export type RetentionResult = {
  deleted: number;
  byModel: Record<string, number>;
  failures: RetentionFailure[];
  cutoff: string;
};

function recordFailure(
  model: string,
  err: unknown,
  failures: RetentionFailure[],
): void {
  const message = err instanceof Error ? err.message : String(err);
  failures.push({ model, message });
  // eslint-disable-next-line no-console
  console.error(`[mcp-retention] prune of ${model} failed:`, err);
  try {
    reportError(err instanceof Error ? err : new Error(message), {
      tags: { worker: "mcp-retention", model },
    });
  } catch {
    // reporting must never break the sweep
  }
}

/** Deletes the rows `findIds` returns, a batch at a time, until a batch comes back short.
 * Returns the number of rows deleted. */
async function deleteInBatches(
  findIds: (take: number) => Promise<string[]>,
  deleteIds: (ids: string[]) => Promise<number>,
  batchSize: number,
): Promise<number> {
  let total = 0;
  while (true) {
    const ids = await findIds(batchSize);
    if (ids.length === 0) break;
    total += await deleteIds(ids);
    if (ids.length < batchSize) break;
  }
  return total;
}

/** Deletes the WorkflowRun rows matching `where`, oldest first, in batches. */
async function deleteRunsWhere(where: Prisma.WorkflowRunWhereInput, batchSize: number): Promise<number> {
  return deleteInBatches(
    async (take) =>
      (await prisma.workflowRun.findMany({ where, select: { id: true }, orderBy: { startedAt: "asc" }, take })).map((r) => r.id),
    async (ids) => (await prisma.workflowRun.deleteMany({ where: { id: { in: ids } } })).count,
    batchSize,
  );
}

/** Workflow runs (spec 080 R8/R12): NOT_MATCHED after 7 days, every other finished
 * status after LOG_RETENTION_DAYS, RUNNING and WAITING never. */
async function pruneWorkflowRuns(sweep: Sweep): Promise<number> {
  const notMatched = await deleteRunsWhere(
    { status: "NOT_MATCHED", startedAt: { lt: sweep.notMatchedCutoff } },
    sweep.batchSize,
  );
  const others = await deleteRunsWhere(
    { status: { notIn: [...LIVE_RUN_STATUSES, "NOT_MATCHED"] }, startedAt: { lt: sweep.logCutoff } },
    sweep.batchSize,
  );
  return notMatched + others;
}

/** Timed fires (spec 080 R9): once a task's due date has passed the row only dedupes a fire
 * that can no longer happen again. */
async function pruneWorkflowTimedFires(sweep: Sweep): Promise<number> {
  const cutoff = new Date(sweep.now.getTime() - TIMED_FIRE_DAYS * DAY_MS);
  return deleteInBatches(
    async (take) =>
      (await prisma.workflowTimedFire.findMany({ where: { firedAt: { lt: cutoff } }, select: { id: true }, orderBy: { firedAt: "asc" }, take })).map((r) => r.id),
    async (ids) => (await prisma.workflowTimedFire.deleteMany({ where: { id: { in: ids } } })).count,
    sweep.batchSize,
  );
}

/** Owner notices (spec 080): a dedupe row for a notice already sent. */
async function pruneWorkflowNotices(sweep: Sweep): Promise<number> {
  const cutoff = new Date(sweep.now.getTime() - NOTICE_DAYS * DAY_MS);
  return deleteInBatches(
    async (take) =>
      (await prisma.workflowNotice.findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true }, orderBy: { createdAt: "asc" }, take })).map((r) => r.id),
    async (ids) => (await prisma.workflowNotice.deleteMany({ where: { id: { in: ids } } })).count,
    sweep.batchSize,
  );
}

/** Batched sweep of MCPToolInvocation (assistant invocations): delete in
 * batches so a single pass never exceeds Postgres's lock budget, even after a
 * large burst of activity, with a safety cap so a misconfigured window can't
 * pin the worker indefinitely. */
async function pruneMcpInvocations(
  cutoff: Date,
  byModel: Record<string, number>,
  failures: RetentionFailure[],
): Promise<void> {
  let totalDeleted = 0;
  try {
    // Delete in batches to avoid locking the table for too long at once.
    while (true) {
      const candidates = await prisma.mCPToolInvocation.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true },
        take: BATCH_SIZE,
      });
      if (candidates.length === 0) break;
      const result = await prisma.mCPToolInvocation.deleteMany({
        where: { id: { in: candidates.map((c) => c.id) } },
      });
      totalDeleted += result.count;
      // Safety cap: stop after 50 batches so a misconfigured retention
      // window can't pin the worker indefinitely.
      if (totalDeleted >= BATCH_SIZE * 50) break;
    }
  } catch (err) {
    recordFailure("MCPToolInvocation", err, failures);
  }
  if (totalDeleted > 0) byModel["MCPToolInvocation"] = totalDeleted;
}

// Exported so a test or admin route can run a single pass on demand.
export async function runRetentionSweepNow(options: RetentionOptions = {}): Promise<RetentionResult> {
  const now = new Date();
  const batchSize = options.batchSize ?? BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError(`batchSize must be a positive integer, got ${batchSize}`);
  }
  const mcpCutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
  const sweep: Sweep = {
    now,
    logCutoff: new Date(now.getTime() - LOG_RETENTION_DAYS * DAY_MS),
    notMatchedCutoff: new Date(now.getTime() - notMatchedKeepDays(LOG_RETENTION_DAYS) * DAY_MS),
    batchSize,
  };
  const byModel: Record<string, number> = {};
  const failures: RetentionFailure[] = [];

  await pruneMcpInvocations(mcpCutoff, byModel, failures);
  for (const target of OPERATIONAL_LOGS) {
    try {
      const deleted = await target.prune(sweep);
      if (deleted > 0) byModel[target.model] = deleted;
    } catch (err) {
      recordFailure(target.model, err, failures);
    }
  }

  const deleted = Object.values(byModel).reduce((s, c) => s + c, 0);
  if (deleted > 0 || failures.length > 0) {
    // eslint-disable-next-line no-console
    console.log(
      `[mcp-retention] job sweep deleted=${deleted} failures=${failures.length} cutoff=${sweep.logCutoff.toISOString()}`,
      byModel,
    );
  }
  return { deleted, byModel, failures, cutoff: sweep.logCutoff.toISOString() };
}

const worker = createWorker("mcp-retention", async () => runRetentionSweepNow());

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).

// Schedule the repeatable job on boot. BullMQ dedupes via `jobId`, so
// calling this on every process restart is safe — the same repeatable
// template is reused rather than duplicated.
fireAndForget(
  mcpRetentionQueue.add(
    "mcp-retention-daily",
    { kind: "retention-sweep" },
    {
      jobId: "mcp-retention-daily",
      repeat: { every: REPEAT_EVERY_MS },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  ),
  "mcp-retention:boot-schedule",
);

export default worker;
