import { AsyncLocalStorage } from "node:async_hooks";
import type { PrismaClient } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { workflowRulesQueue } from "../../lib/queues.js";
import { reportError } from "../../lib/instrument.js";
import { workflowJobId } from "../../lib/workflow/job-ids.js";

// The workflow event publisher (spec 080, T021, R4 and R8; contracts/events.md).
//
// Services call `publishWorkflowEvents` after their write has committed. The
// publisher finds the rules that the events may fire, applies the matching steps
// of the contract (scope, filters, chaining opt-in), and enqueues one job per
// match on `workflow-rules`. Conditions are not evaluated here: the runner does
// that, so a rule whose conditions fail is still recorded.
//
// The app wires (spec 056) are matched here too (spec 080 T078): an enabled wire
// of the event's type in the event's workspace, whose source component names the
// event's primitive, enqueues an `app_wire` job. The worker checks the wire's
// condition and runs its action as the app's creator.
//
// It never throws. A failure goes to reportError and the caller gets zero jobs.

type TriggerType = workflowV2.TriggerType;
type TriggerDefinition = workflowV2.TriggerDefinition;
type ParsedTriggerConfig = workflowV2.ParsedTriggerConfig;
export type WorkflowEvent = workflowV2.WorkflowEvent;

/** The job name the runner worker listens for. */
export const RUN_JOB_NAME = "run-workflow-rule";
/** The job name an app wire job carries. The worker tells it apart by `kind: "app_wire"` (handleAppWireJob). */
export const WIRE_JOB_NAME = "evaluate-workflow-rule";
/** A chained run starts only below this depth (contracts/events.md rule 3). */
export const MAX_CHAIN_DEPTH = 5;
/** The largest serialised event a job carries (contracts/events.md rule 5). */
export const MAX_EVENT_BYTES = 64 * 1024;

/** Set on a run's changes, so the events they cause can chain. */
export type EventOrigin = {
  workflowId: string;
  ruleId: string;
  runId: string;
  /** Workflow ids in this chain, including the origin's. */
  chain: string[];
  /** 1 for a change made by a top-level run. */
  depth: number;
};

/**
 * The origin of the change in progress, for code that runs a step outside the queue (M2): the legacy executor
 * of an app wire. Set by runWithAmbientOrigin and read by publishWorkflowEvents when the caller passes none.
 */
const ambientOrigin = new AsyncLocalStorage<EventOrigin>();

/** Runs `fn` with `origin` as the ambient origin of every change it publishes. */
export function runWithAmbientOrigin<T>(origin: EventOrigin, fn: () => Promise<T>): Promise<T> {
  return ambientOrigin.run(origin, fn);
}

/** A matching rule that was not enqueued because the chain stopped. */
export type ChainStop = { ruleId: string; reason: "depth" | "loop" };

/**
 * What the caller gets back. `chainStopped` lists the matches the chain cut off. `error` is set
 * when a match could not be enqueued (a failed match or a failed enqueue); no error with zero
 * jobs means no rule matched. Callers that wrote a record for the event use it to retry.
 */
export type PublishResult = { enqueued: number; chainStopped: ChainStop[]; error?: true };

/** An event as a job carries it. `trimmed` is set when its `data` was cut to fit. */
export type WorkflowJobEvent = WorkflowEvent & { trimmed?: true };

export type WorkflowJobData = {
  ruleId: string;
  eventId: string;
  event: WorkflowJobEvent;
  origin: EventOrigin | null;
  /**
   * Set on a wait step's resume job (T121, R10): the id of the wait step the run waits at. Such a job claims the
   * run WAITING → RUNNING and continues after that step; without it the job is a plain run job.
   */
  resumeStepId?: string;
};

/**
 * An app wire run job (spec 056, moved here by spec 080 T078). It runs the wire's action as the
 * app's creator. `triggerPayload` is the legacy payload shape the wires were built against
 * (`legacyWirePayload`); `event` is what the wire's condition reads.
 */
export type WireJobData = {
  kind: "app_wire";
  wireId: string;
  appId: string;
  workspaceId: string;
  taskId?: string;
  actorId: string;
  triggerEvent: string;
  triggerPayload: Record<string, unknown>;
  event: WorkflowJobEvent;
  depth: number;
  chain: string[];
};

/**
 * Retry policy for a run job (delta 06c point 3). An infrastructure error leaves the run
 * RUNNING and throws, so the job retries and resumes the run. Three attempts, backing off
 * from 5 seconds.
 */
