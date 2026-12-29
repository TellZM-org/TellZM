import { prisma } from "@axon/db";
import type { Prisma, PrismaClient } from "@prisma/client";
import { PLAN_LIMIT_EXCEEDED, workflowV2 } from "@axon/shared-types";
import { executeAction, type ExecutorContext } from "../lib/workflow/action-executor.js";
// Registers every action module the runner calls (spec 080, T039, T040). Imported for its side effect.
import "../lib/workflow/actions/index.js";
import { Redis } from "ioredis";
import { DelayedError } from "bullmq";
import { runRule, type ResumeRequest, type RunRuleJob, type RunRuleResult } from "../lib/workflow/runner.js";
import { LEASE_TTL_MS, redisRunLease, type RunLease } from "../lib/workflow/run-lease.js";
import { cachedCompanyLookup, runWithSlot } from "../lib/workflow/inflight.js";
import { workflowJobId } from "../lib/workflow/job-ids.js";
import {
  RUN_JOB_NAME,
  RUN_JOB_OPTIONS,
  isLastRunAttempt,
  runWithAmbientOrigin,
  type WorkflowJobData,
  type WorkflowJobEvent,
} from "../services/workflow/events.js";
import { buildRunContext, resolverFor } from "../lib/workflow/context.js";
import { checkWireCondition } from "../lib/workflow/wire-condition.js";
import { wireAuthority, type WireActor } from "../services/workflow/authority.service.js";
import { aboutItem, itemOf, itemOpens } from "../services/workflow/item-access.js";
import { reportError } from "../lib/instrument.js";
import { workflowRulesQueue, emailsQueue, webhooksQueue, redisConnection } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { notifyLimitRefusalFromError } from "../services/automation-limit-notice.service.js";
import { tellWireStopped } from "../services/apps/wire.service.js";
import { resolveRefusalRecipients } from "../services/notification-recipients.service.js";
import { titleFromTrigger } from "../lib/workflow/trigger-answers.js";

const MAX_DISPATCH_DEPTH = 5; // Run-time recursion guard for AppWire chains

/**
 * The data of a job on `workflow-rules` that is not a run job (`run-workflow-rule`): an app wire job
 * the publisher enqueues (events.ts `WireJobData`), or a `kind: "workflow"` job queued before the
 * publisher rebuild (spec 080).
 */
type WorkflowRuleJobData = {
  /** "app_wire" (published by events.ts) or "workflow" (a job queued before the rebuild) */
  kind?: "workflow" | "app_wire";
  /** Set when kind="workflow" */
  ruleId?: string;
  /** Set when kind="workflow" */
  workflowId?: string;
  /** Set when kind="app_wire" */
  wireId?: string;
  /** Set when kind="app_wire" */
  appId?: string;
  /** Engine context propagated through wire chains */
  context?: { appInstanceId?: string };
  /**
   * Workflow ids already in the running chain. The publisher sets it from the origin of the change
   * (a run's own changes); the worker passes it to the executor as WorkflowContext.workflowChain so
   * a chain that would loop is refused at the first repeat.
   */
  chain?: string[];
  /** Set when kind="app_wire": the event the wire's condition and task context read (events.ts). */
  event?: WorkflowJobEvent;
  workspaceId: string;
  taskId?: string;
  actorId: string;
  triggerEvent: string;
  triggerPayload: Record<string, unknown>;
  depth: number;
};

const queues = {
  emails: emailsQueue,
  webhooks: webhooksQueue,
  workflowRules: workflowRulesQueue,
};

