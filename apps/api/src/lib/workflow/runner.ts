import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { z } from "zod";
import { reportError } from "../instrument.js";
import { buildRunContext, resolverFor, type RunContext } from "./context.js";
import {
  getActionModule,
  type ActionRunContext,
  type ActionSource,
  type OwnerContext,
  type StepOutcome,
} from "./actions/registry.js";
import { LEASE_TTL_MS, type RunLease } from "./run-lease.js";
import { classifyFailure, TemporaryStepError } from "./failure-class.js";
import { administratorWhere } from "../../services/administrators.js";
import type { EventOrigin, WorkflowJobEvent } from "../../services/workflow/events.js";
import { checkStep, type StepCheck } from "../../services/workflow/authority.service.js";
import {
  requestAfterRightsChange,
  runnableDefinition,
  type WorkflowRef,
} from "../../services/workflow/approval.service.js";
import { itemOf, itemOpens } from "../../services/workflow/item-access.js";
import { recordRunStart, type RunStartDecision } from "../../services/workflow/usage.service.js";
import {
  DEFINITION_UNREADABLE,
  GENERIC_FAILURE,
  ITEM_DELETED,
  MISSING_ITEM,
  OTHER_PROJECT,
  OTHER_WORKSPACE,
  OWNER_CANNOT_OPEN,
  OWNER_INACTIVE,
  RULE_DELETED,
  RULE_NOT_CONVERTED,
  RULE_OFF,
  RULE_PAUSED,
  TRIGGER_CHANGED,
  WORKFLOW_OFF,
} from "../../services/workflow/run-reasons.js";
import {
  claimWaitingRun,
  finishRun,
  getRunByEvent,
  isTerminal,
  markRunWaiting,
  readSteps,
  recordConditionResults,
  recordStep,
  startRun,
  type StoredStep,
  type TerminalRunStatus,
} from "../../services/workflow/run.service.js";

// The workflow runner (spec 080, T024, R6, R8, R10, R12; deltas 06b and 06c). One call
// runs one event against one rule:
//
//   1. load the rule and its workflow; a rule that is off, paused, not converted, or
//      gone records nothing and returns why. So does an event from another project.
//   2. create the run for (ruleId, eventId), or return the one that finished (run-once)
//   3. for a new run: the owner must still be an active member, and the plan gate must
//      allow it. A resumed run skips both: it already started acting.
//   4. take the run lease. Busy returns `{ busy: true }` and the worker reschedules the job.
//   5. re-read the run under the lease. If it has ended meanwhile, return that result.
//      Otherwise resume from this fresh read's recorded steps.
//   6. build the context; a missing item fails the run, one the owner cannot open skips it
//   7. evaluate the conditions (once: a resumed run keeps the first result); not matched
//      ends the run as NOT_MATCHED
//   8. run the steps in order: a branch takes the arm it decided (recorded once), a
//      failed step with stopOnError ends the list, each result is stored as it finishes,
//      and the lease is renewed after each. A lost lease stops before the next step.
//   9. end the run with the status the step results give (SUCCESS, PARTIAL, FAILED)
//
// Module errors become failed steps. Errors from the run store (the database) leave the
// run RUNNING and rethrow, so the job can be retried and resume. Any other unexpected
// error ends the run as FAILED and then rethrows.
//
// Retries (T092, T093, R8). A step that finished (succeeded or skipped, or a permanent failure) is
// not run again when the job resumes. A temporary step failure (failure-class.ts) is recorded as
// failed-with-retry and throws TemporaryStepError before the job's last attempt, so BullMQ runs the job
// again and the step runs again; on the last attempt the run ends FAILED with the step's reason. A step
// that creates an item or sends an outbound message checks its WorkflowStepEffect first (step-effects.ts).
//
// Waits (T121, R10). A wait step records itself `waiting` with its resume time and ends the attempt. The run goes
// WAITING with its step pointer (markRunWaiting), the lease is released with the attempt, and the resume job is
// enqueued after the database write (deps.enqueueResume). Only the resume job or a cancel moves a WAITING run. The
// resume claims it WAITING → RUNNING on its step (claimWaitingRun), so two resumes cannot both run it, then re-checks
// the rule, the item, the owner and the plan, and continues after the wait with the item's current values. It runs
// the definition version the run started on, read back by the run's stored hash, so an edit made during the wait
// does not change its steps.

const MINUTE_MS = 60_000;
const UNAVAILABLE = "This action is not available yet";
const SETTINGS_INVALID = "This step's settings are not valid";
const PLACEHOLDER_UNREADABLE = "A placeholder in this step could not be read";

export type ReportFn = (
  err: unknown,
  context?: { tags?: Record<string, string>; extra?: Record<string, unknown> },
) => void;

/** The job the worker hands the runner: one event for one rule. */
export type RunRuleJob = {
  ruleId: string;
  eventId: string;
  event: workflowV2.WorkflowEvent;
  origin?: EventOrigin | null;
  /** Set on a wait step's resume job (T121): the wait step the run is waiting at. Unset is a plain run job. */
  resumeStepId?: string;
};

/**
 * What a wait step's resume job needs (T121): the run and the event it runs, the wait step, the time it is due, and
 * the origin the run started with, so a chained run keeps its chain.
 */
export type ResumeRequest = {
  runId: string;
  ruleId: string;
  eventId: string;
  stepId: string;
  resumeAt: Date;
  event: workflowV2.WorkflowEvent;
  origin: EventOrigin | null;
};

export type RunRuleDeps = {
  /** The clock for timestamps and relative dates. Defaults to the current time. */
  now?: () => Date;
  /** Where unexpected errors go. Defaults to reportError. */
  report?: ReportFn;
  /**
   * Enqueues the resume job of a wait step once the run is WAITING (T121). Without it the run still waits; the
   * schedule tick enqueues the resume once it is late (findLostWaitingRuns).
   */
  enqueueResume?: (resume: ResumeRequest) => Promise<void>;
  /**
   * Asked once a new run is known to be runnable: a reason returned here skips the run
   * without recording it (a plan that has no workflow automation). Not asked for a resumed run.
   */
  gate?: (workspaceId: string) => Promise<string | null>;
  /**
   * The lease that keeps two jobs from running one run's steps. Without it the runner
   * runs unleased (tests, or a process with no Redis). A lease store that throws makes the
   * runner run unleased too, and logs when it goes down.
   */
  lease?: RunLease;
  /**
   * Whether this job attempt is the last one BullMQ will make (the worker passes it: events.ts
   * isLastRunAttempt). A temporary step failure before the last attempt throws TemporaryStepError, so the
   * job runs again and the run resumes; on the last attempt the run ends FAILED with the step's reason.
   * Unset means the last attempt, so a temporary failure ends the run.
   */
  lastAttempt?: boolean;
};

