import type { MemberRole, PrismaClient, Task } from "@prisma/client";
import { workflowV2, type SubCalendarScope } from "@axon/shared-types";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { buildRunContext, resolverFor } from "../../lib/workflow/context.js";
import { planActionStep, type PlanStepInput } from "../../lib/workflow/runner.js";
// Registers every action module: a dry run must see the same actions as a real run, in any process.
import "../../lib/workflow/actions/index.js";
import type { WorkflowJobEvent } from "./events.js";
import { checkDefinitionDraft, describeProblem, type DefinitionProblem } from "./definition.service.js";
import { canOpenItem } from "./item-access.js";
import { OWNER_CANNOT_OPEN } from "./run-reasons.js";
import { stepLabel, toConditionResult } from "./run.service.js";
import { editableWorkflow, type ServiceFailure } from "./workflow.service.js";
import { openProject, openTask } from "../project-access/index.js";
import { checkPageAccess } from "../page/page-permission.service.js";
import { canAccessTable } from "../data-table-api/data-table-api.service.js";
import { hasCapability } from "../permission-resolver.service.js";
import { canViewSubCalendar } from "../calendar/permissions.js";
import { isWorkspaceAdmin } from "../process/permissions.js";

/** The refusal a missing item gets, and so the one an item the caller may not see gets (no difference in wording). */
const ITEM_NOT_FOUND = "The item was not found in this workspace";
/** The reason a dry run gives when the item is not one the trigger's own settings match. */
const FILTER_MISMATCH = "This item does not match the trigger's settings";
/**
 * The note a dry run gives when a status-change trigger's "from" part could not be checked: a picked
 * item has no previous status, so the part is left out of the check and the answer says so.
 */
const FROM_NOT_CHECKED = "The 'from' status was not checked: pick a sample with a previous status to test it";

// The dry run of an unsaved rule (spec 080, T065, R16, FR-017). `POST /workflows/:id/test` takes the
// draft, then:
//
//   1. checks it with the save's checks (shape, synchronous checks, references), nothing written;
//   2. builds the real run context from the chosen item (it must be in the workflow's workspace),
//      or from the sample event a schedule or webhook trigger is tested with;
//   3. evaluates the conditions, as a run does;
//   4. when they pass, plans each step on the path it takes: the owner's authority, the rendered
//      config and the module's `plan`, which writes nothing.
//
// Nothing is written: no run row, no lease, no effect, no event, no notification and no queued job.
// The answer's `wouldRun` is the condition result. When conditions do not pass, the steps are not
// planned, because a run would not run them.

/** The run id a dry run uses in place of a real one. No row has this id, so the steps find no prior effect. */
const DRY_RUN_ID = "dry-run";

export type DryRunItem = { kind: workflowV2.WorkflowItemKind; id: string };

/** The parts of a sample event a test may set. Anything else in the sample is ignored. */
export type DryRunSample = {
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  changed?: string[];
  data?: Record<string, unknown>;
};

export type DryRunInput = {
  /** The draft rule as the editor sent it. Checked by the save's checks. */
  rule: unknown;
  /** The item to test with. Null for a trigger with no item (schedule, webhook) or to use the sample alone. */
  item: DryRunItem | null;
  sample?: DryRunSample;
};

/**
 * A dry run's refusal: the workflow access refusals, a draft the save would refuse (VALIDATION_ERROR
 * with the save's details), or an item that is not in the workflow's workspace (NOT_FOUND).
 */
export type DryRunFailure =
  | ServiceFailure
  | { error: "VALIDATION_ERROR"; message: string; details?: DefinitionProblem };

export type DryRunResult = { data: workflowV2.TestResult } | DryRunFailure;

/** Plans a list of steps in order, recording each on the path taken. True when a stop-on-error failure ended the list. */
async function planList(
  steps: readonly workflowV2.Step[],
  input: PlanStepInput,
  out: workflowV2.TestStepResult[],
): Promise<boolean> {
  for (const step of steps) {
    if (step.kind === "branch") {
      // A branch takes the arm its conditions choose, as the runner does (the first evaluation decides it).
      const evaluation = workflowV2.evaluateGroup(step.conditions, resolverFor(input.context), {
        timeZone: input.context.timeZone,
        now: input.startedAt,
        actorId: input.context.actorId,
      });
      if (await planList(evaluation.passed ? step.then : step.else, input, out)) return true;
      continue;
    }
    if (step.kind === "wait") {
      out.push({ stepId: step.id, type: "wait", label: stepLabel("wait", "wait"), status: "would_wait" });
      continue;
    }

    const outcome = await planActionStep(step, input);
    input.outputs[step.id] = outcome.outputs ?? {};
    const label = stepLabel("action", step.type);
    if (outcome.status === "failed") {
      out.push({
        stepId: step.id,
        type: step.type,
        label,
        status: "would_fail",
        plainReason: outcome.plainReason ?? "Something went wrong",
      });
      if (step.stopOnError) return true;
      continue;
    }
    out.push({
      stepId: step.id,
      type: step.type,
      label,
      status: "would_succeed",
      ...(outcome.plainReason === undefined ? {} : { plainReason: outcome.plainReason }),
    });
  }
  return false;
}

