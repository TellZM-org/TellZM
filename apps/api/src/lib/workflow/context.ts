import type { PrismaClient, Task } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import type { WorkflowJobEvent } from "../../services/workflow/events.js";

// Run context (spec 080, T023, R7). A run evaluates conditions and renders
// placeholders against one flat map of values, built here from the event and the
// item the event names.
//
// `values` holds two things:
// - a flat entry per path the trigger offers ("task.status", "before.dueDate",
//   "task.customFields.<fieldId>"). A wildcard ("task.customFields.*") expands to one
//   entry per key that actually exists. A path with no value is null, never missing.
// - the nested roots ("task", "before", "webhook", ...). `renderTemplate` tries the
//   flat key first and then walks the root, so `{{webhook.body.items[0].name}}` works.

type ConditionFieldDescriptor = workflowV2.ConditionFieldDescriptor;
type ConditionFieldKind = workflowV2.ConditionFieldKind;
type PathSegment = workflowV2.PathSegment;
type WorkflowEvent = workflowV2.WorkflowEvent;
type WorkflowItemKind = workflowV2.WorkflowItemKind;
/** An event as a job carries it: possibly trimmed, with its dropped `data` to reload. */
export type ContextEvent = WorkflowJobEvent;

/** The part of a rule the context needs: its trigger, with the config the trigger's fields read. */
export type ContextRule = { trigger: workflowV2.RuleTrigger };
export type ContextWorkflow = { name: string; workspaceId: string };
export type BuildContextInput = { rule: ContextRule; workflow: ContextWorkflow; event: ContextEvent };

export type RunContext = {
  /** Flat path to value for every offered path, plus the nested roots placeholders walk. */
  values: Record<string, unknown>;
  /** The trigger's condition fields, for `resolverFor`. */
  fields: ConditionFieldDescriptor[];
  /** The workspace's zone, for calendar-day comparisons and rendered dates. */
  timeZone: string;
  actorId: string | null;
  item: { kind: WorkflowItemKind; id: string | null };
  /** True when the item the event names no longer exists. The run fails with that reason. */
  itemMissing: boolean;
  /** The loaded task row, when the item is a live task. */
  task?: Task;
};

type Loaded = { missing: boolean; roots: Record<string, unknown>; task?: Task };

const MISSING: Loaded = { missing: true, roots: {} };
const SCHEDULE_PREFIX = "sched";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/** A zone the Intl API accepts, or UTC. A bad stored zone must not fail the run. */
function validZone(zone: string | null | undefined): string {
  if (zone === null || zone === undefined || zone === "") return "UTC";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/**
 * A date-kind value from a queued event. Only an ISO date-time with an offset becomes
 * a Date: a bare day stays a string (a Date at UTC midnight would shift a day in
 * western zones), and so does a wall-clock time with no offset (the condition
 * evaluator reads its date part directly).
 */
function dateFromQueue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed;
}

/** Copies a before/after state, turning its top-level date-kind fields into Dates. */
function stateWithDates(
  state: Record<string, unknown> | undefined,
  prefix: "before" | "after",
  fields: readonly ConditionFieldDescriptor[],
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(state ?? {}) };
  for (const field of fields) {
    if (field.kind !== "date" && field.kind !== "datetime") continue;
    if (!field.path.startsWith(`${prefix}.`)) continue;
    const key = field.path.slice(prefix.length + 1);
    if (key.includes(".") || key.endsWith("*") || !Object.hasOwn(copy, key)) continue;
    copy[key] = dateFromQueue(copy[key]);
  }
  return copy;
}

/** The value at a parsed path, read through own properties only. */
function valueAt(root: unknown, steps: readonly PathSegment[]): unknown {
  let current: unknown = root;
  for (const step of steps) {
    if (typeof current !== "object" || current === null) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(current, String(step));
    if (descriptor === undefined) return undefined;
    current = descriptor.value;
  }
  return current;
}

function valueAtPath(roots: Record<string, unknown>, path: string): unknown {
  const steps = workflowV2.parsePath(path);
  return steps === null ? undefined : valueAt(roots, steps);
}

async function workspaceTimeZone(prisma: PrismaClient, workspaceId: string): Promise<string> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { timezone: true } });
  return validZone(workspace?.timezone);
}