/**
 * What a run call returned. `busy` means another job holds the run's lease: the worker
 * reschedules the job rather than dropping it.
 */
export type RunRuleResult =
  | { skipped: string }
  | { busy: true }
  | { runId: string; status: string; reused: boolean };

/** The rule columns the runner reads, as the database holds them. */
export type StoredRuleRow = {
  id: string;
  trigger: unknown;
  conditions: unknown;
  steps: unknown;
  layout: unknown;
  isActive: boolean;
  runOnWorkflowChanges: boolean;
};

export type WorkflowHeader = {
  id: string;
  workspaceId: string;
  projectId: string | null;
  ownerId: string | null;
  createdById: string;
};

export type RunnableDefinition = {
  /** The rule as the run uses it, parsed with the save schema. */
  rule: workflowV2.RuleInput;
  /** SHA-256 of the workflow's current definition: the version that ran (R6, R12). */
  definitionHash: string;
};

/**
 * What the runner reads for a run. `waiting` marks a workflow with elevated steps that no admin has approved: it does
 * not run, and no run is recorded (T102, R6).
 */
export type DefinitionLoad =
  | { ok: true; definition: RunnableDefinition }
  | { ok: false; problem: string; waiting?: true };

/** The plain reason a run gives when its workflow waits for an approval. */
export const APPROVAL_WAITING = "Waiting for an admin to approve this workflow";

/**
 * An error from the run store (Prisma or the database), wrapped so the runner can tell it
 * from a module or code error. `original` is the error the store threw; it is what the
 * job rethrows.
 */
export class RunStoreError extends Error {
  readonly original: unknown;

  constructor(original: unknown) {
    super("the workflow run store failed");
    this.name = "RunStoreError";
    this.original = original;
  }
}

async function store<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw new RunStoreError(err);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function skipped(reason: string): RunRuleResult {
  return { skipped: reason };
}