export const RUN_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 5000 },
};

/**
 * Whether this attempt of a run job is the last BullMQ makes (T093). `attemptsMade` counts the attempts that
 * already failed, so the attempt in hand is `attemptsMade + 1`. The runner ends a run on a temporary failure
 * only on this attempt; before it, the failure throws and the job runs again.
 */
export function isLastRunAttempt(attemptsMade: number, attempts?: number): boolean {
  return attemptsMade + 1 >= (attempts ?? RUN_JOB_OPTIONS.attempts);
}

/**
 * Retry policy for an app wire job (spec 080 fix round 21a). A wire has no run-once key and its action
 * may create a record, so a retry after a throw would create it again: one attempt, no retry.
 */
export const WIRE_JOB_OPTIONS = { attempts: 1 as const };

/**
 * An app's other wires start after its primary wire, which makes the app's record: what they make is
 * attached to that record.
 */
const AFTER_PRIMARY_WIRE_MS = 2000;

type BulkJobOpts = { jobId: string; attempts: number; delay?: number; backoff?: { type: "exponential"; delay: number } };

/** A rule run (`RUN_JOB_NAME`) or an app-wire run (`WIRE_JOB_NAME`), told apart by the job name. */
export type RunBulkJob = { name: typeof RUN_JOB_NAME; data: WorkflowJobData; opts: BulkJobOpts };
export type WireBulkJob = { name: typeof WIRE_JOB_NAME; data: WireJobData; opts: BulkJobOpts };
export type BulkJob = RunBulkJob | WireBulkJob;

/** A rule-run job, as opposed to an app-wire job. */
export function isRunJob(job: BulkJob): job is RunBulkJob {
  return job.name === RUN_JOB_NAME;
}

/** The part of the queue the publisher uses. The real queue satisfies it; tests pass a fake. */
export type WorkflowQueue = { addBulk(jobs: BulkJob[]): Promise<unknown> };

/**
 * `onlyRuleId` restricts the match to one rule. The schedule tick and the due-date scan use it:
 * their events name a single rule (`sched:<ruleId>:…`, `timed:<kind>:<ruleId>:…`), and without
 * the restriction a trigger with no filter (schedule) would also run every other rule of its type.
 */
export type PublishDeps = { queue?: WorkflowQueue; onlyRuleId?: string };

/** A rule that can match, with its trigger config already parsed. */
type Candidate = {
  ruleId: string;
  workflowId: string;
  projectId: string | null;
  runOnWorkflowChanges: boolean;
  definition: TriggerDefinition;
  /** Only `parseConfig` makes this value, so `matchesParsed` takes it and nothing raw. */
  config: ParsedTriggerConfig;
};

function isTriggerType(value: string): value is TriggerType {
  return (workflowV2.TRIGGER_TYPES as readonly string[]).includes(value);
}

/** The `config` of a stored `{ type, config }` trigger, or undefined when the JSON has another shape. */
function configOf(trigger: unknown): unknown {
  if (typeof trigger !== "object" || trigger === null || Array.isArray(trigger)) return undefined;
  return (trigger as Record<string, unknown>)["config"];
}

/**
 * One query for a workspace and its trigger types (R8). Rules come back only when
 * they are on, not paused, converted (schemaVersion 2) and in an active workflow.
 * Each config is parsed once here, so a per-event match does not parse it again.
 * A rule whose config does not parse is left out: its trigger could never match.
 */
async function loadCandidates(
  prisma: PrismaClient,
  workspaceId: string,
  types: TriggerType[],
): Promise<Map<TriggerType, Candidate[]>> {
  const rows = await prisma.workflowRule.findMany({
    where: {
      triggerType: { in: types },
      isActive: true,
      pausedReason: null,
      schemaVersion: 2,
      workflow: { workspaceId, isActive: true },
    },
    select: {
      id: true,
      workflowId: true,
      triggerType: true,
      trigger: true,
      runOnWorkflowChanges: true,
      workflow: { select: { projectId: true } },
    },
  });

  const byType = new Map<TriggerType, Candidate[]>();
  for (const row of rows) {
    if (!isTriggerType(row.triggerType)) continue;
    const definition = workflowV2.TRIGGERS[row.triggerType];
    const parsed = definition.parseConfig(configOf(row.trigger));
    if (!parsed.ok) {
      // A rule that cannot parse can never match. Report it once per lookup and skip it.
      reportError(new Error("workflow rule trigger config does not parse"), {
        tags: { area: "workflow-publish", reason: "unparseable-config" },
        extra: { ruleId: row.id, workspaceId, triggerType: row.triggerType },
      });
      continue;
    }
    const list = byType.get(row.triggerType) ?? [];
    list.push({
      ruleId: row.id,
      workflowId: row.workflowId,
      projectId: row.workflow.projectId,
      runOnWorkflowChanges: row.runOnWorkflowChanges,
      definition,
      config: parsed.value,
    });
    byType.set(row.triggerType, list);
  }
  return byType;
}