/**
 * A person's name, read only when they are an active member of the workspace. A user
 * from another workspace (or no longer a member) has no name in this run's context.
 */
async function userName(prisma: PrismaClient, workspaceId: string, userId: string | null): Promise<string | null> {
  if (userId === null) return null;
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true },
    select: { user: { select: { name: true } } },
  });
  return member?.user.name ?? null;
}

/** The task's values as the condition fields name them. Custom fields are keyed by field id. */
function taskRoot(row: Task & {
  tags: { tagId: string }[];
  customValues: { customFieldId: string; value: unknown }[];
}): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    assigneeId: row.assigneeId,
    creatorId: row.creatorId,
    dueDate: row.dueDate,
    startDate: row.startDate,
    projectId: row.projectId,
    sectionId: row.sectionId,
    isSubtask: row.parentTaskId !== null,
    tags: row.tags.map((tag) => tag.tagId),
    customFields: Object.fromEntries(
      row.customValues.map((value): [string, unknown] => [value.customFieldId, value.value]),
    ),
  };
}

async function loadTask(prisma: PrismaClient, event: WorkflowEvent, workspaceId: string): Promise<Loaded> {
  const id = event.item.id;
  if (id === null) return MISSING;
  const row = await prisma.task.findFirst({
    where: { id, workspaceId, deletedAt: null },
    include: {
      assignee: { select: { name: true } },
      tags: { select: { tagId: true } },
      customValues: { select: { customFieldId: true, value: true } },
    },
  });
  if (row !== null) {
    return {
      missing: false,
      task: row,
      roots: { task: taskRoot(row), assignee: { name: row.assignee?.name ?? null } },
    };
  }
  // A deleted task still has its last state in the event: a task.deleted run reads that.
  if (event.type === "task.deleted" && event.after !== undefined) {
    return { missing: false, roots: { task: { ...event.after } } };
  }
  return MISSING;
}

async function loadBaseRecord(
  prisma: PrismaClient,
  workspaceId: string,
  id: string | null,
  root: "entry" | "record",
): Promise<Loaded> {
  if (id === null) return MISSING;
  const row = await prisma.baseRecord.findFirst({
    where: { id, deletedAt: null, table: { workspaceId } },
    select: { id: true, tableId: true, values: true },
  });
  if (row === null) return MISSING;
  return {
    missing: false,
    roots: { [root]: { id: row.id, tableId: row.tableId, values: isRecord(row.values) ? row.values : {} } },
  };
}

async function loadSubmission(prisma: PrismaClient, workspaceId: string, id: string | null): Promise<Loaded> {
  if (id === null) return MISSING;
  const row = await prisma.formSubmission.findFirst({
    where: { id, OR: [{ form: { workspaceId } }, { page: { workspaceId } }] },
    select: { id: true, formId: true, status: true, values: true },
  });
  if (row === null) return MISSING;
  return {
    missing: false,
    roots: {
      form: {
        id: row.id,
        formId: row.formId,
        status: row.status,
        values: isRecord(row.values) ? row.values : {},
      },
    },
  };
}

async function loadProcess(prisma: PrismaClient, workspaceId: string, event: WorkflowEvent): Promise<Loaded> {
  const id = event.item.id;
  if (id === null) return MISSING;
  const row = await prisma.formProcessInstance.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      templateId: true,
      templateVersion: true,
      status: true,
      triggeredById: true,
      masterRecordId: true,
      triggeredAt: true,
    },
  });
  if (row === null) return MISSING;
  // A step event carries the step's own values in data.node.
  const node = event.data["node"];
  return { missing: false, roots: { process: row, node: isRecord(node) ? node : {} } };
}

