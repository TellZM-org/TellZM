import { Prisma, type PrismaClient, type WorkflowRun } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { reportError } from "../../lib/instrument.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import type { EventOrigin, WorkflowJobEvent } from "./events.js";
import { editableWorkflow, listStatusOf, workflowForViewer, type ServiceFailure } from "./workflow.service.js";
import { CANCELLED_BY_PREFIX, runReasonOf } from "./run-reasons.js";
import { publishWorkflowUpdated } from "./socket-emit.js";
import { canOpen, getPageAccess, getProjectAccess, pageWhere, taskWhere, type ProjectAccess } from "../project-access/index.js";

// Run records (spec 080, T025, R8, R12). The runner writes a run through these
// functions and nothing else touches `WorkflowRun` for a run in progress.
//
// - `startRun` creates the row for `(ruleId, eventId)`, or returns the one that
//   exists (the run-once key, R8). A resumed job continues an unfinished run.
// - `recordStep` stores one step's result as it finishes (a read-modify-write of
//   the `steps` list, in a transaction).
// - `finishRun` writes the terminal status once. It also bumps the workflow's
//   `runCount` and `lastRunAt`, in the same transaction, only when the run acted
//   (SUCCESS, PARTIAL or FAILED) and was not already finished, so a run is counted
//   once however many times it is finished.

/** The input column keeps at most this many bytes of the event (R12, FR-029). */
export const INPUT_LIMIT_BYTES = 16 * 1024;

/** Ids of the event fields the summary keeps when it has to shrink. */
const MINIMAL_CHANGED_LIMIT = 50;
/** Each kept field id is cut to this many characters, so the smallest form has a bounded size. */
const MINIMAL_CHANGED_NAME_CHARS = 128;

/** The statuses a run ends in. A run never goes back to RUNNING once one of these is written. */
export type TerminalRunStatus = "SUCCESS" | "PARTIAL" | "FAILED" | "NOT_MATCHED" | "CANCELLED" | "PAUSED_PLAN" | "SKIPPED";

const FINISHED_STATUSES: readonly string[] = [
  "SUCCESS",
  "PARTIAL",
  "FAILED",
  "NOT_MATCHED",
  "CANCELLED",
  "PAUSED_PLAN",
  "SKIPPED",
];

/** Whether a stored status is an end state: no step will run after it. */
export function isTerminal(status: string): boolean {
  return FINISHED_STATUSES.includes(status);
}

/**
 * One step's record in `WorkflowRun.steps`. `outputs` is what later steps may read.
 * `stopOnError` is the step's own setting, kept so a resumed run knows an earlier
 * failure ended the list (delta 06b point 2) and so the status can tell which failure came first.
 */
export type StoredStep = {
  stepId: string;
  kind: "action" | "branch" | "wait";
  type: string;
  status: workflowV2.StepResultStatus;
  plainReason: string | null;
  details: Record<string, unknown> | null;
  outputs: Record<string, unknown>;
  stopOnError: boolean;
  attempt: number;
  startedAt: string | null;
  finishedAt: string | null;
  /**
   * Set on a step that failed temporarily and will run again: the job is retried and the run resumes at
   * this step (T093). Absent on every other record, so a resumed run skips the steps it finished.
   */
  retrying?: boolean;
};

export type StartRunInput = {
  ruleId: string;
  workflowId: string;
  eventId: string;
  event: workflowV2.WorkflowEvent;
  definitionHash: string;
  causedByWorkflowId: string | null;
  /** The job's origin (the chain the run belongs to). Stored in `input`, so a stale resume keeps the chain. */
  origin?: EventOrigin | null;
  startedAt: Date;
};

export type StartRunResult = { run: WorkflowRun; created: boolean };