/**
 * Whether the caller may see the item a dry run reads (fix round 17b, item 6). The item must be in the
 * workflow's workspace, and the caller must pass the access check the matching "get" uses: a task's
 * an open task, an open project (project-access), a page's view permission, a table's
 * workspace membership; a submission's `manage_form_submissions`; a calendar event's sub-calendar (no
 * grant read, so a team calendar is for its creator and admins); a member, the active-member list.
 * A process instance and an endpoint had no reusable read check: an admin or owner only. Any other kind
 * is refused, so a new kind is not readable by a dry run until it has a check here.
 */
async function itemVisible(
  prisma: PrismaClient,
  item: DryRunItem,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  switch (item.kind) {
    case "task": {
      const access = await openTask(prisma, item.id, userId, "read");
      return !("error" in access) && access.task.workspaceId === workspaceId;
    }
    case "project": {
      const access = await openProject(prisma, item.id, userId, "read");
      return !("error" in access) && access.project.workspaceId === workspaceId;
    }
    case "page": {
      const page = await prisma.page.findFirst({
        where: { id: item.id, workspaceId, deletedAt: null },
        select: { id: true },
      });
      return page !== null && (await checkPageAccess(prisma, item.id, userId, "view"));
    }
    case "entry":
    case "record": {
      const row = await prisma.baseRecord.findFirst({
        where: { id: item.id, deletedAt: null, table: { workspaceId } },
        select: { tableId: true },
      });
      return row !== null && (await canAccessTable(prisma, userId, row.tableId));
    }
    case "submission": {
      // The form's submissions are read by `manage_form_submissions` (the REST list's own capability).
      const row = await prisma.formSubmission.findFirst({
        where: { id: item.id, OR: [{ form: { workspaceId } }, { page: { workspaceId } }] },
        select: { id: true },
      });
      return row !== null && (await hasCapability(prisma, userId, workspaceId, "manage_form_submissions"));
    }
    case "event": {
      // The event's sub-calendar, read with the caller's role and no grant: a team-scoped calendar is then
      // visible to its creator and to admins only (a stricter answer than the calendar screen's).
      const row = await prisma.calendarEvent.findFirst({
        where: { id: item.id, deletedAt: null, subCalendar: { workspaceId } },
        select: { subCalendar: { select: { scope: true, createdById: true } } },
      });
      if (row === null) return false;
      const role = await memberRole(prisma, workspaceId, userId);
      return canViewSubCalendar(
        { userId, role },
        { scope: row.subCalendar.scope as SubCalendarScope, createdById: row.subCalendar.createdById },
        null,
      );
    }
    case "process": {
      // No reusable read check for a process instance was found: an admin or owner only (the report lists it).
      const row = await prisma.formProcessInstance.findFirst({
        where: { id: item.id, workspaceId },
        select: { id: true },
      });
      return row !== null && (await isWorkspaceAdmin(prisma, workspaceId, userId));
    }
    case "member": {
      // The member list is open to every active member, so the member is visible to any active member.
      const row = await prisma.workspaceMember.findFirst({
        where: { id: item.id, workspaceId },
        select: { id: true },
      });
      return row !== null && (await isActiveWorkspaceMember(prisma, workspaceId, userId));
    }
    case "webhook": {
      // No reusable read check for an endpoint was found: an admin or owner only (the report lists it).
      const row = await prisma.webhookEndpoint.findFirst({ where: { id: item.id, workspaceId }, select: { id: true } });
      return row !== null && (await isWorkspaceAdmin(prisma, workspaceId, userId));
    }
    case "none":
      return true;
    default:
      return false;
  }
}

/** The caller's role in a workspace, when they are an active member of it; otherwise null. */
async function memberRole(prisma: PrismaClient, workspaceId: string, userId: string): Promise<MemberRole | null> {
  const row = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true, workspace: { deletedAt: null } },
    select: { role: true },
  });
  return row?.role ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The trigger config the filter check uses. A status-change trigger's "from" part reads `before`; with no
 * sample `before` there is nothing to check it against, so that part is left out (`fromUnchecked`).
 */
function filterConfigFor(config: unknown, beforeGiven: boolean): { config: unknown; fromUnchecked: boolean } {
  if (beforeGiven || !isRecord(config) || typeof config["fromStatus"] !== "string") {
    return { config, fromUnchecked: false };
  }
  const rest: Record<string, unknown> = { ...config };
  delete rest["fromStatus"];
  return { config: rest, fromUnchecked: true };
}