const worker = createWorker(
  "workflow-rules",
  async (job, token) => {
    // A run of the new kind: one event for one rule (events.ts).
    if (job.name === RUN_JOB_NAME) {
      // Fairness (T094, FR-036): at most 4 runs at once per workspace and 8 per company. Over the cap the
      // job waits 2-5 s (moved to delayed, not failed). A busy lease releases its slot before it waits.
      const data = job.data as WorkflowJobData;
      const workspaceId = data.event.workspaceId;
      return runWithSlot(
        slotRedis(),
        job,
        token,
        { workspaceId, companyId: await companyIdOf(workspaceId) },
        async () => rescheduleIfBusy(job, token, await runWorkflowJob(prisma, data, isLastRunAttempt(job.attemptsMade, job.opts.attempts))),
      );
    }

    const data = job.data as WorkflowRuleJobData;

    // ─── App Wire dispatch (feature 056-app-builder) ─────────────────────────
    if (data.kind === "app_wire") {
      return handleAppWireJob(prisma, data, Date.now());
    }

    // An old-shape workflow job, from before the rebuild.
    return rescheduleIfBusy(job, token, await runWorkflowRuleJob(prisma, data, job.id));
  },
  {
    concurrency: 16,
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 500 },
  },
);

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).

worker.on("completed", (job) => {
  console.log(`[workflow-rule-worker] Job ${job.id ?? "unknown"} completed`);
});

export type WorkflowRuleRunResult = RunRuleResult;

/** The part of a BullMQ job the reschedule uses. A real `Job` satisfies it. */
export type DelayableJob = { moveToDelayed(timestamp: number, token?: string): Promise<void> };

/**
 * A busy run (another job holds its lease) is not dropped: the job moves to delayed, past
 * the lease's life plus up to 5 seconds of jitter, and the processor throws DelayedError so
 * BullMQ does not count it as a failure (delta 06c point 3). Any other result is returned.
 */
export async function rescheduleIfBusy(
  job: DelayableJob,
  token: string | undefined,
  result: RunRuleResult,
  random: () => number = Math.random,
): Promise<RunRuleResult> {
  if (!("busy" in result)) return result;
  const jitterMs = Math.floor(random() * 5001);
  await job.moveToDelayed(Date.now() + LEASE_TTL_MS + jitterMs, token);
  throw new DelayedError();
}

let cachedLease: RunLease | null = null;
let cachedSlotRedis: Redis | null = null;

/** The in-flight slot client (T094), on the app's Redis, made on first use like the lease. */
function slotRedis(): Redis {
  if (cachedSlotRedis === null) cachedSlotRedis = new Redis(redisConnection);
  return cachedSlotRedis;
}

/** Workspace to company, cached for 60 s so a run does not query for it each time. */
const companyIdOf = cachedCompanyLookup(async (workspaceId) => {
  const row = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { companyId: true } });
  return row?.companyId ?? null;
});

/**
 * The run lease on the app's Redis. The client is made on first use, so a process that
 * never runs a workflow opens no Redis connection for it.
 */
function runLease(): RunLease {
  if (cachedLease === null) cachedLease = redisRunLease(new Redis(redisConnection));
  return cachedLease;
}

/**
 * A run job of the new kind (`run-workflow-rule`, events.ts). `lastAttempt` says whether BullMQ tries the job
 * again if this attempt fails with a temporary step failure (runner.ts).
 */
export async function runWorkflowJob(
  prisma: PrismaClient,
  job: WorkflowJobData,
  lastAttempt = true,
): Promise<RunRuleResult> {
  return runRule(prisma, job, {
    lease: runLease(),
    lastAttempt,
    enqueueResume: enqueueResumeJob,
  });
}

/**
 * The delayed job of a wait step (T121, R10): the same run job, naming the wait step it resumes, due at the wait's
 * resume time. Its id is the wait's own (`workflowJobId("resume", runId, stepId)`), so a second enqueue of the same wait
 * is dropped by the queue, and the schedule tick's re-enqueue of a lost job dedupes against a job that still exists.
 */