export type FinishRunInput = {
  status: TerminalRunStatus;
  finishedAt: Date;
  durationMs: number;
  error?: string | null;
  /**
   * The status the run must still have for this write (a conditional update). The cancel passes
   * "WAITING", so a run another job moved in the meantime is not overwritten: the write then
   * returns false. The resume's WAITING → RUNNING claim is claimWaitingRun, the same kind of update.
   */
  expectStatus?: "WAITING";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStepStatus(value: unknown): value is workflowV2.StepResultStatus {
  return (workflowV2.STEP_RESULT_STATUSES as readonly unknown[]).includes(value);
}

function bytesOf(value: unknown): number {
  const text: string | undefined = JSON.stringify(value);
  return Buffer.byteLength(text ?? "", "utf8");
}

/** A value as a JSON column takes it: plain JSON, with undefined keys dropped. */
export function asJson(value: unknown): Prisma.InputJsonValue {
  const text: string | undefined = JSON.stringify(value);
  return JSON.parse(text ?? "null") as Prisma.InputJsonValue;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * The chain notes a step stored (T087): each rule its change could not start, by workflow name and
 * reason. Entries that do not read as a note are dropped.
 */
export function chainStoppedOf(details: Record<string, unknown> | null): { workflowName: string; reason: "depth" | "loop" }[] {
  const raw = details?.["chainStopped"];
  if (!Array.isArray(raw)) return [];
  const notes: { workflowName: string; reason: "depth" | "loop" }[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const workflowName = item["workflowName"];
    const reason = item["reason"];
    if (typeof workflowName !== "string") continue;
    if (reason !== "depth" && reason !== "loop") continue;
    notes.push({ workflowName, reason });
  }
  return notes;
}

function toStoredStep(value: unknown): StoredStep | null {
  if (!isRecord(value)) return null;
  const { stepId, kind, type, status, plainReason, details, outputs, stopOnError, attempt, startedAt, finishedAt, retrying } = value;
  if (typeof stepId !== "string" || typeof type !== "string") return null;
  if (kind !== "action" && kind !== "branch" && kind !== "wait") return null;
  if (!isStepStatus(status)) return null;
  return {
    stepId,
    kind,
    type,
    status,
    plainReason: typeof plainReason === "string" ? plainReason : null,
    details: isRecord(details) ? details : null,
    outputs: isRecord(outputs) ? outputs : {},
    stopOnError: stopOnError === true,
    attempt: typeof attempt === "number" ? attempt : 1,
    startedAt: typeof startedAt === "string" ? startedAt : null,
    finishedAt: typeof finishedAt === "string" ? finishedAt : null,
    ...(retrying === true ? { retrying: true } : {}),
  };
}

/** The steps a run's `steps` column holds, in order. Entries that do not read as a step are dropped. */
export function readSteps(value: Prisma.JsonValue | null): StoredStep[] {
  if (!Array.isArray(value)) return [];
  const steps: StoredStep[] = [];
  for (const item of value) {
    const step = toStoredStep(item);
    if (step !== null) steps.push(step);
  }
  return steps;
}

/**
 * The event as the run's `input` holds it, at most 16 KiB of JSON. The whole event
 * first; then without `data`; then without the states and with a shorter `changed`.
 * A trimmed summary is marked `truncated`.
 */
export function trimmedEventInput(
  event: workflowV2.WorkflowEvent,
  origin: EventOrigin | null = null,
): Prisma.InputJsonValue {
  // The origin is kept whole, under its own key: a resumed run needs its chain (R12, stale resume).
  const originField = origin === null ? {} : { origin };
  const summary = {
    eventId: event.eventId,
    type: event.type,
    workspaceId: event.workspaceId,
    projectId: event.projectId ?? null,
    actorId: event.actorId,
    item: event.item,
    changed: event.changed ?? [],
    before: event.before ?? null,
    after: event.after ?? null,
    data: event.data,
    ...originField,
  };
  if (bytesOf(summary) <= INPUT_LIMIT_BYTES) return asJson(summary);

  const withoutData = { ...summary, data: {}, truncated: true };
  if (bytesOf(withoutData) <= INPUT_LIMIT_BYTES) return asJson(withoutData);

  return asJson({
    eventId: event.eventId,
    type: event.type,
    workspaceId: event.workspaceId,
    projectId: event.projectId ?? null,
    actorId: event.actorId,
    item: event.item,
    changed: (event.changed ?? [])
      .slice(0, MINIMAL_CHANGED_LIMIT)
      .map((name) => name.slice(0, MINIMAL_CHANGED_NAME_CHARS)),
    before: null,
    after: null,
    data: {},
    truncated: true,
    ...originField,
  });
}

/** The run for an event of a rule, or null when none was started. */
export async function getRunByEvent(
  prisma: PrismaClient,
  ruleId: string,
  eventId: string,
): Promise<WorkflowRun | null> {
  return prisma.workflowRun.findUnique({ where: { ruleId_eventId: { ruleId, eventId } } });
}

/**
 * Starts the run of an event, or returns the one already there (R8). Two jobs for
 * the same `(ruleId, eventId)` leave one row: the second insert hits the unique key
 * and reads the first.
 */
export async function startRun(prisma: PrismaClient, input: StartRunInput): Promise<StartRunResult> {
  try {
    const run = await prisma.workflowRun.create({
      data: {
        workflowId: input.workflowId,
        ruleId: input.ruleId,
        eventId: input.eventId,
        eventType: input.event.type,
        itemKind: input.event.item.kind,
        itemId: input.event.item.id,
        actorId: input.event.actorId,
        causedByWorkflowId: input.causedByWorkflowId,
        definitionHash: input.definitionHash,
        status: "RUNNING",
        startedAt: input.startedAt,
        input: trimmedEventInput(input.event, input.origin ?? null),
        steps: asJson([]),
      },
    });
    return { run, created: true };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await getRunByEvent(prisma, input.ruleId, input.eventId);
    if (existing === null) throw err;
    return { run: existing, created: false };
  }
}

/** Stores the condition results of a run, one entry per condition evaluated. */
export async function recordConditionResults(
  prisma: PrismaClient,
  runId: string,
  results: readonly workflowV2.ConditionResult[],
): Promise<void> {
  await prisma.workflowRun.update({
    where: { id: runId },
    data: { conditionResults: asJson(results) },
  });
}

/**
 * Stores one step's result. A step already recorded under the same id is replaced, so
 * a resumed run does not duplicate it. The run row is locked (SELECT … FOR UPDATE)
 * before its `steps` are read, so two writers on one run queue up and neither
 * overwrites the other's entry (delta 06b point 1).
 */
export async function recordStep(prisma: PrismaClient, runId: string, step: StoredStep): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${runId} FOR UPDATE`;
    const row = await tx.workflowRun.findUniqueOrThrow({ where: { id: runId }, select: { steps: true } });
    const steps = readSteps(row.steps);
    const index = steps.findIndex((existing) => existing.stepId === step.stepId);
    if (index === -1) {
      steps.push(step);
    } else {
      steps[index] = step;
    }
    await tx.workflowRun.update({ where: { id: runId }, data: { steps: asJson(steps) } });
  });
}

/** A run still RUNNING this long after it started is stale: no job is working on it (delta 06c point 3). */
export const STALE_RUN_MS = 15 * 60 * 1000;

/** A run whose job was lost, with what a re-enqueued job needs (events.ts `WorkflowJobData`). */
export type StaleRun = {
  runId: string;
  ruleId: string;
  workflowId: string;
  eventId: string;
  /** The event as the run stored it; null when the stored summary no longer reads as an event. */
  event: WorkflowJobEvent | null;
  /** The job origin the run stored at its start; null for a top-level run. */
  origin: EventOrigin | null;
};

/** The origin a run stored in `input` (startRun), or null when it has none or it does not read. */
function originFrom(value: Prisma.JsonValue | null): EventOrigin | null {
  if (!isRecord(value)) return null;
  const origin = value["origin"];
  if (!isRecord(origin)) return null;
  const { workflowId, ruleId, runId, chain, depth } = origin;
  if (typeof workflowId !== "string" || typeof ruleId !== "string" || typeof runId !== "string") return null;
  if (typeof depth !== "number" || !Array.isArray(chain)) return null;
  return {
    workflowId,
    ruleId,
    runId,
    chain: chain.filter((id): id is string => typeof id === "string"),
    depth,
  };
}

function isTriggerType(value: string): value is workflowV2.TriggerType {
  return (workflowV2.TRIGGER_TYPES as readonly string[]).includes(value);
}

function isItemKind(value: string): value is workflowV2.WorkflowItemKind {
  return (workflowV2.WORKFLOW_ITEM_KINDS as readonly string[]).includes(value);
}

/**
 * The event a run stored in `input` (trimmedEventInput). A summary the runner cut to fit
 * is marked `trimmed`, so the context reloads the dropped data from its source.
 */
function eventFromInput(value: Prisma.JsonValue): WorkflowJobEvent | null {
  if (!isRecord(value)) return null;
  const { eventId, type, workspaceId, projectId, actorId, item, changed, before, after, data, truncated } = value;
  if (typeof eventId !== "string" || typeof workspaceId !== "string" || typeof type !== "string") return null;
  if (!isTriggerType(type) || !isRecord(item)) return null;
  const kind = item["kind"];
  const id = item["id"];
  if (typeof kind !== "string" || !isItemKind(kind)) return null;
  if (typeof id !== "string" && id !== null) return null;

  const event: WorkflowJobEvent = {
    eventId,
    type,
    workspaceId,
    projectId: typeof projectId === "string" ? projectId : null,
    actorId: typeof actorId === "string" ? actorId : null,
    item: { kind, id },
    changed: Array.isArray(changed) ? changed.filter((name): name is string => typeof name === "string") : [],
    ...(isRecord(before) ? { before } : {}),
    ...(isRecord(after) ? { after } : {}),
    data: isRecord(data) ? data : {},
  };
  return truncated === true ? { ...event, trimmed: true } : event;
}

/**
 * RUNNING runs that started more than `olderThanMs` ago and are not waiting on a resume
 * time. Each one's job was lost or is stuck, so it can be enqueued again: the runner
 * resumes it from its recorded steps.
 *
 * Called by the workflow schedule tick (workers/workflow-schedule.worker.ts, T058). The
 * WAITING runs whose `resumeAt` has passed are found by findLostWaitingRuns instead.
 */
export async function findStaleRunningRuns(
  prisma: PrismaClient,
  olderThanMs: number = STALE_RUN_MS,
  now: Date = new Date(),
  limit = 100,
): Promise<StaleRun[]> {
  const rows = await prisma.workflowRun.findMany({
    where: {
      status: "RUNNING",
      startedAt: { lt: new Date(now.getTime() - olderThanMs) },
      resumeAt: null,
      // A run whose rule or workflow was switched off is not resumed: the schedule tick cancels it.
      rule: { isActive: true },
      workflow: { isActive: true },
    },
    select: { id: true, ruleId: true, workflowId: true, eventId: true, input: true },
    orderBy: { startedAt: "asc" },
    take: limit,
  });
  // A run whose rule was deleted has nothing left to resume (the rule holds the steps'
  // definition), and a run without an event id cannot be matched to its job again, so
  // both are left out rather than re-enqueued.
  return rows.flatMap((row) =>
    row.ruleId === null || row.eventId === null
      ? []
      : [
          {
            runId: row.id,
            ruleId: row.ruleId,
            workflowId: row.workflowId,
            eventId: row.eventId,
            event: eventFromInput(row.input),
            origin: originFrom(row.input),
          },
        ],
  );
}

// ─── Waiting runs (spec 080, T121, R10) ─────────────────────────────────────

/** A waiting run whose resume job should be enqueued again is one whose resume time passed this long ago. */
export const LOST_RESUME_GRACE_MS = 5 * 60 * 1000;

/** A waiting run as the schedule tick re-enqueues it: its stale-run fields plus the wait step it resumes. */
export type WaitingRun = StaleRun & { stepId: string; resumeAt: Date };

/**
 * Moves a RUNNING run to WAITING at a wait step: the step pointer and the resume time are stored. False when the run is
 * no longer RUNNING (another write ended it meanwhile), in which case nothing changes.
 */
export async function markRunWaiting(
  prisma: PrismaClient,
  runId: string,
  input: { stepPointer: string; resumeAt: Date },
): Promise<boolean> {
  const result = await prisma.workflowRun.updateMany({
    where: { id: runId, status: "RUNNING", completedAt: null },
    data: { status: "WAITING", stepPointer: input.stepPointer, resumeAt: input.resumeAt },
  });
  return result.count === 1;
}

/**
 * The resume's claim: WAITING → RUNNING for the run and the step it waits at. A conditional update, so of two
 * resume jobs for one wait only one claims the run (the other gets false and does nothing). The step pointer and
 * the resume time are cleared with the claim.
 */
export async function claimWaitingRun(prisma: PrismaClient, runId: string, stepPointer: string): Promise<boolean> {
  const result = await prisma.workflowRun.updateMany({
    where: { id: runId, status: "WAITING", stepPointer },
    data: { status: "RUNNING", resumeAt: null, stepPointer: null },
  });
  return result.count === 1;
}

/**
 * WAITING runs whose resume time passed more than `graceMs` ago, for the schedule tick to enqueue again (the
 * resume job was lost). Runs whose rule or workflow is off are left out: the tick cancels those.
 */
export async function findLostWaitingRuns(
  prisma: PrismaClient,
  now: Date = new Date(),
  graceMs: number = LOST_RESUME_GRACE_MS,
  limit = 100,
): Promise<WaitingRun[]> {
  const rows = await prisma.workflowRun.findMany({
    where: {
      status: "WAITING",
      resumeAt: { lt: new Date(now.getTime() - graceMs) },
      stepPointer: { not: null },
      rule: { isActive: true },
      workflow: { isActive: true },
    },
    select: { id: true, ruleId: true, workflowId: true, eventId: true, input: true, stepPointer: true, resumeAt: true },
    orderBy: { resumeAt: "asc" },
    take: limit,
  });
  return rows.flatMap((row) =>
    row.ruleId === null || row.eventId === null || row.stepPointer === null || row.resumeAt === null
      ? []
      : [
          {
            runId: row.id,
            ruleId: row.ruleId,
            workflowId: row.workflowId,
            eventId: row.eventId,
            event: eventFromInput(row.input),
            origin: originFrom(row.input),
            stepId: row.stepPointer,
            resumeAt: row.resumeAt,
          },
        ],
  );
}

/**
 * The statuses that count as the workflow having acted (ruling 5). A run that did not
 * match, was skipped, paused by the plan or cancelled does not move `runCount` or `lastRunAt`.
 */
const ACTED_STATUSES: ReadonlySet<string> = new Set(["SUCCESS", "PARTIAL", "FAILED"]);

/**
 * Writes a run's terminal status, once. Returns true when this call ended the run,
 * and false when it was already ended, in which case nothing changes: a run gets one
 * terminal row. The workflow's `runCount` and `lastRunAt` move once per run that acted
 * (SUCCESS, PARTIAL or FAILED), in the same transaction.
 */
export async function finishRun(prisma: PrismaClient, runId: string, input: FinishRunInput): Promise<boolean> {
  const ended = await prisma.$transaction(async (tx) => {
    const result = await tx.workflowRun.updateMany({
      where: {
        id: runId,
        completedAt: null,
        ...(input.expectStatus === undefined ? {} : { status: input.expectStatus }),
      },
      data: {
        status: input.status,
        completedAt: input.finishedAt,
        durationMs: input.durationMs,
        error: input.error ?? null,
      },
    });
    if (result.count === 0) return false;

    if (ACTED_STATUSES.has(input.status)) {
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: runId }, select: { workflowId: true } });
      await tx.workflow.update({
        where: { id: run.workflowId },
        data: { runCount: { increment: 1 }, lastRunAt: input.finishedAt },
      });
    }
    return true;
  });
  // Only the call that ended the run reacts to its outcome, so a second finish adds no notice.
  // The reaction is never allowed to fail the run's own finish (R13).
  if (ended) {
    try {
      await applyRunOutcome(prisma, runId, input);
    } catch (err) {
      reportError(err, { tags: { area: "workflow.run-outcome" }, extra: { runId } });
    }
  }
  return ended;
}

// ─── Failure handling (spec 080, T067, R13) ─────────────────────────────────

/** Consecutive failed runs that pause a rule (R13). */
export const FAILURE_PAUSE_THRESHOLD = 10;

const RUN_FAILED_TYPE = "workflow.run_failed";
const RULE_PAUSED_TYPE = "workflow.rule_paused";

/** The UTC day a notice is deduplicated by (`WorkflowNotice` bucket for run_failed). */
function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** The UTC hour an error report is deduplicated by (`WorkflowNotice` bucket for error_report). */
function utcHour(at: Date): string {
  return at.toISOString().slice(0, 13);
}

/**
 * Claims one notice bucket for a rule. True when this call wrote the row, which makes it the
 * only sender for that bucket; false when the row was already there (`WorkflowNotice` is unique
 * on rule, kind and bucket).
 */
async function claimNotice(
  prisma: PrismaClient,
  ruleId: string,
  kind: "run_failed" | "error_report",
  bucket: string,
): Promise<boolean> {
  try {
    await prisma.workflowNotice.create({ data: { ruleId, kind, bucket } });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
}

/** The step a run failed at, for the error report's tags. */
function failedStepOf(steps: Prisma.JsonValue | null): string {
  return readSteps(steps).find((step) => step.status === "failed")?.stepId ?? "unknown";
}

/**
 * Sends a workflow notice to the workflow's owner. True when it was sent. A failed send is reported
 * and returns false; it does not stop the run's finish (R13).
 */
async function notifyOwner(
  prisma: PrismaClient,
  target: { ownerId: string; workspaceId: string },
  typeKey: string,
  title: string,
  body: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  try {
    await dispatchNotification(prisma, {
      typeKey,
      userId: target.ownerId,
      workspaceId: target.workspaceId,
      about: { workspaceId: target.workspaceId },
      title,
      body,
      data,
    });
    return true;
  } catch (err) {
    reportError(err, { tags: { area: "workflow.notice", typeKey } });
    return false;
  }
}

/** The app's own base URL, for the links a notice carries (the same source the billing links use). */
function appBaseUrl(): string {
  return (process.env["APP_URL"] ?? "http://localhost:3000").replace(/\/+$/, "");
}

/** The run history page of a workflow, as an absolute link: `<app>/<workspace slug>/workflows/<id>/runs`. */
async function runHistoryUrl(prisma: PrismaClient, workspaceId: string, workflowId: string): Promise<string | null> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
  if (workspace === null) return null;
  return `${appBaseUrl()}/${workspace.slug}/workflows/${workflowId}/runs`;
}

/** Gives a notice's bucket back, so a later failure in the same bucket can still send it (after a send that failed). */
async function releaseNotice(prisma: PrismaClient, ruleId: string, kind: "run_failed", bucket: string): Promise<void> {
  await prisma.workflowNotice.deleteMany({ where: { ruleId, kind, bucket } });
}

/**
 * Applies a run's outcome to its rule (R13, T067):
 * - SUCCESS resets `consecutiveFailures`.
 * - FAILED and PARTIAL count one more failure, and the owner gets `workflow.run_failed` at most
 *   once per rule per UTC day.
 * - At FAILURE_PAUSE_THRESHOLD in a row the rule is paused (`pausedReason = "failures"`), once,
 *   and the owner gets `workflow.rule_paused`.
 * - A FAILED run is reported to reportError at most once per rule per UTC hour.
 */
async function applyRunOutcome(prisma: PrismaClient, runId: string, input: FinishRunInput): Promise<void> {
  const run = await prisma.workflowRun.findUnique({
    where: { id: runId },
    select: { ruleId: true, steps: true },
  });
  if (run === null || run.ruleId === null) return;
  const ruleId = run.ruleId;

  if (input.status === "SUCCESS") {
    await prisma.workflowRule.updateMany({ where: { id: ruleId }, data: { consecutiveFailures: 0 } });
    return;
  }
  if (input.status !== "FAILED" && input.status !== "PARTIAL") return;

  await prisma.workflowRule.updateMany({ where: { id: ruleId }, data: { consecutiveFailures: { increment: 1 } } });
  const rule = await prisma.workflowRule.findUnique({
    where: { id: ruleId },
    select: {
      consecutiveFailures: true,
      workflow: { select: { id: true, name: true, workspaceId: true, ownerId: true } },
    },
  });
  if (rule === null) return;
  const { workflow } = rule;
  const target = { ownerId: workflow.ownerId, workspaceId: workflow.workspaceId };
  const url = await runHistoryUrl(prisma, workflow.workspaceId, workflow.id);
  const data = { workflowId: workflow.id, ruleId, runId, url };

  const failedDay = utcDay(input.finishedAt);
  if (await claimNotice(prisma, ruleId, "run_failed", failedDay)) {
    const sent = await notifyOwner(
      prisma,
      target,
      RUN_FAILED_TYPE,
      `A run of “${workflow.name}” failed`,
      `A rule of “${workflow.name}” ${input.status === "FAILED" ? "failed" : "partly failed"}. Open its run history to see which step.`,
      data,
    );
    // A send that failed gives its bucket back: the next failure that day may still send the notice.
    if (!sent) await releaseNotice(prisma, ruleId, "run_failed", failedDay);
  }

  if (rule.consecutiveFailures >= FAILURE_PAUSE_THRESHOLD) {
    // Only the call that moves the rule from running to paused sends the notice.
    const paused = await prisma.workflowRule.updateMany({
      where: { id: ruleId, pausedReason: null },
      data: { pausedReason: "failures" },
    });
    if (paused.count === 1) {
      // The pause committed above; the workspace's screens show the rule as paused now (T125, M8). No sender: a failed run has none.
      publishWorkflowUpdated(workflow.workspaceId, workflow.id);
      await notifyOwner(
        prisma,
        target,
        RULE_PAUSED_TYPE,
        `A rule of “${workflow.name}” was paused`,
        `A rule of “${workflow.name}” failed ${FAILURE_PAUSE_THRESHOLD} runs in a row, so it has been paused. Switch it on again once the cause is fixed.`,
        data,
      );
    }
  }

  if (input.status === "FAILED" && (await claimNotice(prisma, ruleId, "error_report", utcHour(input.finishedAt)))) {
    reportError(new Error(input.error ?? "A workflow run failed"), {
      tags: { area: "workflow.run", workflowId: workflow.id, ruleId, step: failedStepOf(run.steps) },
      extra: { runId },
    });
  }
}

// ─── Run history (spec 080, T064; contracts/api.md "Runs and tests") ────────

/**
 * The filters of the run list. An empty `statuses` takes every status. `from` and `to` are as the
 * caller wrote them: a full ISO instant (used as it is), or a date-only `YYYY-MM-DD` read as a UTC
 * day (`from` starts that day, `to` includes all of it). The route's schema checks the form.
 */
export type RunListFilter = {
  ruleId?: string;
  statuses: readonly workflowV2.RunStatus[];
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** The start of a UTC day written `YYYY-MM-DD`. */
function startOfUtcDay(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/**
 * The `startedAt` range a `from`/`to` pair asks for. A date-only `to` is "up to and including that
 * day": it is `lt` the next day's midnight, so the whole day is in.
 */
export function startedAtRange(from: string | undefined, to: string | undefined): { gte?: Date; lte?: Date; lt?: Date } {
  const range: { gte?: Date; lte?: Date; lt?: Date } = {};
  if (from !== undefined) range.gte = DATE_ONLY.test(from) ? startOfUtcDay(from) : new Date(from);
  if (to !== undefined) {
    if (DATE_ONLY.test(to)) {
      range.lt = new Date(startOfUtcDay(to).getTime() + DAY_MS);
    } else {
      range.lte = new Date(to);
    }
  }
  return range;
}

/** A run service refusal: the shared access ones, or a cancel of a run that is not waiting. */
export type RunServiceFailure = ServiceFailure | { error: "RUN_NOT_WAITING"; message: string };

function isActionType(value: string): value is workflowV2.ActionType {
  return (workflowV2.ACTION_TYPES as readonly string[]).includes(value);
}

function isConditionOperator(value: string): value is workflowV2.ConditionOperator {
  return (workflowV2.CONDITION_OPERATORS as readonly string[]).includes(value);
}

function uniqueStrings(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))];
}

/** A step's label for people: the action's catalogue label, or the kind's own word. */
export function stepLabel(kind: string, type: string): string {
  if (kind === "branch") return "Condition";
  if (kind === "wait") return "Wait";
  return isActionType(type) ? workflowV2.ACTIONS[type].label : type;
}

/** A condition's field label from the trigger's fields; a wildcard path takes its prefix's label. */
export function conditionFieldLabel(fields: readonly workflowV2.ConditionFieldDescriptor[], path: string): string {
  const exact = fields.find((field) => field.path === path);
  if (exact !== undefined) return exact.label;
  let best: workflowV2.ConditionFieldDescriptor | undefined;
  for (const field of fields) {
    if (!field.path.endsWith(".*")) continue;
    const prefix = field.path.slice(0, -2);
    if (!path.startsWith(`${prefix}.`)) continue;
    if (best === undefined || prefix.length > best.path.length - 2) best = field;
  }
  if (best === undefined) return path;
  return `${best.label}: ${path.slice(best.path.length - 1)}`;
}

/** A condition result as the run history and the dry run show it, with its field's label. */
export function toConditionResult(
  result: workflowV2.ConditionResult,
  fields: readonly workflowV2.ConditionFieldDescriptor[],
): workflowV2.RunConditionResult {
  return {
    field: result.field,
    fieldLabel: conditionFieldLabel(fields, result.field),
    op: result.op,
    expected: result.expected,
    actual: result.actual,
    passed: result.passed,
  };
}

/** The condition fields a stored trigger offers, or none when the stored trigger does not read. */
function conditionFieldsOf(trigger: Prisma.JsonValue | null): workflowV2.ConditionFieldDescriptor[] {
  if (!isRecord(trigger)) return [];
  const type = trigger["type"];
  if (typeof type !== "string" || !isTriggerType(type)) return [];
  const definition = workflowV2.TRIGGERS[type];
  const config = definition.configSchema.safeParse(trigger["config"]);
  return config.success ? definition.conditionFields(config.data) : [];
}

/** A stored trigger in words, as the rule summary shows it. */
function summaryOf(trigger: Prisma.JsonValue): string {
  if (!isRecord(trigger)) return "";
  const type = trigger["type"];
  if (typeof type !== "string" || !isTriggerType(type)) return "";
  const definition = workflowV2.TRIGGERS[type];
  const config = definition.configSchema.safeParse(trigger["config"]);
  return config.success ? definition.describe(config.data) : definition.label;
}

function asConditionValue(value: unknown): workflowV2.ConditionValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    const items: (string | number)[] = [];
    for (const item of value) {
      if (typeof item !== "string" && typeof item !== "number") return null;
      items.push(item);
    }
    return items;
  }
  return null;
}

/** The condition results a run stored, read back. An entry that does not read is left out. */
function readStoredConditions(value: Prisma.JsonValue | null): workflowV2.ConditionResult[] {
  if (!Array.isArray(value)) return [];
  const results: workflowV2.ConditionResult[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const { conditionId, field, op, expected, actual, passed } = item;
    if (typeof conditionId !== "string" || typeof field !== "string" || typeof passed !== "boolean") continue;
    if (typeof op !== "string" || !isConditionOperator(op)) continue;
    results.push({ conditionId, field, op, expected: asConditionValue(expected), actual, passed });
  }
  return results;
}

type Reader = { userId: string; workspaceId: string };

/** The project the event of a run was in, as the run stored it. */
function eventProjectOf(row: WorkflowRun): string | null {
  const projectId = isRecord(row.input) ? row.input["projectId"] : null;
  return typeof projectId === "string" ? projectId : null;
}

/** Of these pages, the ones a person can open. */
async function openPagesOf(prisma: PrismaClient, reader: Reader, pageIds: readonly string[]): Promise<Set<string>> {
  if (pageIds.length === 0) return new Set();
  const access = await getPageAccess(prisma, reader.userId, reader.workspaceId);
  const rows = await prisma.page.findMany({ where: pageWhere(access, { id: { in: [...pageIds] } }), select: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/**
 * The names and summaries a list of runs shows, read in one query per kind. A run about something the reader cannot
 * open stays, and its item says `closed` (spec 086).
 */
async function describeRuns(
  prisma: PrismaClient,
  rows: readonly WorkflowRun[],
  reader: Reader,
  access: ProjectAccess,
): Promise<workflowV2.RunListItem[]> {
  const [rules, users, workflows, tasks, openPages] = await Promise.all([
    prisma.workflowRule.findMany({
      where: { id: { in: uniqueStrings(rows.map((row) => row.ruleId)) } },
      select: { id: true, trigger: true },
    }),
    prisma.user.findMany({
      where: { id: { in: uniqueStrings(rows.map((row) => row.actorId)) } },
      select: { id: true, name: true },
    }),
    prisma.workflow.findMany({
      where: { id: { in: uniqueStrings(rows.map((row) => row.causedByWorkflowId)) } },
      select: { id: true, name: true },
    }),
    prisma.task.findMany({
      where: { id: { in: uniqueStrings(rows.map((row) => (row.itemKind === "task" ? row.itemId : null))) } },
      select: { id: true, title: true, projectId: true, deletedAt: true },
    }),
    openPagesOf(prisma, reader, uniqueStrings(rows.map((row) => (row.itemKind === "page" ? row.itemId : null)))),
  ]);
  const projects = await prisma.project.findMany({
    where: { id: { in: uniqueStrings(tasks.map((task) => task.projectId)) } },
    select: { id: true, slug: true },
  });
  const ruleById = new Map(rules.map((rule) => [rule.id, rule] as const));
  const userById = new Map(users.map((user) => [user.id, user] as const));
  const workflowById = new Map(workflows.map((workflow) => [workflow.id, workflow] as const));
  const taskById = new Map(tasks.map((task) => [task.id, task] as const));
  const projectSlugById = new Map(projects.map((project) => [project.id, project.slug] as const));

  const isOpen = (row: WorkflowRun): boolean => {
    if (access.all) return true;
    const { itemKind: kind, itemId: id } = row;
    if (kind === "page" && id !== null) return openPages.has(id);
    if (kind === "project") return canOpen(access, { projectId: id });
    const taskId = kind === "task" ? id : null;
    // The task may have moved since; a task deleted for good counts with the project of its event.
    const projectId = (taskId === null ? undefined : taskById.get(taskId)?.projectId) ?? eventProjectOf(row);
    return canOpen(access, { projectId, taskId });
  };

  return rows.map((row): workflowV2.RunListItem => {
    const rule = row.ruleId === null ? undefined : ruleById.get(row.ruleId);
    const actor = row.actorId === null ? null : userById.get(row.actorId);
    const causedBy = row.causedByWorkflowId === null ? undefined : workflowById.get(row.causedByWorkflowId);
    const found = row.itemKind === "task" && row.itemId !== null ? taskById.get(row.itemId) : undefined;
    // A deleted task shows as an item that no longer exists: no title, no project.
    const task = found?.deletedAt === null ? found : undefined;
    const kind = row.itemKind !== null && isItemKind(row.itemKind) ? row.itemKind : "none";
    return {
      id: row.id,
      ruleId: row.ruleId ?? "",
      ruleSummary: rule === undefined ? "This rule was deleted" : summaryOf(rule.trigger),
      status: listStatusOf(row.status),
      eventType: row.eventType !== null && isTriggerType(row.eventType) ? row.eventType : null,
      item: isOpen(row)
        ? {
            kind,
            id: row.itemId,
            title: task?.title ?? null,
            projectId: task?.projectId ?? null,
            projectSlug: task === undefined ? null : (projectSlugById.get(task.projectId) ?? null),
          }
        : { kind, closed: true, id: null, title: null, projectId: null, projectSlug: null },
      actor: row.actorId === null ? null : { id: row.actorId, name: actor?.name ?? "Former member" },
      ...(causedBy === undefined ? {} : { causedByWorkflow: { id: causedBy.id, name: causedBy.name } }),
      startedAt: row.startedAt.toISOString(),
      durationMs: row.completedAt === null ? null : row.durationMs,
      reason: runReasonOf(row.error),
    };
  });
}

/**
 * The details of a run's steps as one person may see them: none for a run they cannot open, and none for a step that
 * made or moved something into a place they cannot open.
 */
async function openDetailsOf(
  prisma: PrismaClient,
  reader: Reader,
  access: ProjectAccess,
  steps: readonly StoredStep[],
): Promise<(step: StoredStep) => StoredStep["details"]> {
  const textIn = (step: StoredStep, key: string): string | null => {
    const value = step.details?.[key];
    return typeof value === "string" ? value : null;
  };
  if (access.all) return (step) => step.details;
  const idsOf = (key: string) => uniqueStrings(steps.map((step) => textIn(step, key)));
  const [openPages, tasks] = await Promise.all([
    openPagesOf(prisma, reader, idsOf("pageId")),
    prisma.task.findMany({ where: taskWhere(access, { assigned: true }, { id: { in: idsOf("taskId") } }), select: { id: true } }),
  ]);
  const openTasks = new Set(tasks.map((task) => task.id));
  return (step) => {
    const [pageId, taskId] = [textIn(step, "pageId"), textIn(step, "taskId")];
    if ((pageId !== null && !openPages.has(pageId)) || (taskId !== null && !openTasks.has(taskId))) return null;
    return canOpen(access, { projectId: textIn(step, "projectId") }) ? step.details : null;
  };
}

/** The run list of a workflow, newest first, filtered and paged (viewer). */
export async function listWorkflowRuns(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
  filter: RunListFilter,
): Promise<{ data: workflowV2.RunListItem[]; meta: { page: number; pageSize: number; total: number } } | RunServiceFailure> {
  const viewer = await workflowForViewer(prisma, workflowId, userId);
  if ("error" in viewer) return viewer;

  const where: Prisma.WorkflowRunWhereInput = { workflowId };
  if (filter.ruleId !== undefined) where.ruleId = filter.ruleId;
  if (filter.statuses.length > 0) where.status = { in: [...filter.statuses] };
  if (filter.from !== undefined || filter.to !== undefined) where.startedAt = startedAtRange(filter.from, filter.to);

  const [total, rows] = await Promise.all([
    prisma.workflowRun.count({ where }),
    prisma.workflowRun.findMany({
      where,
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      skip: (filter.page - 1) * filter.pageSize,
      take: filter.pageSize,
    }),
  ]);
  const reader = { userId, workspaceId: viewer.workflow.workspaceId };
  const access = await getProjectAccess(prisma, userId, reader.workspaceId);
  return {
    data: await describeRuns(prisma, rows, reader, access),
    meta: { page: filter.page, pageSize: filter.pageSize, total },
  };
}

/**
 * One run in full (viewer of its workflow): the list item, the condition results with their
 * labels, and each step with its plain reason. A run of another workflow is NOT_FOUND.
 */
export async function getWorkflowRunDetail(
  prisma: PrismaClient,
  runId: string,
  userId: string,
): Promise<{ data: workflowV2.RunDetail } | RunServiceFailure> {
  const row = await prisma.workflowRun.findUnique({ where: { id: runId } });
  if (row === null) return { error: "NOT_FOUND", message: "Run not found" };
  const viewer = await workflowForViewer(prisma, row.workflowId, userId);
  if ("error" in viewer) return viewer;

  const reader = { userId, workspaceId: viewer.workflow.workspaceId };
  const access = await getProjectAccess(prisma, userId, reader.workspaceId);
  const [item] = await describeRuns(prisma, [row], reader, access);
  if (item === undefined) return { error: "NOT_FOUND", message: "Run not found" };
  const closed = item.item.closed === true;
  const steps = readSteps(row.steps);
  const detailsOf = await openDetailsOf(prisma, reader, access, closed ? [] : steps);
  const rule =
    row.ruleId === null ? null : await prisma.workflowRule.findUnique({ where: { id: row.ruleId }, select: { trigger: true } });
  const fields = conditionFieldsOf(rule?.trigger ?? null);

  return {
    data: {
      ...item,
      // The values of the conditions and the texts of the steps come from the item.
      conditionResults: closed ? [] : readStoredConditions(row.conditionResults).map((result) => toConditionResult(result, fields)),
      steps: steps.map((step) => {
        const chainStopped = chainStoppedOf(step.details);
        return {
          stepId: step.stepId,
          type: step.type,
          label: stepLabel(step.kind, step.type),
          status: step.status,
          plainReason: closed ? null : step.plainReason,
          details: closed ? null : detailsOf(step),
          attempt: step.attempt,
          startedAt: step.startedAt,
          finishedAt: step.finishedAt,
          ...(chainStopped.length === 0 ? {} : { chainStopped }),
        };
      }),
      ...(row.resumeAt === null ? {} : { resumeAt: row.resumeAt.toISOString() }),
      definitionHash: row.definitionHash ?? "",
    },
  };
}

/**
 * Cancels a waiting run (editor, contracts/api.md). The run becomes CANCELLED with the reason
 * "cancelled by <name>". A run that is not waiting, or whose workflow is not this one, is refused:
 * not waiting is a 409, another workflow's run is a 404.
 */
export async function cancelWorkflowRun(
  prisma: PrismaClient,
  input: { workflowId: string; runId: string; userId: string },
): Promise<{ data: workflowV2.RunDetail } | RunServiceFailure> {
  const editable = await editableWorkflow(prisma, input.workflowId, input.userId);
  if (!("workflow" in editable)) return editable;

  const row = await prisma.workflowRun.findUnique({ where: { id: input.runId } });
  if (row === null || row.workflowId !== input.workflowId) return { error: "NOT_FOUND", message: "Run not found" };
  const notWaiting = { error: "RUN_NOT_WAITING" as const, message: "Only a waiting run can be cancelled" };
  if (row.status !== "WAITING") return notWaiting;

  const actor = await prisma.user.findUnique({ where: { id: input.userId }, select: { name: true } });
  const name = actor?.name?.trim() ? actor.name.trim() : "a member";
  const now = new Date();
  // The write is conditional on WAITING: a run another job moved since the read above is not overwritten.
  const ended = await finishRun(prisma, input.runId, {
    status: "CANCELLED",
    finishedAt: now,
    durationMs: now.getTime() - row.startedAt.getTime(),
    error: `${CANCELLED_BY_PREFIX}${name}`,
    expectStatus: "WAITING",
  });
  // Another job ended the run between the read and the write.
  if (!ended) return notWaiting;
  return getWorkflowRunDetail(prisma, input.runId, input.userId);
}