/** A live task's state as an event's `after` carries it: the fields the task triggers read. */
function afterOfTask(task: Task): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    assigneeId: task.assigneeId,
    creatorId: task.creatorId,
    dueDate: task.dueDate,
    startDate: task.startDate,
    projectId: task.projectId,
    sectionId: task.sectionId,
    isSubtask: task.parentTaskId !== null,
  };
}

/**
 * The `data` keys the real producer puts on an event for a picked item (fix round 17d): a trigger filter reads
 * these (`formId`, `spaceId`, `tableId`, `subCalendarId`, `templateId`), so a dry run without them never matches
 * its own trigger. Read only after the item's visibility check. A sample's `data` wins over these keys.
 * A task's project and section ride on the event's `projectId` and `after`, not here, so a task has none.
 */
async function producedDataOf(prisma: PrismaClient, item: DryRunItem, workspaceId: string): Promise<Record<string, unknown>> {
  switch (item.kind) {
    case "submission": {
      // publishFormSubmitted (form.service.ts): `formId` and `submissionId`. A page submission has no form.
      const row = await prisma.formSubmission.findFirst({ where: { id: item.id }, select: { id: true, formId: true } });
      if (row === null) return {};
      return row.formId === null ? { submissionId: row.id } : { formId: row.formId, submissionId: row.id };
    }
    case "entry": {
      // space_entry.* (base-record.service.ts): `spaceId`, `tableId`, `entryId`; `spaceId` only for a space table.
      const row = await prisma.baseRecord.findFirst({
        where: { id: item.id, deletedAt: null, table: { workspaceId } },
        select: { tableId: true },
      });
      if (row === null) return {};
      const space = await prisma.space.findFirst({
        where: { tableId: row.tableId, deletedAt: null },
        select: { id: true },
      });
      return { tableId: row.tableId, entryId: item.id, ...(space === null ? {} : { spaceId: space.id }) };
    }
    case "record": {
      // record.field_changed (base-record.service.ts): `tableId`.
      const row = await prisma.baseRecord.findFirst({
        where: { id: item.id, deletedAt: null, table: { workspaceId } },
        select: { tableId: true },
      });
      return row === null ? {} : { tableId: row.tableId };
    }
    case "event": {
      // calendar.event_created (calendar-event.service.ts): `subCalendarId`.
      const row = await prisma.calendarEvent.findFirst({
        where: { id: item.id, deletedAt: null, subCalendar: { workspaceId } },
        select: { subCalendarId: true },
      });
      return row === null ? {} : { subCalendarId: row.subCalendarId };
    }
    case "process": {
      // form_process.instance_completed (engine.service.ts instanceCompletedEvent): `templateId`. The step
      // (`nodeId`) is not on the completion event, so a node trigger's step comes from the sample alone.
      const row = await prisma.formProcessInstance.findFirst({
        where: { id: item.id, workspaceId },
        select: { templateId: true },
      });
      return row === null ? {} : { templateId: row.templateId };
    }
    default:
      return {};
  }
}

/**
 * Dry-runs an unsaved rule of a workflow the caller may edit (editor). The workflow's access rule
 * applies first: a non-member gets NOT_FOUND, a guest or a member without the capability FORBIDDEN.
 */