async function loadCalendarEvent(prisma: PrismaClient, workspaceId: string, id: string | null): Promise<Loaded> {
  if (id === null) return MISSING;
  const row = await prisma.calendarEvent.findFirst({
    where: { id, deletedAt: null, subCalendar: { workspaceId } },
    select: {
      id: true,
      subCalendarId: true,
      title: true,
      description: true,
      allDay: true,
      startDate: true,
      endDate: true,
      startTime: true,
      endTime: true,
      createdById: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return row === null ? MISSING : { missing: false, roots: { event: row } };
}

async function loadPage(prisma: PrismaClient, workspaceId: string, id: string | null): Promise<Loaded> {
  if (id === null) return MISSING;
  const row = await prisma.page.findFirst({
    where: { id, workspaceId, deletedAt: null },
    select: {
      id: true,
      title: true,
      status: true,
      icon: true,
      projectId: true,
      spaceId: true,
      parentPageId: true,
      ownerId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return row === null ? MISSING : { missing: false, roots: { page: row } };
}

async function loadProject(prisma: PrismaClient, workspaceId: string, id: string | null): Promise<Loaded> {
  if (id === null) return MISSING;
  const row = await prisma.project.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      name: true,
      status: true,
      description: true,
      color: true,
      icon: true,
      defaultView: true,
      spaceId: true,
      templateId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return row === null ? MISSING : { missing: false, roots: { project: row } };
}

async function loadMember(prisma: PrismaClient, workspaceId: string, id: string | null): Promise<Loaded> {
  if (id === null) return MISSING;
  // The item id of a member event is the WorkspaceMember row's id (see the publisher's contract).
  const row = await prisma.workspaceMember.findFirst({
    where: { id, workspaceId },
    select: { id: true, userId: true, role: true, isActive: true, joinedAt: true },
  });
  if (row === null) return MISSING;
  const name = await userName(prisma, workspaceId, row.userId);
  return { missing: false, roots: { member: { ...row, name } } };
}

function webhookRoot(data: Record<string, unknown>): Record<string, unknown> {
  return {
    body: data["body"] ?? {},
    headers: isRecord(data["headers"]) ? data["headers"] : {},
  };
}

/**
 * A webhook event's body and headers. A trimmed event had its body dropped to fit the
 * queue, so it is reloaded from the delivery the event names (`data.deliveryId`, the
 * WebhookDelivery id the publisher sends; `item.id` is the endpoint, which the trigger
 * filter matches) when that row exists. Headers are not stored with a delivery, so they
 * come from the event only. When the delivery is gone, the event's own data is kept.
 */
async function loadWebhook(prisma: PrismaClient, workspaceId: string, event: ContextEvent): Promise<Loaded> {
  const deliveryId = workflowV2.textAt(event.data, "deliveryId");
  if (event.trimmed === true && deliveryId !== null) {
    const delivery = await prisma.webhookDelivery.findFirst({
      where: { id: deliveryId, endpoint: { workspaceId } },
      select: { payload: true },
    });
    if (delivery !== null) {
      return {
        missing: false,
        roots: {
          webhook: {
            body: delivery.payload,
            headers: isRecord(event.data["headers"]) ? event.data["headers"] : {},
          },
        },
      };
    }
  }
  return { missing: false, roots: { webhook: webhookRoot(event.data) } };
}

/** The occurrence a schedule event names: data.time, else the time in "sched:<ruleId>:<iso>". */
function scheduledTime(event: WorkflowEvent): string | null {
  const fromData = workflowV2.textAt(event.data, "time");
  if (fromData !== null) return fromData;
  const parts = event.eventId.split(":");
  if (parts[0] !== SCHEDULE_PREFIX || parts.length < 3) return null;
  const iso = parts.slice(2).join(":");
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/**
 * A trimmed event whose row has been deleted since the event was queued keeps the
 * values its `data` still carries; an untrimmed event with a missing row stays missing.
 */
function keptValues(root: "entry" | "record" | "form", event: ContextEvent, loaded: Loaded): Loaded {
  if (!loaded.missing || event.trimmed !== true || event.item.id === null) return loaded;
  const values = isRecord(event.data["values"]) ? event.data["values"] : {};
  return { missing: false, roots: { [root]: { id: event.item.id, values } } };
}

async function loadItem(prisma: PrismaClient, event: ContextEvent, workspaceId: string): Promise<Loaded> {
  const id = event.item.id;
  switch (event.item.kind) {
    case "task":
      return loadTask(prisma, event, workspaceId);
    case "entry":
      return keptValues(
        "entry",
        event,
        await loadBaseRecord(prisma, workspaceId, id, "entry"),
      );
    case "record":
      return keptValues(
        "record",
        event,
        await loadBaseRecord(prisma, workspaceId, id, "record"),
      );
    case "submission":
      return keptValues("form", event, await loadSubmission(prisma, workspaceId, id));
    case "process":
      return loadProcess(prisma, workspaceId, event);
    case "event":
      return loadCalendarEvent(prisma, workspaceId, id);
    case "page":
      return loadPage(prisma, workspaceId, id);
    case "project":
      return loadProject(prisma, workspaceId, id);
    case "member":
      return loadMember(prisma, workspaceId, id);
    case "webhook":
      return loadWebhook(prisma, workspaceId, event);
    case "none":
      return { missing: false, roots: {} };
  }
}

/** Adds one field's values: a flat entry for a path, or one per existing key for a wildcard. */
function addFieldValues(
  values: Record<string, unknown>,
  roots: Record<string, unknown>,
  field: ConditionFieldDescriptor,
): void {
  if (field.path.endsWith(".*")) {
    const prefix = field.path.slice(0, -2);
    const container = valueAtPath(roots, prefix);
    if (!isRecord(container)) return;
    for (const key of Object.keys(container)) {
      values[`${prefix}.${key}`] = container[key];
    }
    return;
  }
  const value = valueAtPath(roots, field.path);
  values[field.path] = value === undefined ? null : value;
}

/**
 * Builds the values a run evaluates against. Reads the item the event names, so
 * it does one lookup per item kind (plus the actor's and the assignee's names).
 * A missing item does not throw: the context says so with `itemMissing`.
 */
export async function buildRunContext(prisma: PrismaClient, input: BuildContextInput): Promise<RunContext> {
  const { rule, workflow, event } = input;
  const definition = workflowV2.TRIGGERS[rule.trigger.type];
  const fields = definition.conditionFields(rule.trigger.config);
  const timeZone = await workspaceTimeZone(prisma, workflow.workspaceId);
  const loaded = await loadItem(prisma, event, workflow.workspaceId);
  const actorName = await userName(prisma, workflow.workspaceId, event.actorId);

  const roots: Record<string, unknown> = {
    actor: { id: event.actorId, name: actorName },
    workflow: { name: workflow.name },
    item: { url: null },
    assignee: { name: null },
    changed: event.changed ?? [],
    before: stateWithDates(event.before, "before", fields),
    after: stateWithDates(event.after, "after", fields),
    schedule: { time: scheduledTime(event) },
    ...loaded.roots,
  };

  const values: Record<string, unknown> = { ...roots };
  for (const field of fields) {
    addFieldValues(values, roots, field);
  }
  // Placeholders the publisher's common set offers on every trigger.
  values["workflow.name"] = workflow.name;
  values["actor.name"] = actorName;
  values["assignee.name"] = valueAtPath(roots, "assignee.name") ?? null;
  values["item.url"] = null;

  return {
    values,
    fields,
    timeZone,
    actorId: event.actorId,
    item: { kind: event.item.kind, id: event.item.id },
    itemMissing: loaded.missing,
    ...(loaded.task === undefined ? {} : { task: loaded.task }),
  };
}

/**
 * The resolver `evaluateGroup` needs. A path takes its kind from the trigger's field
 * list (an exact entry, or the wildcard that covers it, the longest prefix first). A
 * path the trigger does not offer reads as text, and a missing value as null.
 */
export function resolverFor(context: RunContext): workflowV2.ValueResolver {
  const exact = new Map<string, ConditionFieldKind>();
  const wildcards: { prefix: string; kind: ConditionFieldKind }[] = [];
  for (const field of context.fields) {
    if (field.path.endsWith(".*")) {
      wildcards.push({ prefix: field.path.slice(0, -2), kind: field.kind });
    } else {
      exact.set(field.path, field.kind);
    }
  }
  wildcards.sort((left, right) => right.prefix.length - left.prefix.length);

  return (path) => {
    const kind =
      exact.get(path) ?? wildcards.find((entry) => path.startsWith(`${entry.prefix}.`))?.kind ?? "text";
    const raw = Object.hasOwn(context.values, path) ? context.values[path] : null;
    return { kind, value: raw === undefined ? null : raw };
  };
}