// ─── App wires (spec 056; matched here by spec 080 T078) ──────────────────────

/** A wire row as the publisher reads it: enabled, of a source event, in an app of the workspace. */
type WireRow = {
  id: string;
  appId: string;
  sourceEvent: string;
  sourceComponentId: string | null;
  sourceComponent: { kind: string; primitiveId: string } | null;
  isPrimaryActionWire: boolean;
  populatesInstancePointer: boolean;
  app: { createdById: string };
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The payload a wire was built against: the keys the old producer sent for this event type. */
export function legacyWirePayload(event: WorkflowEvent): Record<string, unknown> {
  const data = event.data;
  switch (event.type) {
    case "form.submitted": {
      // The submitted values first, so the platform's keys below cannot be overridden by a value of the same name.
      const submitted = data["values"];
      const values = isPlainRecord(submitted) ? submitted : {};
      return {
        ...values,
        formId: data["formId"],
        formName: data["formName"],
        submissionId: data["submissionId"],
        resultRecordId: data["resultRecordId"],
        values,
      };
    }
    case "form_process.instance_completed":
      return {
        instanceId: event.item.id,
        templateId: data["templateId"],
        templateName: data["templateName"],
        masterRecordId: data["masterRecordId"],
      };
    case "calendar.event_created":
      return {
        eventId: event.item.id,
        subCalendarId: data["subCalendarId"],
        title: data["title"],
        startDate: data["startDate"],
        endDate: data["endDate"],
      };
    default:
      return { ...data, itemId: event.item.id };
  }
}

function idOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The primitive an event names for a component kind, or null when the kind has none or the event lacks it. */
function sourcePrimitiveOf(kind: string, event: WorkflowEvent): string | null {
  switch (kind) {
    case "FORM":
      return idOf(event.data["formId"]);
    case "PROCESS":
      return idOf(event.data["templateId"]);
    case "SUB_CALENDAR":
      return idOf(event.data["subCalendarId"]);
    case "PROJECT":
      return idOf(event.projectId);
    default:
      return null;
  }
}

/**
 * Whether a wire runs for an event. A wire with no source component runs for every event of its
 * type in the workspace. One with a source component runs only when the event names that component's
 * primitive. A component row that is gone never matches (the wire cannot tell which source it wants).
 */
function wireMatches(wire: WireRow, event: WorkflowEvent): boolean {
  if (wire.sourceComponentId === null) return true;
  const component = wire.sourceComponent;
  if (component === null) return false;
  const primitive = sourcePrimitiveOf(component.kind, event);
  return primitive !== null && primitive === component.primitiveId;
}

/** One query for a workspace's enabled wires of the given source events (one per workspace group). */
async function loadWires(prisma: PrismaClient, workspaceId: string, types: TriggerType[]): Promise<Map<string, WireRow[]>> {
  const rows = await prisma.appWire.findMany({
    where: { enabled: true, sourceEvent: { in: types }, app: { workspaceId, deletedAt: null } },
    select: {
      id: true,
      appId: true,
      sourceEvent: true,
      sourceComponentId: true,
      sourceComponent: { select: { kind: true, primitiveId: true } },
      isPrimaryActionWire: true,
      populatesInstancePointer: true,
      app: { select: { createdById: true } },
    },
  });
  const byType = new Map<string, WireRow[]>();
  for (const row of rows) {
    const list = byType.get(row.sourceEvent) ?? [];
    list.push(row);
    byType.set(row.sourceEvent, list);
  }
  return byType;
}

/** Events grouped by workspace, with the distinct trigger types each group needs. */
function groupByWorkspace(
  events: WorkflowEvent[],
): Map<string, { events: WorkflowEvent[]; types: TriggerType[] }> {
  const groups = new Map<string, { events: WorkflowEvent[]; types: TriggerType[] }>();
  for (const event of events) {
    const group = groups.get(event.workspaceId) ?? { events: [], types: [] };
    group.events.push(event);
    if (!group.types.includes(event.type)) group.types.push(event.type);
    groups.set(event.workspaceId, group);
  }
  return groups;
}

/** Why a chained run may not start for a rule of `workflowId`, or null when it may. */
function chainStopReason(origin: EventOrigin, workflowId: string): ChainStop["reason"] | null {
  if (origin.chain.includes(workflowId)) return "loop";
  if (origin.depth >= MAX_CHAIN_DEPTH) return "depth";
  return null;
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

/**
 * The event as a job carries it, at most MAX_EVENT_BYTES. The largest `data`
 * keys go first, until it fits and `trimmed` is set. If `data` is emptied and the
 * event is still too large (a huge before or after), the states are dropped too.
 */
export function fitEvent(event: WorkflowEvent): WorkflowJobEvent {
  if (byteLength(event) <= MAX_EVENT_BYTES) return event;

  const keys = Object.keys(event.data).sort(
    (a, b) => byteLength(event.data[b]) - byteLength(event.data[a]),
  );
  const data: Record<string, unknown> = { ...event.data };
  for (const key of keys) {
    delete data[key];
    const candidate: WorkflowJobEvent = { ...event, data, trimmed: true };
    if (byteLength(candidate) <= MAX_EVENT_BYTES) return candidate;
  }

  return {
    eventId: event.eventId,
    type: event.type,
    workspaceId: event.workspaceId,
    projectId: event.projectId,
    actorId: event.actorId,
    item: event.item,
    changed: event.changed,
    data: {},
    trimmed: true,
  };
}

/**
 * The item kinds a project owns (a task belongs to one, a project is one). An event of these kinds
 * needs a project id; without it the publisher does not publish the event.
 */
const PROJECT_OWNED_KINDS: ReadonlySet<string> = new Set(["task", "project"]);

/**
 * Matches the events to the workflow rules and enqueues one run job per match.
 *
 * Matching, in the contract's order: trigger type, workspace, rule and workflow
 * active and not paused, schemaVersion 2 (all in the lookup), project scope, the
 * trigger's own filter, then the chaining opt-in and the chain checks.
 *
 * Job id `rule_<hash of ruleId and eventId>` (job-ids.ts): a repeated event enqueues once. All jobs of the
 * batch go in one `addBulk`. Any error is reported and the call returns zero jobs.
 *
 * @param origin  Set when the change was made by a workflow run (contracts/events.md rule 3).
 * @param deps    Injects the queue (tests). Defaults to the real `workflow-rules` queue.
 */
export async function publishWorkflowEvents(
  prisma: PrismaClient,
  events: WorkflowEvent[],
  callerOrigin?: EventOrigin,
  deps: PublishDeps = {},
): Promise<PublishResult> {
  // A change made inside a step that runs under an ambient origin chains as that step's change (M2),
  // even when the caller did not pass the origin on.
  const origin = callerOrigin ?? ambientOrigin.getStore();
  if (events.length === 0) return { enqueued: 0, chainStopped: [] };
  const queue: WorkflowQueue = deps.queue ?? workflowRulesQueue;

  // An event of a project-owned kind with no project is not published: with no project it would
  // reach every project's rules of the workspace (a missing project must never widen reach).
  const orphaned = events.filter((event) => PROJECT_OWNED_KINDS.has(event.item.kind) && event.projectId == null);
  if (orphaned.length > 0) {
    reportError(new Error("project-owned event has no project"), {
      tags: { area: "workflow-publish", reason: "missing-project" },
      extra: { eventIds: orphaned.map((event) => event.eventId), kinds: [...new Set(orphaned.map((event) => event.item.kind))] },
    });
  }
  const deliverable = orphaned.length === 0 ? events : events.filter((event) => !orphaned.includes(event));

  // The batch being matched, for the error report.
  let current: { workspaceId: string; types: TriggerType[]; count: number } | null = null;
  try {
    const jobs: BulkJob[] = [];
    const chainStopped: ChainStop[] = [];
    const jobIds = new Set<string>();
    let failed = false;

    for (const [workspaceId, group] of groupByWorkspace(deliverable)) {
      current = { workspaceId, types: group.types, count: group.events.length };
      const candidates = await loadCandidates(prisma, workspaceId, group.types);
      // A schedule tick or a due-date scan names one rule (onlyRuleId): no app wire runs for it either.
      const wiresByType = deps.onlyRuleId === undefined
        ? await loadWires(prisma, workspaceId, group.types)
        : new Map<string, WireRow[]>();

      for (const event of group.events) {
        for (const candidate of candidates.get(event.type) ?? []) {
          // Each candidate is isolated: a throw while matching or sizing it reports
          // that one rule, and the rest of the batch still enqueues.
          try {
            if (deps.onlyRuleId !== undefined && candidate.ruleId !== deps.onlyRuleId) continue;
            // Project scope (FR-018): a project's workflow does not see another project's events. An
            // event with no project (a webhook, a member joining, a schedule) is not in another project.
            if (candidate.projectId !== null && event.projectId != null && candidate.projectId !== event.projectId) {
              continue;
            }
            // The trigger's own filter, on the config parsed once per lookup (no re-parse per event).
            if (!candidate.definition.matchesParsed(candidate.config, event)) continue;

            const eventId = event.eventId;
            const jobId = workflowJobId("rule", candidate.ruleId, eventId);
            if (jobIds.has(jobId)) continue;
            jobIds.add(jobId);

            if (origin) {
              if (!candidate.runOnWorkflowChanges) continue;
              const stop = chainStopReason(origin, candidate.workflowId);
              if (stop !== null) {
                chainStopped.push({ ruleId: candidate.ruleId, reason: stop });
                continue;
              }
            }

            jobs.push({
              name: RUN_JOB_NAME,
              data: {
                ruleId: candidate.ruleId,
                eventId,
                event: fitEvent(event),
                origin: origin ?? null,
              },
              opts: { jobId, ...RUN_JOB_OPTIONS },
            });
          } catch (err) {
            failed = true;
            reportError(err, {
              tags: { area: "workflow-publish", reason: "rule-match" },
              extra: { ruleId: candidate.ruleId, workspaceId, eventId: event.eventId },
            });
          }
        }

        for (const wire of wiresByType.get(event.type) ?? []) {
          // The same isolation as a rule: a throw while matching one wire reports that wire only.
          try {
            if (!wireMatches(wire, event)) continue;

            const jobId = workflowJobId("wire", wire.id, event.eventId);
            if (jobIds.has(jobId)) continue;
            jobIds.add(jobId);

            // A wire has no workflow, so the chain's loop check (which compares workflow ids) never
            // matches it; the depth limit is what stops a chain of wires.
            if (origin) {
              const stop = chainStopReason(origin, wire.id);
              if (stop !== null) {
                chainStopped.push({ ruleId: wire.id, reason: stop });
                continue;
              }
            }

            const taskId = event.item.kind === "task" && event.item.id !== null ? event.item.id : undefined;
            jobs.push({
              name: WIRE_JOB_NAME,
              data: {
                kind: "app_wire",
                wireId: wire.id,
                appId: wire.appId,
                workspaceId,
                ...(taskId === undefined ? {} : { taskId }),
                // The app's creator runs the wire's action (T088 will check each step against this person).
                actorId: wire.app.createdById,
                triggerEvent: event.type,
                triggerPayload: legacyWirePayload(event),
                event: fitEvent(event),
                depth: origin ? origin.depth + 1 : 0,
                chain: origin?.chain ?? [],
              },
              opts: {
                jobId,
                ...WIRE_JOB_OPTIONS,
                ...(wire.populatesInstancePointer && !wire.isPrimaryActionWire ? { delay: AFTER_PRIMARY_WIRE_MS } : {}),
              },
            });
          } catch (err) {
            failed = true;
            reportError(err, {
              tags: { area: "workflow-publish", reason: "wire-match" },
              extra: { wireId: wire.id, workspaceId, eventId: event.eventId },
            });
          }
        }
      }
    }

    if (jobs.length > 0) await queue.addBulk(jobs);
    return failed ? { enqueued: jobs.length, chainStopped, error: true } : { enqueued: jobs.length, chainStopped };
  } catch (err) {
    reportError(err, {
      tags: { area: "workflow-publish" },
      extra: {
        workspaceId: current?.workspaceId,
        types: current?.types,
        count: current?.count,
      },
    });
    return { enqueued: 0, chainStopped: [], error: true };
  }
}