async function enqueueResumeJob(resume: ResumeRequest): Promise<void> {
  const data: WorkflowJobData = {
    ruleId: resume.ruleId,
    eventId: resume.eventId,
    event: resume.event,
    origin: resume.origin,
    resumeStepId: resume.stepId,
  };
  await workflowRulesQueue.add(RUN_JOB_NAME, data, {
    jobId: workflowJobId("resume", resume.runId, resume.stepId),
    delay: Math.max(0, resume.resumeAt.getTime() - Date.now()),
    ...RUN_JOB_OPTIONS,
  });
}

function isTriggerType(value: string): value is workflowV2.TriggerType {
  return (workflowV2.TRIGGER_TYPES as readonly string[]).includes(value);
}

/**
 * An old-shape workflow job, turned into the runner's job. The rule it names is one
 * saved before the rebuild, so the runner skips it (schemaVersion is not 2). The event
 * carries only what the old job held.
 *
 * The event id includes the BullMQ job id (ruling 6). Each old job is its own event, so
 * two jobs for the same rule do not share one run row, and a retry of one job reuses
 * its own row rather than another job's.
 */
function legacyRunJob(data: WorkflowRuleJobData, jobId: string | undefined): RunRuleJob | null {
  if (data.ruleId === undefined || !isTriggerType(data.triggerEvent)) return null;
  const eventId = `legacy:${data.ruleId}:${jobId ?? "unknown"}`;
  return {
    ruleId: data.ruleId,
    eventId,
    event: {
      eventId,
      type: data.triggerEvent,
      workspaceId: data.workspaceId,
      projectId: null,
      actorId: data.actorId,
      item: data.taskId === undefined ? { kind: "none", id: null } : { kind: "task", id: data.taskId },
      data: {},
    },
    origin: null,
  };
}

/**
 * One old-shape workflow job (kind "workflow"). Kept for jobs queued before the rebuild.
 * `jobId` is the BullMQ job id, which makes the event id unique per job (ruling 6).
 */
export async function runWorkflowRuleJob(
  prisma: PrismaClient,
  data: WorkflowRuleJobData,
  jobId?: string,
): Promise<RunRuleResult> {
  if (data.depth > MAX_DISPATCH_DEPTH) {
    console.warn(
      `[workflow-rule-worker] Max dispatch depth ${MAX_DISPATCH_DEPTH} exceeded for rule ${data.ruleId}; aborting chain.`,
    );
    return { skipped: "the chain is too deep" };
  }
  const job = legacyRunJob(data, jobId);
  if (job === null) return { skipped: "the job does not name a rule and a known trigger" };
  return runRule(prisma, job, {
    lease: runLease(),
  });
}

// ──────────────────────────────────────────────────────────────────────────
// App Wire dispatch (feature 056-app-builder)
// ──────────────────────────────────────────────────────────────────────────
//
// AppWire jobs share the same BullMQ queue as WorkflowRule jobs. The publisher
// (events.ts) matches the wires and enqueues them; this worker checks the wire's
// condition, the creator's membership and the task context, then runs the action
// through the shared executor. Two AppWire-specific hooks run around the action:
//
//   PRE-action  : if `wire.isPrimaryActionWire=true` AND no appInstanceId
//                 in context, create a new AppInstanceRecord and add its id
//                 to the action's context (so downstream wires write back
//                 to it via populatesInstancePointer).
//
//   POST-action : if `wire.populatesInstancePointer=true`, write the
//                 resulting record's id to the relevant pointer field on
//                 the AppInstanceRecord and emit `app_instance:pointer_populated`.
//
// A wire whose action the shared executor fails returns an error result, which
// is logged and returned as the job's result.