/** A rule row parsed with the save schema, or null when it does not parse. */
export function parseStoredRule(row: StoredRuleRow): workflowV2.RuleInput | null {
  const parsed = workflowV2.RuleInputSchema.safeParse({
    id: row.id,
    trigger: row.trigger,
    conditions: row.conditions,
    steps: row.steps,
    layout: row.layout,
    isActive: row.isActive,
    runOnWorkflowChanges: row.runOnWorkflowChanges,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * The definition a run uses (spec 080, R6, T102): the approval service decides it (runnableDefinition). The
 * current definition runs when it needs no approval or is approved; while a change waits for approval, the latest
 * approved version runs. A workflow with elevated steps that was never approved does not run. The hash is the one
 * of the definition that runs, so an approval made for it covers its steps.
 */
export async function loadRunnableDefinition(
  prisma: PrismaClient,
  workflow: WorkflowHeader,
  rule: StoredRuleRow,
): Promise<DefinitionLoad> {
  const ref = {
    id: workflow.id,
    workspaceId: workflow.workspaceId,
    projectId: workflow.projectId,
    ownerId: workflow.ownerId ?? workflow.createdById,
  };
  let runnable = await runnableDefinition(prisma, ref);
  // Two first runs of one new version can race. The one that loses finds the approval the other just wrote, so its
  // first sight records nothing and returns null, though the version is now approved. A second read takes that approval;
  // a version still waiting for a decision gives null again, and writes nothing (its request exists already).
  if (runnable === null) runnable = await runnableDefinition(prisma, ref);
  if (runnable === null) {
    return { ok: false, waiting: true, problem: "The workflow waits for an admin's approval" };
  }
  // The rule as the running definition holds it. A rule the approved version does not hold does not run.
  const own = runnable.definition.rules.find((candidate) => candidate.id === rule.id);
  if (own === undefined) return { ok: false, waiting: true, problem: "The rule waits for an admin's approval" };
  // Fix round 32d, item 8: a rule switched off does not run the steps of a version that has it on. The stored rule
  // decides for the switch; the version decides for the steps.
  if (!rule.isActive || !own.isActive) {
    return { ok: false, waiting: true, problem: "The rule is off in the version that runs" };
  }
  return { ok: true, definition: { rule: own, definitionHash: runnable.contentHash } };
}

/** The rules a stored definition snapshot holds (approval rows keep one per version). */
const StoredSnapshotSchema = z.object({ rules: z.array(workflowV2.RuleInputSchema) });

/**
 * The definition a run started on, read back by the run's stored hash (R10, T121). A wait keeps the version it started
 * with, so an edit of the rule during the wait does not change the steps the run executes. Every approval row of a
 * version carries the same definition, so the first row with the hash is read. A version that is not stored, does not
 * read, or does not hold the run's rule is unreadable: the run is not run on another version instead.
 */
export async function loadStoredDefinition(
  prisma: PrismaClient,
  workflow: WorkflowHeader,
  rule: StoredRuleRow,
  contentHash: string,
): Promise<DefinitionLoad> {
  const row = await prisma.workflowApproval.findFirst({
    where: { workflowId: workflow.id, contentHash },
    select: { definition: true },
  });
  if (row === null) return { ok: false, problem: "The version this run started on is not stored" };
  const parsed = StoredSnapshotSchema.safeParse(row.definition);
  if (!parsed.success) return { ok: false, problem: "The version this run started on does not read" };
  const own = parsed.data.rules.find((candidate) => candidate.id === rule.id);
  if (own === undefined) return { ok: false, problem: "The version this run started on does not hold this rule" };
  return { ok: true, definition: { rule: own, definitionHash: contentHash } };
}

/** Raises the request for a definition whose steps the owner can no longer do, and reports a failure without failing the run. */
async function askAfterRightsChange(
  prisma: PrismaClient,
  workflow: WorkflowRef,
  definitionHash: string,
  refused: readonly workflowV2.ElevatedStep[],
  report: ReportFn,
): Promise<void> {
  try {
    await requestAfterRightsChange(prisma, { workflow, definitionHash, refused });
  } catch (err) {
    report(err, { tags: { area: "workflow-run", reason: "approval-request" }, extra: { workflowId: workflow.id } });
  }
}

/**
 * A run's end status from its step records (research R12). Branch records are control
 * flow and skipped steps did not run, so neither is counted.
 *
 * - no counted step failed: SUCCESS (this includes a run whose steps were all skipped)
 * - the first counted failure was a stop-on-error step: FAILED
 * - every counted step failed: FAILED
 * - otherwise (some succeeded, some failed): PARTIAL
 */
export function statusOf(steps: readonly StoredStep[]): TerminalRunStatus {
  const counted = steps.filter(
    (step) => step.kind !== "branch" && (step.status === "succeeded" || step.status === "failed"),
  );
  const failures = counted.filter((step) => step.status === "failed");
  if (failures.length === 0) return "SUCCESS";
  const first = failures[0];
  if (first !== undefined && first.stopOnError) return "FAILED";
  if (failures.length === counted.length) return "FAILED";
  return "PARTIAL";
}

/** Where a run's lease is held, when this job holds it. */
type LeaseHold = { lease: RunLease; token: string } | null;

/** The state of one run as its steps execute. */
type RunEnv = {
  prisma: PrismaClient;
  runId: string;
  context: RunContext;
  /** The event the job names: the step's module reads it (workflow.run matches its targets against it). */
  event: WorkflowJobEvent;
  /** The origin of the change that started this run, or null for a top-level run. */
  causedBy: EventOrigin | null;
  source: ActionSource;
  ownerId: string;
  workspaceId: string;
  /** The rule's trigger: the owner's authority reads the item it names (a space the trigger watches). */
  trigger: workflowV2.RuleTrigger;
  /** The hash of the definition this run uses: an approval covers only the definition it was made for (T102). */
  definitionHash: string;
  startedAt: Date;
  now: () => Date;
  report: ReportFn;
  hold: LeaseHold;
  /** Steps a resumed run recorded on an earlier attempt, by step id. */
  prior: Map<string, StoredStep>;
  /** Every step result so far, in order. */
  steps: StoredStep[];
  /** The outputs of each step, for placeholders in later steps. */
  outputs: Record<string, Record<string, unknown>>;
  /** Set when a failed step with stopOnError ended the list. */
  stopped: boolean;
  /** Set when a renewal found the lease gone: no further step runs (delta 06c point 1). */
  leaseLost: boolean;
  /** Whether this attempt is the job's last (see RunRuleDeps.lastAttempt). */
  lastAttempt: boolean;
  /** The reason of a temporary step failure on the last attempt: the run ends FAILED with it (T093). */
  exhausted: string | null;
  /** Steps the owner could not do at run time, with the owner's reason (T102): they ask for a new approval. */
  refusals: workflowV2.ElevatedStep[];
  /** Whether this attempt is a wait's resume (T121): the job named the wait step, and the run was claimed for it. */
  resumed: boolean;
  /** Set when a wait step stopped the list: the run goes WAITING at this step until this time (T121). */
  waiting: WaitPoint | null;
  /**
   * Counts this run against the month's allowance (R11, T106). The runner asks at the run's first action step, so a run
   * that ends before any action (a wait cancelled, a not-matched evaluation) is not counted (fix round 30c, I3).
   * Asked again by every later action step of the attempt, and it answers the same each time.
   */
  countRun: () => Promise<RunStartDecision>;
  /** Set when the allowance refused the run at its first action step: the run ends PAUSED_PLAN without acting. */
  planPause: string | null;
};

/** A wait step the run stopped at: its step id and the time it resumes (T121). */
type WaitPoint = { stepId: string; resumeAt: Date };

function isActionType(value: string): value is workflowV2.ActionType {
  return (workflowV2.ACTION_TYPES as readonly string[]).includes(value);
}

function actionDefinition(type: string): workflowV2.ActionDefinition | undefined {
  return isActionType(type) ? workflowV2.ACTIONS[type] : undefined;
}

function failed(reason: string): StepOutcome {
  return { status: "failed", plainReason: reason };
}

/** A failed outcome for a thrown error: marked temporary when the error is one that can clear (T093). */
function failedFromError(reason: string, err: unknown): StepOutcome {
  const outcome = failed(reason);
  return classifyFailure(err) === "temporary" ? { ...outcome, temporary: true } : outcome;
}

/** The step's context, with the approved authority set when an admin approved the step. */
function approvedCtx(ctx: ActionRunContext, check: StepCheck): ActionRunContext {
  if (check.kind !== "approved") return ctx;
  return { ...ctx, approvedAuthority: { kind: "approved-workflow", approvalId: check.approvalId } };
}

function isArm(value: unknown): value is "then" | "else" {
  return value === "then" || value === "else";
}

// ─── Lease ──────────────────────────────────────────────────────────────────

/**
 * Whether the lease store was reachable at the last call. A warning is logged on each
 * move from reachable to unreachable, not once per process (delta 06c point 8).
 */
let leaseStoreUp = true;

function leaseStoreFailed(err: unknown): void {
  if (!leaseStoreUp) return;
  leaseStoreUp = false;
  const detail = err instanceof Error ? err.message : String(err);
  console.warn(`[workflow-run] run lease store unavailable; runs continue unleased: ${detail}`);
}

function leaseStoreWorked(): void {
  leaseStoreUp = true;
}

/** Makes the next failure log again. Tests use it. */
export function resetLeaseWarningForTests(): void {
  leaseStoreUp = true;
}

async function acquireLease(lease: RunLease | undefined, runId: string, token: string): Promise<LeaseHold | "busy"> {
  if (lease === undefined) return null;
  try {
    const result = await lease.acquire(runId, token, LEASE_TTL_MS);
    leaseStoreWorked();
    return result === "acquired" ? { lease, token } : "busy";
  } catch (err) {
    leaseStoreFailed(err);
    return null;
  }
}

/** Extends the lease. False when this job no longer holds it. A store error keeps the run going. */
async function renewLease(env: RunEnv): Promise<boolean> {
  if (env.hold === null) return true;
  try {
    const kept = await env.hold.lease.renew(env.runId, env.hold.token, LEASE_TTL_MS);
    leaseStoreWorked();
    return kept;
  } catch (err) {
    leaseStoreFailed(err);
    return true;
  }
}

async function releaseLease(hold: LeaseHold, runId: string, report: ReportFn): Promise<void> {
  if (hold === null) return;
  try {
    await hold.lease.release(runId, hold.token);
    leaseStoreWorked();
  } catch (err) {
    leaseStoreFailed(err);
    report(err, { tags: { area: "workflow-run", reason: "lease-release" }, extra: { runId } });
  }
}

// ─── Rendering ──────────────────────────────────────────────────────────────

/** What rendering a step's placeholders reads: the values, the earlier outputs, and the clock. */
export type RenderEnv = Pick<RunEnv, "context" | "outputs" | "startedAt">;

function renderWith(template: string, escape: workflowV2.EscapeMode, env: RenderEnv): string {
  return workflowV2.renderTemplate(
    template,
    { ...env.context.values, steps: { ...env.outputs } },
    { escape, timeZone: env.context.timeZone, now: env.startedAt },
  );
}

/** Drops a high surrogate left alone at the end of a cut, so no half pair is kept. */
function withoutLoneHighSurrogate(head: string): string {
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

/**
 * Cuts text to at most `max` UTF-16 units (the unit zod counts), ending with "…". Never
 * splits a surrogate pair.
 */
export function cutToLength(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${withoutLoneHighSurrogate(text.slice(0, max - 1))}…`;
}

/**
 * Cuts HTML-escaped text to at most `max` units, ending with "…". A cut that would fall
 * inside an entity (an `&` with no `;` before the cut) backs off to before the `&`, so no
 * half entity is left.
 */
export function cutHtml(text: string, max: number): string {
  if (text.length <= max) return text;
  let head = text.slice(0, max - 1);
  const ampersand = head.lastIndexOf("&");
  if (ampersand !== -1 && !head.slice(ampersand).includes(";")) {
    head = head.slice(0, ampersand);
  }
  return `${withoutLoneHighSurrogate(head)}…`;
}

/**
 * The longest string a schema accepts for a value of this shape: a string's own bound,
 * a record's value bound, or the widest string option of a union. Null when there is none.
 */
export function stringLimitOf(schema: z.core.$ZodType): number | null {
  if (schema instanceof z.ZodString) return schema.maxLength;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return stringLimitOf(schema.unwrap());
  if (schema instanceof z.ZodPipe) return stringLimitOf(schema.in instanceof z.ZodTransform ? schema.out : schema.in);
  if (schema instanceof z.ZodRecord) return stringLimitOf(schema.valueType);
  if (schema instanceof z.ZodUnion) {
    let widest: number | null = null;
    for (const option of schema.options) {
      const limit = stringLimitOf(option);
      if (limit !== null && (widest === null || limit > widest)) widest = limit;
    }
    return widest;
  }
  return null;
}

/** The maximum length of a field of an action's config schema, or null when it has none. */
export function stringMaxLength(schema: z.core.$ZodType, key: string): number | null {
  if (schema instanceof z.ZodPipe) return stringMaxLength(schema.in instanceof z.ZodTransform ? schema.out : schema.in, key);
  if (!(schema instanceof z.ZodObject)) return null;
  const field: z.core.$ZodType | undefined = schema.shape[key];
  return field === undefined ? null : stringLimitOf(field);
}

type RenderedConfig = { ok: true; config: Record<string, unknown> } | { ok: false; reason: string };

/**
 * The config with each templated field rendered with the escape its descriptor declares
 * (default "none"), then fitted to its schema:
 *
 * - a required text that renders empty fails the step, with its label named;
 * - an optional text that renders empty is left out, as if it had not been set;
 * - an html text over its maximum is cut at a safe point (never inside an entity);
 * - a json text over its maximum fails the step: cutting it would break the JSON;
 * - a plain text over its maximum is cut with "…";
 * - each value of a key-value field is cut to the value bound the same way.
 *
 * Emptiness is judged on the plain rendering, so a null value counts as empty in any mode.
 */
function renderConfig(
  step: workflowV2.ActionStep,
  definition: workflowV2.ActionDefinition,
  env: RenderEnv,
): RenderedConfig {
  const config: Record<string, unknown> = { ...step.config };
  for (const field of definition.configFields) {
    if (!workflowV2.isTemplatedField(field)) continue;
    const raw = step.config[field.key];
    const mode: workflowV2.EscapeMode = field.escape ?? "none";
    const max = stringMaxLength(definition.configSchema, field.key);

    if (typeof raw === "string") {
      if (raw.trim() !== "" && renderWith(raw, "none", env).trim() === "") {
        if (field.required) {
          return { ok: false, reason: `${field.label} was empty after filling in placeholders` };
        }
        delete config[field.key];
        continue;
      }
      const text = renderWith(raw, mode, env);
      if (mode === "json") {
        if (max !== null && text.length > max) {
          return { ok: false, reason: `${field.label} is too long after filling in placeholders` };
        }
        config[field.key] = text;
      } else if (max === null) {
        config[field.key] = text;
      } else {
        config[field.key] = mode === "html" ? cutHtml(text, max) : cutToLength(text, max);
      }
    } else if (isRecord(raw)) {
      config[field.key] = Object.fromEntries(
        Object.entries(raw).map(([key, item]): [string, unknown] => {
          if (typeof item !== "string") return [key, item];
          const value = renderWith(item, mode, env);
          if (max === null) return [key, value];
          return [key, mode === "html" ? cutHtml(value, max) : cutToLength(value, max)];
        }),
      );
    }
  }
  return { ok: true, config };
}

async function executeAction(step: workflowV2.ActionStep, env: RunEnv): Promise<StepOutcome> {
  const module = getActionModule(step.type);
  const definition = actionDefinition(step.type);
  if (module === undefined || definition === undefined) return failed(UNAVAILABLE);

  let config: unknown;
  try {
    const rendered = renderConfig(step, definition, env);
    if (!rendered.ok) return failed(rendered.reason);
    const parsed = definition.configSchema.safeParse(rendered.config);
    if (!parsed.success) return failed(SETTINGS_INVALID);
    config = parsed.data;
  } catch (err) {
    if (err instanceof workflowV2.TemplateError) return failed(PLACEHOLDER_UNREADABLE);
    env.report(err, { tags: { area: "workflow-run", actionType: step.type }, extra: { runId: env.runId, stepId: step.id } });
    return failed(GENERIC_FAILURE);
  }

  const owner: OwnerContext = { prisma: env.prisma, ownerId: env.ownerId, workspaceId: env.workspaceId, trigger: env.trigger };
  // `config` is already rendered, escaped and fitted per field. `rawConfig` is the step as written.
  const ctx: ActionRunContext = {
    prisma: env.prisma,
    context: env.context,
    event: env.event,
    config,
    rawConfig: step.config,
    source: env.source,
    causedBy: env.causedBy,
    ownerId: env.ownerId,
    workspaceId: env.workspaceId,
    stepId: step.id,
  };

  try {
    // The owner's authority is checked again at run time: their rights may have changed since the save.
    // An elevated step an admin approved runs with the approved authority (T088, R6).
    const check = await checkStep(env.prisma, {
      workflowId: env.source.workflowId,
      ruleId: env.source.ruleId,
      owner,
      stepId: step.id,
      actionType: step.type,
      definitionHash: env.definitionHash,
      module,
      config,
    });
    if (check.kind === "refused") {
      // Only a missing right can be approved; a request for anything else would change nothing.
      if (check.refusal === "capability") {
        env.refusals.push({ ruleId: env.source.ruleId, stepId: step.id, actionType: step.type, reason: check.reason });
      }
      return failed(check.reason);
    }
    return await module.run(approvedCtx(ctx, check));
  } catch (err) {
    env.report(err, { tags: { area: "workflow-run", actionType: step.type }, extra: { runId: env.runId, stepId: step.id } });
    return failedFromError(GENERIC_FAILURE, err);
  }
}

/** What a dry run of one step reads: the same context a run builds, and the outputs so far. */
export type PlanStepInput = {
  prisma: PrismaClient;
  context: RunContext;
  event: WorkflowJobEvent;
  ownerId: string;
  workspaceId: string;
  startedAt: Date;
  source: ActionSource;
  causedBy: EventOrigin | null;
  outputs: Record<string, Record<string, unknown>>;
  /** The rule's trigger, as the run reads it (the owner's authority reads the item it names). */
  trigger: workflowV2.RuleTrigger;
  /** The definition's hash. A dry run may leave it out: no approval then covers its steps (T102). */
  definitionHash?: string;
};

/**
 * What one action step would do, without writing (spec 080, R16). It renders and fits the
 * config as executeAction does, then runs the owner's authority check and the module's `plan`.
 * A refusal here is the refusal `run` would give. Nothing is recorded and no lease is taken.
 */
export async function planActionStep(step: workflowV2.ActionStep, input: PlanStepInput): Promise<StepOutcome> {
  const module = getActionModule(step.type);
  const definition = actionDefinition(step.type);
  if (module === undefined || definition === undefined) return failed(UNAVAILABLE);

  let config: unknown;
  try {
    const rendered = renderConfig(step, definition, input);
    if (!rendered.ok) return failed(rendered.reason);
    const parsed = definition.configSchema.safeParse(rendered.config);
    if (!parsed.success) return failed(SETTINGS_INVALID);
    config = parsed.data;
  } catch (err) {
    if (err instanceof workflowV2.TemplateError) return failed(PLACEHOLDER_UNREADABLE);
    return failed(GENERIC_FAILURE);
  }

  const owner: OwnerContext = {
    prisma: input.prisma,
    ownerId: input.ownerId,
    workspaceId: input.workspaceId,
    trigger: input.trigger,
  };
  const ctx: ActionRunContext = {
    prisma: input.prisma,
    context: input.context,
    event: input.event,
    config,
    rawConfig: step.config,
    source: input.source,
    causedBy: input.causedBy,
    ownerId: input.ownerId,
    workspaceId: input.workspaceId,
    stepId: step.id,
  };
  try {
    const check = await checkStep(input.prisma, {
      workflowId: input.source.workflowId,
      ruleId: input.source.ruleId,
      owner,
      stepId: step.id,
      actionType: step.type,
      definitionHash: input.definitionHash,
      module,
      config,
    });
    if (check.kind === "refused") return failed(check.reason);
    return await module.plan(approvedCtx(ctx, check));
  } catch {
    return failed(GENERIC_FAILURE);
  }
}

// ─── Steps ──────────────────────────────────────────────────────────────────

/**
 * Stores a step's result, keeps the in-memory list in step, and renews the lease. A
 * renewal that finds the lease gone stops the run before its next step.
 */
async function record(env: RunEnv, step: StoredStep): Promise<void> {
  await store(() => recordStep(env.prisma, env.runId, step));
  const index = env.steps.findIndex((existing) => existing.stepId === step.stepId);
  if (index === -1) {
    env.steps.push(step);
  } else {
    env.steps[index] = step;
  }
  if (!(await renewLease(env))) {
    env.leaseLost = true;
    env.report(new Error("workflow run lease lost"), {
      tags: { area: "workflow-run", reason: "lease-lost" },
      extra: { runId: env.runId },
    });
  }
}

/**
 * The step's details, with the rules its change could not start (T087) added. Each stopped rule is
 * named by its workflow in one query, so the causing run can say "Workflow ‹name› was not started".
 */
async function detailsWithChainStops(env: RunEnv, outcome: StepOutcome): Promise<Record<string, unknown> | null> {
  const stops = outcome.chainStopped ?? [];
  if (stops.length === 0) return outcome.details ?? null;
  const rules = await store(() =>
    env.prisma.workflowRule.findMany({
      where: { id: { in: stops.map((stop) => stop.ruleId) } },
      select: { id: true, workflow: { select: { name: true } } },
    }),
  );
  const names = new Map(rules.map((rule): [string, string] => [rule.id, rule.workflow.name]));
  // M1: a stop whose id is no workflow rule is an app wire (its id is the stop's id): it is named by its app.
  const unnamed = stops.map((stop) => stop.ruleId).filter((id) => !names.has(id));
  if (unnamed.length > 0) {
    const wires = await store(() =>
      env.prisma.appWire.findMany({
        where: { id: { in: unnamed } },
        select: { id: true, app: { select: { name: true } } },
      }),
    );
    for (const wire of wires) names.set(wire.id, `App ${wire.app.name}`);
  }
  const chainStopped = stops.map((stop) => ({
    ruleId: stop.ruleId,
    workflowName: names.get(stop.ruleId) ?? "",
    reason: stop.reason,
  }));
  return { ...(outcome.details ?? {}), chainStopped };
}

/**
 * Runs one action step and records it. A temporary failure (T093) is handled by the attempt:
 * - before the job's last attempt the step is recorded as failed-with-retry and TemporaryStepError is
 *   thrown, so BullMQ runs the job again and the run resumes at this step;
 * - on the last attempt the step is recorded as failed, the list stops, and the run ends FAILED with
 *   the step's reason (runRule).
 * A permanent failure is recorded as any failed step is; the job does not retry.
 */
async function runAction(step: workflowV2.ActionStep, env: RunEnv): Promise<void> {
  // The run starts acting here, so it counts against the allowance now (fix round 30c, I3). A refusal stops the list
  // before this step runs: nothing is recorded for it and the run ends PAUSED_PLAN.
  const decision = await env.countRun();
  if (!decision.allowed) {
    env.planPause = decision.message;
    env.stopped = true;
    return;
  }
  const startedAt = env.now().toISOString();
  const outcome = await executeAction(step, env);
  const finishedAt = env.now().toISOString();
  // A step that failed temporarily on an earlier attempt counts its attempts up in the run history.
  const earlier = env.prior.get(step.id);
  const attempt = earlier !== undefined && earlier.retrying === true ? earlier.attempt + 1 : 1;
  const temporary = outcome.status === "failed" && classifyFailure(outcome) === "temporary";
  const reason = outcome.plainReason ?? GENERIC_FAILURE;

  const stepRecord: StoredStep = {
    stepId: step.id,
    kind: "action",
    type: step.type,
    status: outcome.status,
    plainReason: outcome.plainReason ?? null,
    details: await detailsWithChainStops(env, outcome),
    outputs: outcome.outputs ?? {},
    stopOnError: step.stopOnError,
    attempt,
    startedAt,
    finishedAt,
  };

  if (temporary && !env.lastAttempt) {
    await record(env, { ...stepRecord, retrying: true });
    throw new TemporaryStepError(step.id, reason);
  }

  await record(env, stepRecord);
  env.outputs[step.id] = outcome.outputs ?? {};
  if (outcome.status === "failed" && step.stopOnError) env.stopped = true;
  if (temporary) {
    // The last attempt: the run ends FAILED with this step's reason, and no later step runs.
    env.exhausted = reason;
    env.stopped = true;
  }
}

/**
 * A wait step's first arrival (T121, R10): it records itself `waiting` with the time it resumes, the wait's length from
 * now, and stops the attempt; runRule then sets the run WAITING. An arrival that finds a `waiting` record from an
 * attempt that died before the WAITING write keeps the resume time that record stored, so the wait keeps its time.
 */
async function runWait(step: workflowV2.WaitStep, env: RunEnv, earlier?: StoredStep): Promise<void> {
  const startedAt = earlier?.startedAt ?? env.now().toISOString();
  const storedAt = earlier?.details?.["resumeAt"];
  const stored = typeof storedAt === "string" ? new Date(storedAt) : null;
  const resumeAt =
    stored !== null && !Number.isNaN(stored.getTime())
      ? stored
      : new Date(env.now().getTime() + workflowV2.waitMinutes(step.duration) * MINUTE_MS);
  await record(env, {
    stepId: step.id,
    kind: "wait",
    type: "wait",
    status: "waiting",
    plainReason: null,
    details: { resumeAt: resumeAt.toISOString() },
    outputs: {},
    stopOnError: false,
    attempt: 1,
    startedAt,
    finishedAt: null,
  });
  env.waiting = { stepId: step.id, resumeAt };
}

/**
 * A branch takes the arm its first evaluation decided. A resumed run finds that decision
 * in its records and follows it, so a change to the item since then does not flip the arm.
 */
async function runBranch(step: workflowV2.BranchStep, env: RunEnv): Promise<void> {
  const recorded = env.prior.get(step.id);
  if (recorded !== undefined && recorded.kind === "branch" && isArm(recorded.outputs["arm"])) {
    await runSteps(recorded.outputs["arm"] === "then" ? step.then : step.else, env);
    return;
  }

  const evaluation = workflowV2.evaluateGroup(step.conditions, resolverFor(env.context), {
    timeZone: env.context.timeZone,
    now: env.startedAt,
    actorId: env.context.actorId,
  });
  const arm = evaluation.passed ? "then" : "else";
  const at = env.now().toISOString();
  await record(env, {
    stepId: step.id,
    kind: "branch",
    type: "branch",
    status: "succeeded",
    plainReason: null,
    details: { taken: arm, conditionResults: evaluation.results },
    outputs: { arm },
    stopOnError: false,
    attempt: 1,
    startedAt: at,
    finishedAt: at,
  });
  await runSteps(arm === "then" ? step.then : step.else, env);
}

async function runSteps(steps: readonly workflowV2.Step[], env: RunEnv): Promise<void> {
  for (const step of steps) {
    if (env.stopped || env.leaseLost || env.waiting !== null) return;

    // A wait the run reached earlier (T121). A resume's wait is over: its record closes as succeeded (the wait did what
    // it is for; 080 walk D5) and the steps after it run on the current values. Any other attempt waits again for the
    // time the record kept.
    if (step.kind === "wait") {
      const waitRecord = env.prior.get(step.id);
      if (waitRecord !== undefined && waitRecord.kind === "wait" && waitRecord.status === "waiting") {
        if (env.resumed) {
          await record(env, { ...waitRecord, status: "succeeded", finishedAt: env.now().toISOString() });
          continue;
        }
        await runWait(step, env, waitRecord);
        continue;
      }
    }

    // A step a resumed run recorded on an earlier attempt is not run again (T092), except a step that
    // failed temporarily (T093): it runs again. A branch is handled by runBranch, which follows its
    // recorded arm.
    const prior = env.prior.get(step.id);
    if (step.kind !== "branch" && prior !== undefined && prior.kind === step.kind && prior.retrying !== true) {
      env.outputs[step.id] = prior.outputs;
      // An earlier attempt's stop-on-error failure ends the list, as it did then.
      if (prior.status === "failed" && prior.stopOnError) {
        env.stopped = true;
        return;
      }
      continue;
    }

    if (step.kind === "branch") {
      await runBranch(step, env);
    } else if (step.kind === "wait") {
      await runWait(step, env);
    } else {
      await runAction(step, env);
    }
  }
}

/** Whether a user is an active, non-guest member of the workspace. */
async function ownerMayRun(prisma: PrismaClient, workspaceId: string, ownerId: string): Promise<boolean> {
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId: ownerId, isActive: true, role: { not: "GUEST" } },
    select: { id: true },
  });
  return member !== null;
}

/**
 * Tells the workspace that a run found its owner gone and paused the rule (fix round 30c, M8). It sends the
 * `workflow.owner_left` notices a leave sends, through `notifyOwnerLeft`, which also publishes `workflow:updated`.
 * No hand-over happens here, so the notice names no new owner and an admin takes the workflow over. A failure is
 * reported and never thrown: the pause has committed and the run still ends skipped.
 */
async function noticeOwnerGone(
  prisma: PrismaClient,
  workflow: { id: string; name: string; workspaceId: string },
  ownerId: string,
  report: ReportFn,
): Promise<void> {
  try {
    const { notifyOwnerLeft } = await import("../../services/workflow/owner-left.service.js");
    const { isPendingInvite } = await import("../../services/invite.service.js");
    const membership = await prisma.workspaceMember.findFirst({
      where: { workspaceId: workflow.workspaceId, userId: ownerId },
      select: { isActive: true },
    });
    // The owner and admins who can act on the workflow, the leaving person excluded, as a leave's notice lists them.
    const admins = await prisma.workspaceMember.findMany({
      where: {
        ...administratorWhere(workflow.workspaceId),
        userId: { not: ownerId },
      },
      select: { userId: true, inviteTokenHash: true, user: { select: { clerkId: true } } },
      orderBy: { joinedAt: "asc" },
    });
    const workspace = await prisma.workspace.findUnique({ where: { id: workflow.workspaceId }, select: { slug: true } });
    const base = (process.env["APP_URL"] ?? "http://localhost:3000").replace(/\/+$/, "");
    await notifyOwnerLeft(prisma, [
      {
        workflowId: workflow.id,
        workflowName: workflow.name,
        workspaceId: workflow.workspaceId,
        reason: membership?.isActive === false ? "deactivated" : "left",
        newOwnerId: null,
        url: workspace?.slug ? `${base}/${workspace.slug}/workflows/${workflow.id}` : null,
        recipientIds: admins.filter((row) => !isPendingInvite(row)).map((row) => row.userId),
        leavingUserId: ownerId,
      },
    ]);
  } catch (err) {
    report(err, { tags: { area: "workflow-run", reason: "owner-left-notice" }, extra: { workflowId: workflow.id } });
  }
}

// ─── The run ────────────────────────────────────────────────────────────────

/**
 * Runs one event against one rule. Returns the run's id and status, or the reason the
 * run was skipped without a record, or `busy` when another job holds the run. Calling it
 * again for the same (rule, event) returns the run that finished, and runs nothing.
 */
export async function runRule(
  prisma: PrismaClient,
  job: RunRuleJob,
  deps: RunRuleDeps = {},
): Promise<RunRuleResult> {
  const now = deps.now ?? (() => new Date());
  const report: ReportFn = deps.report ?? reportError;

  // A skip whose run row already exists (the job was re-enqueued, or the rule changed under a
  // waiting or stale run) ends that run CANCELLED with a plain reason, so it does not stay RUNNING.
  // Ending a run takes its lease first: a run another job is executing is left to that job, and a
  // lease that has expired (or no lease store) is taken as the runner takes it. `keepWaiting` leaves
  // a WAITING run as it is: it keeps the rule version it started with (research R10).
  const endSkipped = async (
    reason: string,
    plainReason: string,
    opts: { keepWaiting?: boolean } = {},
  ): Promise<RunRuleResult> => {
    const run = await getRunByEvent(prisma, job.ruleId, job.eventId);
    if (run === null || isTerminal(run.status)) return skipped(reason);
    if (opts.keepWaiting === true && run.status === "WAITING") return skipped(reason);
    const hold = await acquireLease(deps.lease, run.id, randomUUID());
    if (hold === "busy") return skipped(reason);
    try {
      await finishRun(prisma, run.id, {
        status: "CANCELLED",
        finishedAt: now(),
        durationMs: now().getTime() - run.startedAt.getTime(),
        error: plainReason,
      });
    } finally {
      await releaseLease(hold, run.id, report);
    }
    return skipped(reason);
  };

  const rule = await prisma.workflowRule.findUnique({
    where: { id: job.ruleId },
    include: {
      workflow: {
        select: { id: true, name: true, workspaceId: true, projectId: true, ownerId: true, createdById: true, isActive: true },
      },
    },
  });
  if (rule === null) return endSkipped("the rule no longer exists", RULE_DELETED);
  if (!rule.isActive) return endSkipped("the rule is off", RULE_OFF);
  if (!rule.workflow.isActive) return endSkipped("the workflow is off", WORKFLOW_OFF);
  if (rule.pausedReason !== null) return endSkipped("the rule is paused", RULE_PAUSED);
  if (rule.schemaVersion !== 2) return endSkipped("the rule has not been converted", RULE_NOT_CONVERTED);
  // A resume runs the event its run started on: a trigger changed since then does not stop it, because the version the
  // run started on decides its steps (R10). Any other job for a changed trigger leaves a WAITING run as it is.
  const isResume = job.resumeStepId !== undefined;
  if (!isResume && rule.triggerType !== job.event.type) {
    return endSkipped("the event is not this rule's trigger", TRIGGER_CHANGED, { keepWaiting: true });
  }
  if (job.event.workspaceId !== rule.workflow.workspaceId) {
    return endSkipped("the event belongs to another workspace", OTHER_WORKSPACE);
  }
  // An event with no project (a webhook, a schedule) is not in another project; only an event that names one is checked.
  if (rule.workflow.projectId !== null && job.event.projectId != null && rule.workflow.projectId !== job.event.projectId) {
    return endSkipped("the event is outside the workflow's project", OTHER_PROJECT);
  }

  const existing = await getRunByEvent(prisma, rule.id, job.eventId);
  if (existing !== null && isTerminal(existing.status)) {
    return { runId: existing.id, status: existing.status, reused: true };
  }
  // A WAITING run moves only by its resume job (T121). Any other job for it leaves it waiting.
  if (existing?.status === "WAITING" && !isResume) {
    return { runId: existing.id, status: "WAITING", reused: true };
  }

  // A run that has started runs the version it started on (R6, R10): a resumed run reads that version by its hash.
  const loaded =
    existing !== null && existing.definitionHash !== null
      ? await loadStoredDefinition(prisma, rule.workflow, rule, existing.definitionHash)
      : await loadRunnableDefinition(prisma, rule.workflow, rule);
  if (!loaded.ok) {
    // A workflow waiting for an approval records no run: nothing is started or written (T102).
    if (loaded.waiting === true) return endSkipped(loaded.problem, APPROVAL_WAITING);
    report(new Error(loaded.problem), {
      tags: { area: "workflow-run", reason: "unparseable-definition" },
      extra: { ruleId: rule.id, workflowId: rule.workflow.id },
    });
    return endSkipped(loaded.problem, DEFINITION_UNREADABLE);
  }
  const { definition } = loaded;

  // A run that already started acting (a stale job of a RUNNING run) skips the owner check and the plan gate. A wait's
  // resume checks them as a new run does (T121): the owner must still be an active member and the plan must still allow
  // automation. A failed check cancels the waiting run with its reason (endSkipped cancels a run that is not kept).
  const resuming = existing !== null;
  const owner = rule.workflow.ownerId ?? rule.workflow.createdById;
  if (!resuming || isResume) {
    if (!(await ownerMayRun(prisma, rule.workflow.workspaceId, owner))) {
      const paused = await prisma.workflowRule.updateMany({
        where: { id: rule.id, pausedReason: null },
        data: { pausedReason: "owner_left" },
      });
      // Only the call that made the pause tells the workspace: a rule another call already paused was told then (M8).
      if (paused.count > 0) await noticeOwnerGone(prisma, rule.workflow, owner, report);
      return endSkipped("owner left", OWNER_INACTIVE);
    }
    const gateReason = deps.gate === undefined ? null : await deps.gate(rule.workflow.workspaceId);
    if (gateReason !== null) return endSkipped(gateReason, gateReason);
  }

  // The claim (T121, R10): a resume moves its run WAITING → RUNNING, conditional on the wait's step. Of two resume jobs
  // for one wait only one claims the run; the other finds nothing to claim and does nothing. The same conditional-update
  // style as the cancel (run.service finishRun `expectStatus`).
  const resumeStepId = job.resumeStepId;
  if (resumeStepId !== undefined) {
    if (existing === null || !(await store(() => claimWaitingRun(prisma, existing.id, resumeStepId)))) {
      return skipped("the run is not waiting for this step");
    }
  }

  const started = now();
  const { run, created } = await store(() =>
    startRun(prisma, {
      ruleId: rule.id,
      workflowId: rule.workflow.id,
      eventId: job.eventId,
      event: job.event,
      definitionHash: definition.definitionHash,
      causedByWorkflowId: job.origin?.workflowId ?? null,
      origin: job.origin ?? null,
      startedAt: started,
    }),
  );
  if (!created && isTerminal(run.status)) return { runId: run.id, status: run.status, reused: true };

  // Only one job runs this run's steps. A job that does not get the lease leaves the run alone
  // and the worker reschedules it.
  const hold = await acquireLease(deps.lease, run.id, randomUUID());
  if (hold === "busy") return { busy: true };

  // A run's duration counts from its own start, so a resumed run's time includes the wait.
  const elapsed = (): number => now().getTime() - run.startedAt.getTime();
  const end = async (status: TerminalRunStatus, error: string | null = null): Promise<RunRuleResult> => {
    const ended = await store(() => finishRun(prisma, run.id, { status, finishedAt: now(), durationMs: elapsed(), error }));
    if (ended) return { runId: run.id, status, reused: false };
    // Another job ended the run first: report the status it wrote.
    const current = await store(() => getRunByEvent(prisma, rule.id, job.eventId));
    return { runId: run.id, status: current?.status ?? status, reused: true };
  };

  // The run's count against the allowance, asked once per attempt (fix round 30c, I3). recordRunStart is idempotent per
  // run, so a later attempt or resume that asks again gets the same answer from its marker.
  let counted: Promise<RunStartDecision> | null = null;
  const countRun = (): Promise<RunStartDecision> => {
    if (counted !== null) return counted;
    counted = store(() => recordRunStart(prisma, { workspaceId: rule.workflow.workspaceId, runId: run.id }));
    return counted;
  };

  // A wait step ended this attempt (T121, R10): the run goes WAITING at its step with the resume time, then the resume job
  // is enqueued. The database write comes first, so the resume cannot run before the run is WAITING. A run another write
  // ended meanwhile keeps that status. A failed enqueue is reported and left to the schedule tick, which enqueues the
  // resume once it is late.
  const enterWait = async (wait: WaitPoint): Promise<RunRuleResult> => {
    const moved = await store(() => markRunWaiting(prisma, run.id, { stepPointer: wait.stepId, resumeAt: wait.resumeAt }));
    if (!moved) {
      const latest = await store(() => getRunByEvent(prisma, rule.id, job.eventId));
      return { runId: run.id, status: latest?.status ?? "CANCELLED", reused: true };
    }
    if (deps.enqueueResume !== undefined) {
      try {
        await deps.enqueueResume({
          runId: run.id,
          ruleId: rule.id,
          eventId: job.eventId,
          stepId: wait.stepId,
          resumeAt: wait.resumeAt,
          event: job.event,
          origin: job.origin ?? null,
        });
      } catch (err) {
        report(err, { tags: { area: "workflow-run", reason: "resume-enqueue" }, extra: { runId: run.id, stepId: wait.stepId } });
      }
    }
    return { runId: run.id, status: "WAITING", reused: false };
  };

  try {
    try {
      // Read the run again under the lease: the copy above may be stale (another job may have
      // finished it while this one waited). The steps and conditions come from this read.
      const current = await store(() => prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } }));
      if (isTerminal(current.status)) return { runId: run.id, status: current.status, reused: true };

      const context = await store(() =>
        buildRunContext(prisma, {
          rule: { trigger: definition.rule.trigger },
          workflow: { name: rule.workflow.name, workspaceId: rule.workflow.workspaceId },
          event: job.event,
        }),
      );
      // A resumed run whose item was deleted while it waited is cancelled with that reason (T121); a new run fails.
      if (context.itemMissing) {
        return isResume ? await end("CANCELLED", ITEM_DELETED) : await end("FAILED", MISSING_ITEM);
      }
      // Asked before the conditions, so that nothing of the item is read into the run, and again after a wait.
      if (!(await itemOpens(prisma, owner, job.event.workspaceId, itemOf(job.event)))) return await end("SKIPPED", OWNER_CANNOT_OPEN);

      // Conditions are evaluated once per run. A resumed run keeps the first result, which
      // can only have passed (a run that did not match is terminal).
      if (current.conditionResults === null) {
        const evaluation = workflowV2.evaluateGroup(definition.rule.conditions, resolverFor(context), {
          timeZone: context.timeZone,
          now: started,
          actorId: context.actorId,
        });
        await store(() => recordConditionResults(prisma, run.id, evaluation.results));
        if (!evaluation.passed) return await end("NOT_MATCHED");
      }

      // This run's own origin: the one its changes carry (contracts/events.md rule 3). A top-level
      // run's changes are depth 1; a run started by another workflow's change adds one hop.
      const origin: EventOrigin = {
        workflowId: rule.workflow.id,
        ruleId: rule.id,
        runId: run.id,
        chain: [...(job.origin?.chain ?? []), rule.workflow.id],
        depth: (job.origin?.depth ?? 0) + 1,
      };
      const env: RunEnv = {
        prisma,
        runId: run.id,
        context,
        event: job.event,
        causedBy: job.origin ?? null,
        source: {
          kind: "workflow",
          workflowId: rule.workflow.id,
          workflowName: rule.workflow.name,
          runId: run.id,
          ruleId: rule.id,
          origin,
        },
        ownerId: owner,
        workspaceId: rule.workflow.workspaceId,
        trigger: definition.rule.trigger,
        definitionHash: definition.definitionHash,
        startedAt: started,
        now,
        report,
        hold,
        prior: new Map(readSteps(current.steps).map((step): [string, StoredStep] => [step.stepId, step])),
        steps: readSteps(current.steps),
        outputs: {},
        stopped: false,
        leaseLost: false,
        lastAttempt: deps.lastAttempt ?? true,
        exhausted: null,
        refusals: [],
        resumed: isResume,
        waiting: null,
        countRun,
        planPause: null,
      };
      await runSteps(definition.rule.steps, env);
      // The lease went during a step: another job now owns the run, so this one writes nothing more.
      if (env.leaseLost) return skipped("lease lost");
      // The allowance refused the run at its first action step (fix round 30c, I3): it ends PAUSED_PLAN, having acted on nothing.
      if (env.planPause !== null) return await end("PAUSED_PLAN", env.planPause);
      // A step the owner could no longer do asks for a new approval, once per definition (T102).
      if (env.refusals.length > 0) {
        await askAfterRightsChange(
          prisma,
          { id: rule.workflow.id, workspaceId: rule.workflow.workspaceId, projectId: rule.workflow.projectId, ownerId: owner },
          definition.definitionHash,
          env.refusals,
          report,
        );
      }
      // A wait step stopped the list (T121): the run is WAITING until its resume job.
      if (env.waiting !== null) return await enterWait(env.waiting);
      // A temporary step failure on the last attempt ends the run FAILED with that step's reason (T093).
      if (env.exhausted !== null) return await end("FAILED", env.exhausted);
      return await end(statusOf(env.steps));
    } catch (err) {
      // Store errors: the run stays RUNNING, and the job retries and resumes it.
      if (err instanceof RunStoreError) throw err.original;
      // A temporary step failure before the last attempt: the run stays RUNNING for the retry to resume.
      if (err instanceof TemporaryStepError) throw err;
      // Any other unexpected error ends the run once as FAILED, then the error is rethrown.
      try {
        await finishRun(prisma, run.id, { status: "FAILED", finishedAt: now(), durationMs: elapsed(), error: GENERIC_FAILURE });
      } catch (finishError) {
        report(finishError, { tags: { area: "workflow-run", reason: "finish-failed" }, extra: { runId: run.id } });
      }
      throw err;
    }
  } finally {
    await releaseLease(hold, run.id, report);
  }
}