export async function dryRunRule(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
  input: DryRunInput,
): Promise<DryRunResult> {
  const editable = await editableWorkflow(prisma, workflowId, userId);
  if (!("workflow" in editable)) return editable;
  const { workflow } = editable;

  // The draft is checked as one rule of the workflow's save would be (the version and conversion
  // checks belong to a save, not to a draft).
  const draft = await checkDefinitionDraft(prisma, {
    workspaceId: workflow.workspaceId,
    projectId: workflow.projectId,
    ownerId: workflow.ownerId,
    saverId: userId,
    save: { version: workflow.version, name: workflow.name, projectId: workflow.projectId, rules: [input.rule] },
  });
  if (!draft.ok) return { error: "VALIDATION_ERROR", message: describeProblem(draft.problem), details: draft.problem };
  const rule = draft.rules[0];
  if (rule === undefined) return { error: "VALIDATION_ERROR", message: "A rule is required" };

  const trigger = workflowV2.TRIGGERS[rule.trigger.type];
  if (input.item === null && trigger.itemKind !== "none" && trigger.itemKind !== "webhook") {
    return { error: "VALIDATION_ERROR", message: "Choose an item to test this rule with" };
  }
  if (input.item !== null && input.item.kind !== trigger.itemKind) {
    return { error: "VALIDATION_ERROR", message: "That item is not the kind this trigger watches" };
  }

  // The item is checked before anything is read from it. This also closes the sample route for a
  // task.deleted test: its loader falls back to the sample's `after` when the task is not found.
  if (input.item !== null && !(await itemVisible(prisma, input.item, workflow.workspaceId, userId))) {
    return { error: "NOT_FOUND", message: ITEM_NOT_FOUND };
  }

  const sample = input.sample ?? {};
  const picked = input.item !== null;
  // A picked item's event carries the keys its producer publishes; a sample's `data` keys win over them.
  const produced = input.item === null ? {} : await producedDataOf(prisma, input.item, workflow.workspaceId);
  // A picked item with no sample `before` is tested with an empty `before`: the change triggers then
  // see the item's state as a change from nothing, and a "from" part is left out below (FROM_NOT_CHECKED).
  const before = sample.before ?? (picked ? {} : undefined);
  const eventFor = (after: Record<string, unknown> | undefined): WorkflowJobEvent => ({
    eventId: `test:${workflow.id}`,
    type: rule.trigger.type,
    workspaceId: workflow.workspaceId,
    projectId: workflow.projectId,
    actorId: userId,
    item: { kind: trigger.itemKind, id: input.item?.id ?? null },
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    changed: sample.changed ?? [],
    data: { ...produced, ...(sample.data ?? {}) },
  });
  const contextFor = (event: WorkflowJobEvent) =>
    buildRunContext(prisma, {
      rule: { trigger: rule.trigger },
      workflow: { name: workflow.name, workspaceId: workflow.workspaceId },
      event,
    });

  // A picked item with no sample `after` is tested with its current state. The first context read finds
  // the task; the second is built on the event that carries that state, so the conditions see it too.
  let event = eventFor(sample.after);
  let context = await contextFor(event);
  if (picked && sample.after === undefined && context.task !== undefined) {
    event = eventFor(afterOfTask(context.task));
    context = await contextFor(event);
  }
  if (input.item !== null && context.itemMissing) return { error: "NOT_FOUND", message: ITEM_NOT_FOUND };

  // The project the event is in is the item's own (a task's project), as the publisher sets it. A
  // workflow for another project does not run for this change, so the test says it would not run.
  const runEvent: WorkflowJobEvent = { ...event, projectId: context.task?.projectId ?? workflow.projectId };
  const outsideProject =
    workflow.projectId !== null && runEvent.projectId != null && runEvent.projectId !== workflow.projectId;
  if (outsideProject) return { data: { wouldRun: false, conditionResults: [], steps: [] } };

  // The trigger's own filter, as the publisher applies it before a run is queued: an event it does not
  // match is not run at all, so the test says so before any condition is looked at.
  // A status change's "from" part reads `before`: with no sample `before` it is left out, and the answer says so.
  const filter = filterConfigFor(rule.trigger.config, sample.before !== undefined);
  const parsed = trigger.parseConfig(filter.config);
  const note = filter.fromUnchecked ? FROM_NOT_CHECKED : undefined;
  if (!parsed.ok || !trigger.matchesParsed(parsed.value, runEvent)) {
    return { data: { wouldRun: false, conditionResults: [], steps: [], reason: FILTER_MISMATCH } };
  }
  // The run asks this before the conditions, so the test does too.
  if (picked && !(await canOpenItem(prisma, workflow.ownerId, runEvent))) {
    return { data: { wouldRun: false, conditionResults: [], steps: [], reason: OWNER_CANNOT_OPEN } };
  }

  const now = new Date();
  const evaluation = workflowV2.evaluateGroup(rule.conditions, resolverFor(context), {
    timeZone: context.timeZone,
    now,
    actorId: userId,
  });
  const conditionResults = evaluation.results.map((result) => toConditionResult(result, context.fields));
  if (!evaluation.passed) {
    return { data: { wouldRun: false, conditionResults, steps: [], ...(note === undefined ? {} : { reason: note }) } };
  }

  const ruleId = rule.id ?? DRY_RUN_ID;
  const planInput: PlanStepInput = {
    prisma,
    context,
    event: runEvent,
    ownerId: workflow.ownerId,
    workspaceId: workflow.workspaceId,
    startedAt: now,
    source: {
      kind: "workflow",
      workflowId: workflow.id,
      workflowName: workflow.name,
      runId: DRY_RUN_ID,
      ruleId,
      origin: { workflowId: workflow.id, ruleId, runId: DRY_RUN_ID, chain: [workflow.id], depth: 1 },
    },
    causedBy: null,
    outputs: {},
    trigger: rule.trigger,
  };
  const steps: workflowV2.TestStepResult[] = [];
  await planList(rule.steps, planInput, steps);
  return { data: { wouldRun: true, conditionResults, steps, ...(note === undefined ? {} : { reason: note }) } };
}