export async function handleAppWireJob(
  prisma: PrismaClient,
  data: WorkflowRuleJobData,
  startTime: number,
): Promise<{ status: string; details?: Record<string, unknown> }> {
  // Recursion guard
  if (data.depth > MAX_DISPATCH_DEPTH) {
    console.warn(
      `[app-wire-worker] Max dispatch depth ${MAX_DISPATCH_DEPTH} exceeded for wire ${data.wireId}; aborting chain.`,
    );
    return { status: "skipped", details: { reason: "max_depth_exceeded", depth: data.depth } };
  }

  if (!data.wireId) {
    console.error("[app-wire-worker] Missing wireId on app_wire job");
    return { status: "error", details: { reason: "missing_wireId" } };
  }

  const wire = await prisma.appWire.findUnique({
    where: { id: data.wireId },
    include: { app: { select: { id: true, deletedAt: true, workspaceId: true, name: true, createdById: true } } },
  });

  if (!wire || !wire.enabled || !wire.app || wire.app.deletedAt) {
    return { status: "skipped", details: { reason: "wire_inactive_or_app_deleted" } };
  }

  // A job without its event was queued before the publisher carried one (spec 080 T078). It has no
  // condition or task to read, so it is not run.
  if (data.event === undefined) {
    return { status: "skipped", details: { reason: "missing_event" } };
  }
  const triggerType = data.triggerEvent;
  if (!isTriggerType(triggerType)) {
    return { status: "skipped", details: { reason: "unknown_trigger" } };
  }

  // The run context of the event: the item it names (its task, when it is one) and the values a
  // condition reads. It is built once and shared by the condition and the task context below.
  const runContext = await buildRunContext(prisma, {
    rule: { trigger: { type: triggerType, config: {} } },
    workflow: { name: wire.app.name, workspaceId: wire.app.workspaceId },
    event: data.event,
  });

  // ─── Condition: no condition (null, or {} stored as no condition) always runs ──
  const condition = checkWireCondition(wire.condition);
  if (!condition.ok) {
    // A stored condition that does not check never runs: report it, and do not act on the event.
    reportError(new Error("app wire condition does not check"), {
      tags: { area: "app-wire", reason: "invalid_condition" },
      extra: { wireId: wire.id, appId: wire.appId, message: condition.message },
    });
    return { status: "skipped", details: { reason: "invalid_condition" } };
  }
  if (condition.group !== null && condition.group.items.length > 0) {
    const evaluation = workflowV2.evaluateGroup(condition.group, resolverFor(runContext), {
      timeZone: runContext.timeZone,
      now: new Date(startTime),
      // "Is the triggering person" is the person who made the change (the event's actor), not the creator.
      actorId: runContext.actorId,
    });
    if (!evaluation.passed) {
      return { status: "skipped", details: { reason: "condition_not_met" } };
    }
  }

  // ─── Actor: the app's creator as of this run runs the action ──────────────
  // The creator is read from the wire's app now, so a change of creator after the job was queued takes
  // effect. The wire reaches only as far as they do, and as far as the person who saved it last (spec 088):
  // otherwise somebody would act through a colleague's app. Wires from before spec 088 name nobody who saved them.
  const actorId = wire.app.createdById;
  const people: { who: WireActor; userId: string }[] = [{ who: "creator", userId: actorId }];
  if (wire.savedById !== null && wire.savedById !== actorId) people.push({ who: "saver", userId: wire.savedById });
  for (const { who, userId } of people) {
    // Both must still be active members of the workspace.
    const member = await prisma.workspaceMember.findFirst({
      where: { workspaceId: wire.app.workspaceId, userId, isActive: true },
      select: { id: true },
    });
    if (member === null) {
      await tellWireStopped(prisma, wire.id);
      return { status: "skipped", details: { reason: `${who}_not_member` } };
    }
    // The wire sees and changes what they can open (spec 086, R16), also an answer, a run or an event of a calendar.
    if (!(await itemOpens(prisma, userId, wire.app.workspaceId, itemOf(data.event)))) {
      await tellWireStopped(prisma, wire.id);
      return { status: "skipped", details: { reason: `${who}_cannot_open_item` } };
    }
  }

  // Load the workspace and the creator before anything is written. A throw after the instance record
  // is created would make a retry create a second one, so nothing between here and the action may throw
  // after a write (spec 080 fix round 21a).
  const [workspace, actor] = await Promise.all([
    prisma.workspace.findUnique({
      where: { id: wire.app.workspaceId },
      select: { id: true, name: true },
    }),
    prisma.user.findUnique({
      where: { id: actorId },
      select: { id: true, name: true, email: true },
    }),
  ]);
  if (!workspace || !actor) {
    return { status: "error", details: { reason: "workspace_or_actor_missing" } };
  }

  // The task the event names, shaped as the legacy workflow path shaped WorkflowContext.task (the row
  // the run context loaded: its live state, with workspace and project ids for the action to check).
  const wireTask: Record<string, unknown> =
    data.taskId !== undefined && runContext.task !== undefined ? { ...runContext.task } : {};

  // ─── Authority: the rights of these people for the action (T088). A wire has no approval, so a refusal stops it. ───
  // Checked before the pre-action hook below: a refused wire must not leave an instance record behind.
  for (const { who, userId } of people) {
    const refusal = await wireAuthority(
      { prisma, ownerId: userId, workspaceId: wire.app.workspaceId },
      { targetAction: wire.targetAction, actionConfig: wire.actionConfig },
      runContext.task === undefined ? undefined : { id: runContext.task.id, projectId: runContext.task.projectId },
      who,
    );
    if (refusal !== null) {
      await tellWireStopped(prisma, wire.id);
      return { status: "error", details: { reason: "not_allowed", message: refusal } };
    }
  }

  // ─── Pre-action hook: instance-record creation ───────────────────────────
  const submissionId =
    data.triggerEvent === "form.submitted" && typeof data.triggerPayload["submissionId"] === "string"
      ? data.triggerPayload["submissionId"]
      : null;
  let appInstanceId = data.context?.appInstanceId;
  if (!appInstanceId && !wire.isPrimaryActionWire && wire.populatesInstancePointer && submissionId !== null) {
    // The app's other wires of the same submission belong to the record its primary wire made.
    const made = await prisma.appInstanceRecord.findFirst({
      where: { appId: wire.appId, formSubmissionId: submissionId, deletedAt: null },
      select: { id: true },
    });
    appInstanceId = made?.id;
  }
  if (wire.isPrimaryActionWire && !appInstanceId) {
    const title = titleFromTrigger(data.triggerPayload, (wire.actionConfig ?? {}) as Record<string, unknown>);
    try {
      const instance = await prisma.appInstanceRecord.create({
        data: {
          appId: wire.appId,
          name: (title ?? `Untitled ${new Date().toISOString().slice(0, 10)}`).slice(0, 200),
          formSubmissionId: submissionId,
          createdById: actor.id,
        },
      });
      appInstanceId = instance.id;
      // TODO: emit app_instance:created (deferred — requires socket-service access in worker context)
    } catch (err) {
      console.error(
        "[app-wire-worker] Failed to create AppInstanceRecord:",
        err instanceof Error ? err.message : String(err),
      );
      return { status: "error", details: { reason: "instance_create_failed" } };
    }
  }

  // ─── Action execution via the shared action-executor ─────────────────────
  // Build a WorkflowAction from the wire and a WorkflowContext. The executor
  // returns details.recordId for the cross-feature actions, which feeds the
  // post-action pointer fan-in below.

  const wireAction = {
    type: wire.targetAction as Exclude<import("@axon/shared-types").ActionType, "conditional_branch">,
    config: (wire.actionConfig ?? {}) as Record<string, unknown>,
  };
  const wireContext: ExecutorContext = {
    task: wireTask,
    about: aboutItem(data.event),
    workspace: { id: workspace.id, name: workspace.name },
    trigger: { type: data.triggerEvent, payload: data.triggerPayload },
    actor: { id: actor.id, name: actor.name, email: actor.email },
    depth: data.depth,
    workflowChain: Array.isArray(data.chain) ? data.chain : [],
  };

  let primitiveId: string | null = null;
  try {
    // M2: the change this wire makes chains as one level deeper than the event that started it, so a wire that
    // feeds its own trigger stops at the depth limit (publishWorkflowEvents reads the ambient origin).
    const chain = Array.isArray(data.chain) ? data.chain : [];
    const result = await runWithAmbientOrigin(
      { workflowId: `wire:${wire.id}`, ruleId: wire.id, runId: `wire:${wire.id}`, chain, depth: data.depth + 1 },
      () => executeAction(prisma, wireAction, wireContext, false, queues),
    );
    if (result.status === "error") {
      console.error(
        `[app-wire-worker] Wire ${wire.id} action ${wire.targetAction} errored:`,
        result.details,
      );
      // Spec 078 T167 / FR-037 — a numeric plan limit also reaches the app's
      // creator once a day (the wire path's "automation's owner"); the same
      // active-member-else-owners resolution as the workflow path, and the
      // INNER details carry the upgradeUrl (findings 10a + 10b).
      const wireDetails = result.details as { code?: string; error?: string; details?: unknown } | undefined;
      if (wireDetails?.code === PLAN_LIMIT_EXCEEDED && wire.app.createdById) {
        const recipients = await resolveRefusalRecipients(prisma, wire.app.workspaceId, wire.app.createdById);
        if (recipients.length > 0) {
          const { companyId } = await prisma.workspace.findUniqueOrThrow({
            where: { id: wire.app.workspaceId },
            select: { companyId: true },
          });
          await notifyLimitRefusalFromError(prisma, {
            ownerUserIds: recipients,
            companyId,
            automationKind: "app_wire",
            automationId: wire.app.id,
            automationName: wire.app.name,
            error: {
              message: wireDetails.error ?? "A plan limit was reached",
              details: wireDetails.details,
            },
          });
        }
      }
      return { status: "error", details: { ...result.details, wireId: wire.id } };
    }
    primitiveId = (result.details["recordId"] as string | undefined) ?? null;
    console.log(
      `[app-wire-worker] Wire ${wire.id} dispatched: action=${wire.targetAction}, recordId=${primitiveId ?? "n/a"}, appInstanceId=${appInstanceId ?? "none"}`,
    );
  } catch (err) {
    console.error(
      `[app-wire-worker] Wire ${wire.id} threw:`,
      err instanceof Error ? err.message : String(err),
    );
    return { status: "error", details: { reason: "action_threw", wireId: wire.id } };
  }

  // ─── Post-action hook: pointer fan-in ────────────────────────────────────
  if (wire.populatesInstancePointer && appInstanceId && wire.instancePointerField && primitiveId) {
    try {
      const field = wire.instancePointerField as
        | "formSubmissionId"
        | "projectId"
        | "processInstanceId"
        | "calendarEventIds"
        | "pageId";

      if (field === "calendarEventIds") {
        // Append to the array (read-modify-write since JSON arrays don't support push)
        const existing = await prisma.appInstanceRecord.findUnique({
          where: { id: appInstanceId },
          select: { calendarEventIds: true },
        });
        const ids = Array.isArray(existing?.calendarEventIds) ? (existing.calendarEventIds as string[]) : [];
        await prisma.appInstanceRecord.update({
          where: { id: appInstanceId },
          data: { calendarEventIds: [...ids, primitiveId] as Prisma.InputJsonValue },
        });
      } else {
        await prisma.appInstanceRecord.update({
          where: { id: appInstanceId },
          data: { [field]: primitiveId },
        });
      }
      // TODO: emit app_instance:pointer_populated
    } catch (err) {
      console.error(
        `[app-wire-worker] Failed to populate pointer ${wire.instancePointerField} on instance ${appInstanceId}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return {
    status: "executed",
    details: {
      wireId: wire.id,
      targetAction: wire.targetAction,
      durationMs: Date.now() - startTime,
      appInstanceId,
      primitiveId,
    },
  };
}

export { worker as workflowRuleWorker };
