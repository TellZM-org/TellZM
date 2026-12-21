import type { PrismaClient, Prisma } from "@prisma/client";
import type { CreateTaskInput, UpdateTaskInput, MoveTaskInput } from "@axon/shared-types";
import { verifyTaskAccess, verifyProjectMembership } from "./task-access.js";
import { getAccessibleProjectIds } from "./permission-check.js";
import { computeAppendSortOrder, computeInsertSortOrder, needsRebalance, rebalanceSortOrders, SORT_ORDER_GAP } from "../lib/sort-order.js";
import type { ServiceResult } from "../lib/service-result.js";
import { reportError } from "../lib/instrument.js";
import type { ActionSource } from "../lib/workflow/actions/registry.js";
import {
  publishTaskChange,
  publishTaskChanges,
  type PublishTaskChangeOptions,
  type TaskChange,
  type TaskSnapshot,
} from "./task-events.js";
import { notifyTaskAssigned, notifyTaskWatchers, watchedChangesOf } from "./task-watcher.service.js";

const TASK_INCLUDE = {
  // Both filter deletedAt: deleting a subtask or a checklist item soft-deletes
  // it while the parent task stays live, so without this the deleted row keeps
  // rendering on the task — the delete looks like it did nothing.
  subtasks: {
    where: { deletedAt: null },
    include: { assignee: { select: { id: true, name: true, email: true, avatarUrl: true } } },
  },
  checklistItems: { where: { deletedAt: null }, orderBy: { sortOrder: "asc" as const } },
  assignee: { select: { id: true, name: true, email: true, avatarUrl: true } },
  creator: { select: { id: true, name: true, email: true, avatarUrl: true } },
  tags: { include: { tag: true } },
  links: { include: { target: { select: { id: true, title: true } } } },
  linkedFrom: { include: { source: { select: { id: true, title: true } } } },
  activityLog: { orderBy: { createdAt: "desc" as const }, take: 20 },
  // Process Management (feature 031): expose the parent project's process-template link
  // so the UI can decide whether reopen-reason is required.
  project: { select: { id: true, processTemplateId: true } },
  customValues: { select: { customFieldId: true, value: true } },
} satisfies Prisma.TaskInclude;

const TASK_LIST_INCLUDE = {
  assignee: { select: { id: true, name: true, email: true, avatarUrl: true } },
  customValues: { select: { customFieldId: true, value: true } },
  tags: { select: { tag: { select: { id: true, name: true, color: true } } } },
  // Filtered counts, for the same reason: an unfiltered _count inflates the
  // checklist progress badge on task cards with items the user already deleted.
  _count: {
    select: {
      subtasks: { where: { deletedAt: null } },
      checklistItems: { where: { deletedAt: null } },
    },
  },
} satisfies Prisma.TaskInclude;

/**
 * Who made a change, and where it came from (spec 080, R5, R6). Every field is optional:
 * a REST request passes its sender socket, a workflow action passes its source, and an
 * assistant tool passes neither.
 */
export type TaskWriteOptions = {
  /** The request's socket, excluded from the live event. */
  senderSocketId?: string;
  /** Set when a workflow run made the change: the activity log names the workflow, and the events can chain. */
  source?: ActionSource;
  /** Accepted for R6. Nothing reads it yet; approvals come later. */
  authority?: unknown;
};

/**
 * The arguments of the publisher, built from the write options. A person's change (no workflow
 * source) publishes its outbound and workflow sinks in the background; a workflow's change awaits
 * them, because the run needs `chainStopped`.
 */
function publishOpts(opts: TaskWriteOptions): PublishTaskChangeOptions {
  const origin = opts.source?.origin ?? undefined;
  return {
    ...(opts.senderSocketId ? { senderSocketId: opts.senderSocketId } : {}),
    ...(origin ? { origin } : {}),
    deferSinks: opts.source === undefined,
  };
}

/** The workflow id an ActivityLog row carries when a workflow made the change (R6). */
function activitySource(opts: TaskWriteOptions): { workflowId?: string } {
  return opts.source ? { workflowId: opts.source.workflowId } : {};
}

/**
 * What a write reads back for the publisher: the snapshot fields, and no include. Bulk writes
 * and reorder use it; the single-task functions keep the full include their routes return.
 */
const LIGHT_TASK_SELECT = {
  id: true,
  workspaceId: true,
  projectId: true,
  sectionId: true,
  subSectionId: true,
  parentTaskId: true,
  title: true,
  status: true,
  priority: true,
  assigneeId: true,
  creatorId: true,
  dueDate: true,
  sortOrder: true,
} satisfies Prisma.TaskSelect;

/**
 * A bulk request's shared state (spec 080, T034). Each task is written light, and the project
 * completion check runs once per project at the end of the request, not once per task.
 */
type BulkScope = { projects: Set<string> };

export async function createTask(
  prisma: PrismaClient,
  userId: string,
  data: CreateTaskInput,
  opts: TaskWriteOptions = {},
) {
  const access = await verifyProjectMembership(prisma, data.projectId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  let sortOrder = data.sortOrder;
  if (sortOrder === undefined) {
    const maxTask = await prisma.task.aggregate({
      where: { projectId: data.projectId, sectionId: data.sectionId ?? null },
      _max: { sortOrder: true },
    });
    sortOrder = computeAppendSortOrder(maxTask._max.sortOrder);
  }

  const task = await prisma.task.create({
    data: {
      projectId: data.projectId,
      workspaceId: access.project.workspaceId,
      sectionId: data.sectionId,
      parentTaskId: data.parentTaskId,
      title: data.title,
      description: data.description as Prisma.InputJsonValue | undefined,
      status: data.status,
      priority: data.priority ?? "MEDIUM",
      assigneeId: data.assigneeId,
      creatorId: userId,
      dueDate: data.dueDate ? new Date(data.dueDate) : undefined,
      startDate: data.startDate ? new Date(data.startDate) : undefined,
      sortOrder,
      estimateMinutes: data.estimateMinutes,
      ...(TERMINAL_TASK_STATUSES.has((data.status ?? "todo").toLowerCase())
        ? { completedAt: new Date() }
        : {}),
    },
    include: TASK_INCLUDE,
  });

  await prisma.activityLog.create({
    data: {
      taskId: task.id,
      actorId: userId,
      type: "created",
      after: { title: task.title, status: task.status, priority: task.priority },
      ...activitySource(opts),
    },
  }).catch(() => {});

  const createdChange = { kind: "created" as const, task, actorId: userId };
  await publishTaskChange(prisma, createdChange, publishOpts(opts));
  await notifyTaskAssigned(prisma, createdChange, userId);

  return { data: task };
}

/** The workflow an activity row names, for the activity panel: its id, and its name when it still exists. */
export type ActivityWorkflow = { id: string; name: string | null } | null;

/**
 * Adds `workflow` to each activity row (spec 080, T082): the workflow that made the change, named in
 * one query. A workflow that was deleted keeps its id and gets a null name, which the web shows as
 * "by a deleted workflow".
 */
async function withActivityWorkflow<T extends { workflowId: string | null }>(
  prisma: PrismaClient,
  rows: T[],
): Promise<Array<T & { workflow: ActivityWorkflow }>> {
  const ids = Array.from(new Set(rows.map((r) => r.workflowId).filter((v): v is string => v !== null)));
  const workflows = ids.length > 0
    ? await prisma.workflow.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
    : [];
  const nameById = new Map(workflows.map((w) => [w.id, w.name]));

  return rows.map((r) => ({
    ...r,
    workflow: r.workflowId === null ? null : { id: r.workflowId, name: nameById.get(r.workflowId) ?? null },
  }));
}

export async function getTask(prisma: PrismaClient, taskId: string, userId: string) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return null;

  const task = await prisma.task.findFirst({
    where: { id: taskId, deletedAt: null },
    include: TASK_INCLUDE,
  });
  if (task === null) return null;

  // The activity the detail embeds names its workflow the same way the activity endpoint does.
  return { ...task, activityLog: await withActivityWorkflow(prisma, task.activityLog) };
}

export async function getTaskActivity(prisma: PrismaClient, taskId: string, userId: string) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return null;

  const rows = await prisma.activityLog.findMany({
    where: { taskId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  // Hydrate actor profiles in one round-trip. ActivityLog has no FK to User
  // (actorId is a free string), so we fetch separately.
  const actorIds = Array.from(new Set(rows.map((r) => r.actorId).filter((v): v is string => v !== null)));
  const actors = actorIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, name: true, email: true, avatarUrl: true },
      })
    : [];
  const actorMap = new Map(actors.map((u) => [u.id, u]));
  const withWorkflow = await withActivityWorkflow(prisma, rows);

  return withWorkflow.map((r) => ({
    ...r,
    actor: r.actorId ? actorMap.get(r.actorId) ?? null : null,
  }));
}

const ACTIVITY_FIELD_MAP: Record<string, string> = {
  status: "status_changed",
  assigneeId: "assigned",
  priority: "priority_changed",
  dueDate: "due_date_changed",
  startDate: "start_date_changed",
  title: "title_changed",
  description: "description_changed",
  sectionId: "moved",
};

/** The fields an update can change. Each is compared with the stored value. */
const UPDATE_FIELDS = [
  "title",
  "description",
  "status",
  "priority",
  "assigneeId",
  "dueDate",
  "startDate",
  "sortOrder",
  "estimateMinutes",
  "sectionId",
  "subSectionId",
] as const;

/** The fields a move can change, as the publisher reads them. */
const MOVE_FIELDS = ["projectId", "sectionId", "subSectionId", "parentTaskId", "sortOrder"] as const;

const DATE_FIELDS = new Set<string>(["dueDate", "startDate"]);

/** The instant a date-like value names, or null. A stored Date and an incoming ISO string can name one moment. */
function toTime(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Whether two field values are the same. Dates compare by instant: before this fix a
 * string from the request never matched the Date from the database, so an unchanged
 * due date counted as a change.
 */
function sameValue(field: string, next: unknown, prev: unknown): boolean {
  if (DATE_FIELDS.has(field)) return toTime(next) === toTime(prev);
  return JSON.stringify(sortKeysDeep(next ?? null)) === JSON.stringify(sortKeysDeep(prev ?? null));
}

/**
 * Whether a task field's new value is the value already stored, by the same rules the update
 * path uses: dates by instant, other values as canonical JSON. System paths (integration sync)
 * use it to decide whether a change is real before they publish it.
 */
export function sameTaskValue(field: string, next: unknown, prev: unknown): boolean {
  return sameValue(field, next, prev);
}

/**
 * A JSON value with its object keys sorted at every depth. JSONB does not keep key order, so
 * two equal documents can serialise differently; comparing the sorted form ignores that.
 */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, sortKeysDeep(record[key])]));
  }
  return value;
}

/** The update's fields whose value differs from the stored task. Only these are logged or published as changed. */
function changedFields(current: Record<string, unknown>, data: UpdateTaskInput): string[] {
  const changed: string[] = [];
  for (const field of UPDATE_FIELDS) {
    const next = data[field];
    if (next === undefined) continue;
    if (!sameValue(field, next, current[field])) changed.push(field);
  }
  return changed;
}

// Status values that count as "completed/terminal" for the mandatory-checklist guard.
// Tellzm uses lowercase string statuses ("todo", "in_progress", "in_review", "done").
const TERMINAL_TASK_STATUSES = new Set(["done", "completed"]);

/** Set completedAt when entering a terminal status; clear when reopening. */
function completedAtForStatusChange(
  beforeStatus: string,
  nextStatus: string | undefined,
): Date | null | undefined {
  if (nextStatus === undefined) return undefined;
  const was = TERMINAL_TASK_STATUSES.has(beforeStatus.toLowerCase());
  const now = TERMINAL_TASK_STATUSES.has(nextStatus.toLowerCase());
  if (!was && now) return new Date();
  if (was && !now) return null;
  return undefined;
}

function isTransitionToTerminal(currentStatus: string | undefined, nextStatus: string | undefined): boolean {
  if (!nextStatus) return false;
  if (!TERMINAL_TASK_STATUSES.has(nextStatus.toLowerCase())) return false;
  if (currentStatus && TERMINAL_TASK_STATUSES.has(currentStatus.toLowerCase())) return false;
  return true;
}

/**
 * Whether a task could be completed now: the mandatory checklist items still unchecked.
 * Writes nothing. A workflow's dry run uses it (spec 080, T039), so the run and the dry run
 * give the same answer for the checklist guard.
 */
export async function canCompleteTask(
  prisma: PrismaClient,
  taskId: string,
): Promise<{ ok: true } | { ok: false; blockingItems: { id: string; title: string }[] }> {
  const blocking = await prisma.checklistItem.findMany({
    where: { taskId, mandatory: true, isCompleted: false },
    select: { id: true, title: true },
    orderBy: { sortOrder: "asc" },
  });
  return blocking.length === 0 ? { ok: true } : { ok: false, blockingItems: blocking };
}

/**
 * Writes one task update and returns the change for the publisher. Nothing is published
 * here: `updateTask` publishes it, and `bulkAction` collects the changes and publishes once.
 */
async function applyTaskUpdate(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: UpdateTaskInput,
  opts: TaskWriteOptions,
  scope?: BulkScope,
) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Task not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  // A task in the trash is not there to change: a stale tab must not change it or fire workflows on it.
  const current = await prisma.task.findUnique({ where: { id: taskId } });
  if (!current || current.deletedAt) return { error: "NOT_FOUND" as const, message: "Task not found" };

  // Mandatory-checklist enforcement (feature 031, FR-003): if this update transitions
  // the task into a terminal status, every mandatory checklist item MUST be checked.
  if (isTransitionToTerminal(current.status, data.status)) {
    const mandatoryItems = await prisma.checklistItem.findMany({
      where: { taskId, mandatory: true },
      select: { id: true, title: true, isCompleted: true, sortOrder: true },
      orderBy: { sortOrder: "asc" },
    });
    const blockingItems = mandatoryItems.filter((i) => !i.isCompleted);
    if (blockingItems.length > 0) {
      return {
        error: "CHECKLIST_BLOCKED" as const,
        message: "Cannot complete task: mandatory checklist items are unchecked",
        details: {
          blockingItems: blockingItems.map((i) => ({
            id: i.id,
            title: i.title,
            sortOrder: i.sortOrder,
          })),
        },
      };
    }
  }

  // The fields that really change. An unchanged due date is neither logged nor published.
  const changed = changedFields(current as Record<string, unknown>, data);

  // Build activity log entries for changed fields
  const activityOps: Prisma.ActivityLogCreateManyInput[] = [];
  for (const [field, logType] of Object.entries(ACTIVITY_FIELD_MAP)) {
    if (!changed.includes(field)) continue;
    const key = field as keyof UpdateTaskInput;
    activityOps.push({
      taskId,
      actorId: userId,
      type: logType,
      before: JSON.parse(JSON.stringify((current as Record<string, unknown>)[field] ?? null)),
      after: JSON.parse(JSON.stringify(data[key] ?? null)),
      ...activitySource(opts),
    });
  }

  const updateData: Prisma.TaskUpdateInput = {};
  if (data.title !== undefined) updateData.title = data.title;
  if (data.description !== undefined) updateData.description = data.description as Prisma.InputJsonValue;
  if (data.status !== undefined) {
    updateData.status = data.status;
    const completedAt = completedAtForStatusChange(current.status, data.status);
    if (completedAt !== undefined) updateData.completedAt = completedAt;
  }
  if (data.priority !== undefined) updateData.priority = data.priority;
  if (data.assigneeId !== undefined) updateData.assignee = data.assigneeId ? { connect: { id: data.assigneeId } } : { disconnect: true };
  if (data.dueDate !== undefined) updateData.dueDate = data.dueDate ? new Date(data.dueDate) : null;
  if (data.startDate !== undefined) updateData.startDate = data.startDate ? new Date(data.startDate) : null;
  if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
  if (data.estimateMinutes !== undefined) updateData.estimateMinutes = data.estimateMinutes;
  if (data.sectionId !== undefined) updateData.section = data.sectionId ? { connect: { id: data.sectionId } } : { disconnect: true };
  if (data.subSectionId !== undefined) updateData.subSection = data.subSectionId ? { connect: { id: data.subSectionId } } : { disconnect: true };

  // A bulk write reads back the light snapshot; a single write keeps the full include its route returns.
  const update = scope
    ? prisma.task.update({ where: { id: taskId }, data: updateData, select: LIGHT_TASK_SELECT })
    : prisma.task.update({ where: { id: taskId }, data: updateData, include: TASK_INCLUDE });
  const [task] = await prisma.$transaction([
    update,
    ...(activityOps.length > 0 ? [prisma.activityLog.createMany({ data: activityOps })] : []),
  ]);

  // Process Management (feature 031): refresh the parent project's
  // processCompletedAt whenever a task transitions in/out of a terminal status.
  // The project is "complete" when all of its tasks are in a terminal status.
  if (data.status !== undefined && data.status !== current.status) {
    const wasTerminal = TERMINAL_TASK_STATUSES.has((current.status ?? "").toLowerCase());
    const isTerminal = TERMINAL_TASK_STATUSES.has(data.status.toLowerCase());
    if (wasTerminal !== isTerminal) {
      // A bulk request runs this once per project, at its end (bulkAction).
      if (scope) scope.projects.add(current.projectId);
      else await refreshProjectCompletion(prisma, current.projectId);
    }
  }

  const change: TaskChange = {
    kind: "updated",
    task,
    before: current,
    changed,
    changes: data,
    actorId: userId,
  };
  return { data: task, change };
}

export async function updateTask(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: UpdateTaskInput,
  opts: TaskWriteOptions = {},
) {
  const applied = await applyTaskUpdate(prisma, taskId, userId, data, opts);
  if ("error" in applied && applied.error !== undefined) return applied;
  // The publish result goes back so a workflow step can record the rules its change could not start (T087).
  const publish = await publishTaskChange(prisma, applied.change, publishOpts(opts));
  // The watchers hear of a status or assignee change once it is committed (T120). Never fails the write.
  await notifyTaskAssigned(prisma, applied.change, userId);
  await notifyTaskWatchers(prisma, { taskId, actorId: userId, changes: watchedChangesOf(applied.change) });
  return { data: applied.data, publish };
}

async function refreshProjectCompletion(prisma: PrismaClient, projectId: string) {
  const counts = await prisma.task.groupBy({
    by: ["status"],
    where: { projectId, deletedAt: null },
    _count: { id: true },
  });
  if (counts.length === 0) {
    // No tasks — nothing to flip on
    await prisma.project.update({ where: { id: projectId }, data: { processCompletedAt: null } });
    return;
  }
  const allTerminal = counts.every((c) => TERMINAL_TASK_STATUSES.has(c.status.toLowerCase()));

  // Detect transition null → set so the project-step hook only fires once.
  const before = await prisma.project.findUnique({
    where: { id: projectId },
    select: { processCompletedAt: true, sourceFormProcessInstanceId: true },
  });
  const wasIncomplete = !before?.processCompletedAt;

  await prisma.project.update({
    where: { id: projectId },
    data: { processCompletedAt: allTerminal ? new Date() : null },
  });

  // Project-step engine hook: when a project that was spawned by a
  // FormProcess project_step node completes (transitions null → set), tell
  // the engine to mark the owning node done and walk forward.
  if (allTerminal && wasIncomplete && before?.sourceFormProcessInstanceId) {
    try {
      const { onProjectStepCompleted } = await import("./form-process/engine.service.js");
      await onProjectStepCompleted(prisma, projectId, before.sourceFormProcessInstanceId);
    } catch (err) {
      // Hook failure must not block task mutation. Log and move on.
      console.error("[project-step hook] failed:", err);
    }
  }
}

/**
 * Soft-deletes one task with its subtasks, and returns the change. The cascade is one
 * transaction (soft-delete.service); the caller publishes and writes the activity row.
 */
async function applyDelete(prisma: PrismaClient, taskId: string, userId: string) {
  const { cascadeSoftDelete, canDelete } = await import("./soft-delete.service.js");
  // Read before the cascade, so the event describes the task as it was.
  const before = await prisma.task.findUnique({ where: { id: taskId } });
  if (before?.deletedAt) {
    // Already in the trash (a repeat delete, or a subtask the parent's cascade took earlier in the
    // same request): the answer is the same, and nothing is written or published. Permission still applies.
    const check = await canDelete(prisma, "Task", taskId, userId);
    if (!check.allowed) return { error: "FORBIDDEN" as const, message: check.reason ?? "Not authorized" };
    return { data: { deleted: true as const }, change: null };
  }
  const result = await cascadeSoftDelete(prisma, "Task", taskId, userId);
  if ("error" in result) return { error: result.error, message: result.message };
  if (!before) return { error: "NOT_FOUND" as const, message: "Task not found" };
  const change: TaskChange = { kind: "deleted", task: before, actorId: userId };
  return { data: result.data, change };
}

export async function deleteTask(prisma: PrismaClient, taskId: string, userId: string, opts: TaskWriteOptions = {}) {
  const applied = await applyDelete(prisma, taskId, userId);
  if ("error" in applied) return applied;
  if (!applied.change) return { data: applied.data };
  await prisma.activityLog.create({
    data: { taskId, actorId: userId, type: "deleted", ...activitySource(opts) },
  }).catch(() => {});
  await publishTaskChange(prisma, applied.change, publishOpts(opts));
  return { data: applied.data };
}

async function findAllSubtaskIds(prisma: PrismaClient, parentId: string): Promise<string[]> {
  const children = await prisma.task.findMany({
    where: { parentTaskId: parentId },
    select: { id: true },
  });
  const ids = children.map((c) => c.id);
  for (const child of children) {
    const grandchildren = await findAllSubtaskIds(prisma, child.id);
    ids.push(...grandchildren);
  }
  return ids;
}

type TaskFilter = {
  status?: string;
  assigneeId?: string;
  priority?: string;
  sectionId?: string;
  search?: string;
  tagIds?: string[];
  includeSubtasks?: boolean;
  includeChecklists?: boolean;
};

export async function listTasks(prisma: PrismaClient, projectId: string, userId: string, filters: TaskFilter) {
  const access = await verifyProjectMembership(prisma, projectId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };

  // Permission-based filtering: verify user can VIEW this project
  const accessibleIds = await getAccessibleProjectIds(prisma, userId, access.project.workspaceId);
  if (!accessibleIds.includes(projectId)) {
    return { error: "FORBIDDEN" as const, message: "Not authorized to view this project" };
  }

  const where: Prisma.TaskWhereInput = { projectId, deletedAt: null };
  if (!filters.includeSubtasks) where.parentTaskId = null;

  if (filters.status) where.status = filters.status;
  if (filters.assigneeId) where.assigneeId = filters.assigneeId;
  if (filters.priority) where.priority = filters.priority as Prisma.EnumPriorityFilter;
  if (filters.sectionId) where.sectionId = filters.sectionId;
  if (filters.search) where.title = { contains: filters.search, mode: "insensitive" };
  if (filters.tagIds && filters.tagIds.length > 0) {
    where.tags = { some: { tagId: { in: filters.tagIds } } };
  }

  const include: Prisma.TaskInclude = filters.includeChecklists
    ? {
        ...TASK_LIST_INCLUDE,
        checklistItems: { where: { deletedAt: null }, orderBy: { sortOrder: "asc" as const } },
      }
    : TASK_LIST_INCLUDE;

  const tasks = await prisma.task.findMany({ where, orderBy: TASK_ORDER, include });

  const taskIds = tasks.map((t) => t.id);
  const completedRows =
    taskIds.length > 0
      ? await prisma.checklistItem.groupBy({
          by: ["taskId"],
          where: { taskId: { in: taskIds }, deletedAt: null, isCompleted: true },
          _count: { _all: true },
        })
      : [];
  const completedByTask = new Map(completedRows.map((r) => [r.taskId, r._count._all]));

  return {
    data: tasks.map((t) => ({
      ...t,
      checklistProgress: {
        completed: completedByTask.get(t.id) ?? 0,
        total: t._count.checklistItems,
      },
    })),
  };
}

type WorkspaceTaskFilter = {
  status?: string;
  assigneeId?: string;
  priority?: string;
  projectId?: string;
  search?: string;
  tagIds?: string[];
  limit?: number;
};

export async function listWorkspaceTasks(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  filters: WorkspaceTaskFilter,
) {
  // Reuse the permission helper — returns only projects the user can VIEW.
  const accessibleIds = await getAccessibleProjectIds(prisma, userId, workspaceId);
  if (accessibleIds.length === 0) return { data: [] };

  const where: Prisma.TaskWhereInput = {
    workspaceId,
    projectId: { in: accessibleIds },
    parentTaskId: null,
    deletedAt: null,
  };

  if (filters.projectId) where.projectId = filters.projectId;
  if (filters.status) where.status = filters.status;
  if (filters.assigneeId) where.assigneeId = filters.assigneeId;
  if (filters.priority) where.priority = filters.priority as Prisma.EnumPriorityFilter;
  if (filters.search) where.title = { contains: filters.search, mode: "insensitive" };
  if (filters.tagIds && filters.tagIds.length > 0) {
    where.tags = { some: { tagId: { in: filters.tagIds } } };
  }

  const tasks = await prisma.task.findMany({
    where,
    orderBy: [{ dueDate: "asc" }, { sortOrder: "asc" }],
    take: Math.min(filters.limit ?? 200, 500),
    include: {
      ...TASK_LIST_INCLUDE,
      project: { select: { id: true, name: true, color: true } },
    },
  });

  return { data: tasks };
}

/** Older tasks often share one `sortOrder`; their order is then that of their making. */
const TASK_ORDER = [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] satisfies Prisma.TaskOrderByWithRelationInput[];

/**
 * The place directly beside another task in the order of the WHOLE project. So it is
 * right in every column, also of a board grouped by something else than the section.
 * Null when that task is not in the project (any more). `pushed`: the tasks below that
 * have to give way, because nothing fits between two equal numbers.
 */
async function placeBeside(prisma: PrismaClient, projectId: string, movedId: string, nextTo: NonNullable<MoveTaskInput["nextTo"]>) {
  const others = await prisma.task.findMany({
    where: { projectId, deletedAt: null, id: { not: movedId } },
    select: { id: true, sortOrder: true },
    orderBy: TASK_ORDER,
  });
  const at = others.findIndex((task) => task.id === nextTo.taskId);
  if (at < 0) return null;
  const first = nextTo.side === "after" ? at : at - 1;
  const above = others[first]?.sortOrder;
  const below = others[first + 1]?.sortOrder;
  if (below === undefined) return { sortOrder: computeAppendSortOrder(above ?? null), pushed: [] };
  if (above === undefined) return { sortOrder: below - SORT_ORDER_GAP, pushed: [] as typeof others };
  if (!needsRebalance(above, below)) return { sortOrder: computeInsertSortOrder(above, below), pushed: [] };
  const sortOrder = above + 1;
  const pushed: typeof others = [];
  let last = sortOrder;
  for (const task of others.slice(first + 1)) {
    if (task.sortOrder > last && !needsRebalance(last, task.sortOrder)) break;
    last += 1;
    pushed.push({ id: task.id, sortOrder: last });
  }
  return { sortOrder, pushed };
}

/** Writes one move and returns its change (null when the task is gone). Nothing is published here. */
async function applyMove(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: MoveTaskInput,
  opts: TaskWriteOptions,
  scope?: BulkScope,
) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Task not found" };

  // A task in the trash cannot be moved (the same rule as updateTask).
  const currentTask = await prisma.task.findUnique({ where: { id: taskId } });
  if (!currentTask || currentTask.deletedAt) return { error: "NOT_FOUND" as const, message: "Task not found" };

  let targetProjectId = currentTask.projectId;
  let targetWorkspaceId = currentTask.workspaceId;

  // Cross-project move
  if (data.projectId && data.projectId !== currentTask.projectId) {
    const targetAccess = await verifyProjectMembership(prisma, data.projectId, userId);
    if (!targetAccess) return { error: "FORBIDDEN" as const, message: "No access to target project" };
    targetProjectId = data.projectId;
    targetWorkspaceId = targetAccess.project.workspaceId;
  }

  // Check if rebalancing needed
  const sectionId = data.sectionId !== undefined ? data.sectionId : currentTask.sectionId;
  const sectionTasks = await prisma.task.findMany({
    where: { projectId: targetProjectId, sectionId },
    select: { id: true, sortOrder: true },
    orderBy: { sortOrder: "asc" },
  });

  const ops: Prisma.PrismaPromise<unknown>[] = [];

  // Check if we need rebalancing
  const sorted = sectionTasks.filter((t) => t.id !== taskId);
  const beside = data.nextTo ? await placeBeside(prisma, targetProjectId, taskId, data.nextTo) : null;
  if (beside) {
    for (const { id, sortOrder } of beside.pushed) ops.push(prisma.task.update({ where: { id }, data: { sortOrder } }));
  } else if (sorted.length >= 2) {
    const insertIdx = sorted.findIndex((t) => t.sortOrder > data.sortOrder);
    if (insertIdx > 0 && needsRebalance(sorted[insertIdx - 1]!.sortOrder, sorted[insertIdx]!.sortOrder)) {
      const rebalanced = rebalanceSortOrders(sorted);
      for (const item of rebalanced) {
        ops.push(prisma.task.update({ where: { id: item.id }, data: { sortOrder: item.sortOrder } }));
      }
    }
  }

  // Move the task
  ops.push(prisma.task.update({
    where: { id: taskId },
    data: {
      sectionId: data.sectionId !== undefined ? data.sectionId : undefined,
      subSectionId: data.subSectionId !== undefined ? data.subSectionId : undefined,
      projectId: targetProjectId,
      workspaceId: targetWorkspaceId,
      sortOrder: beside?.sortOrder ?? data.sortOrder,
      parentTaskId: data.parentTaskId !== undefined ? data.parentTaskId : undefined,
    },
  }));

  // If cross-project, move subtasks too
  if (data.projectId && data.projectId !== currentTask.projectId) {
    const subtaskIds = await findAllSubtaskIds(prisma, taskId);
    if (subtaskIds.length > 0) {
      ops.push(prisma.task.updateMany({
        where: { id: { in: subtaskIds } },
        data: { projectId: targetProjectId, workspaceId: targetWorkspaceId, sectionId: null },
      }));
    }

    // Log the move
    ops.push(prisma.activityLog.create({
      data: {
        taskId,
        actorId: userId,
        type: "moved_project",
        before: JSON.parse(JSON.stringify(currentTask.projectId)),
        after: JSON.parse(JSON.stringify(targetProjectId)),
        ...activitySource(opts),
      },
    }));
  } else if (data.sectionId !== undefined && data.sectionId !== currentTask.sectionId) {
    // A section change in the same project (a board drag, a bulk move, a workflow's move step): logged as
    // "moved", which the activity tab shows as "moved to a new section", with the workflow as source (080 walk D1).
    ops.push(prisma.activityLog.create({
      data: {
        taskId,
        actorId: userId,
        type: "moved",
        before: JSON.parse(JSON.stringify(currentTask.sectionId)),
        after: JSON.parse(JSON.stringify(data.sectionId)),
        ...activitySource(opts),
      },
    }));
  }

  await prisma.$transaction(ops);

  // A bulk move reads back the light snapshot; a single move keeps the full include its route returns.
  const task = scope
    ? await prisma.task.findUnique({ where: { id: taskId }, select: LIGHT_TASK_SELECT })
    : await prisma.task.findUnique({ where: { id: taskId }, include: TASK_INCLUDE });
  if (!task) return { data: task, change: null };

  const changed = MOVE_FIELDS.filter((field) => !sameValue(field, task[field], currentTask[field]));
  const change: TaskChange = {
    kind: "moved",
    task,
    before: currentTask,
    changed,
    sortOrder: task.sortOrder,
    actorId: userId,
  };
  return { data: task, change };
}

export async function moveTask(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: MoveTaskInput,
  opts: TaskWriteOptions = {},
) {
  const applied = await applyMove(prisma, taskId, userId, data, opts);
  if ("error" in applied && applied.error !== undefined) return applied;
  // The publish result goes back so a workflow step can record the rules its change could not start (T087).
  const publish = applied.change
    ? await publishTaskChange(prisma, applied.change, publishOpts(opts))
    : { enqueued: 0, chainStopped: [] };
  return { data: applied.data, publish };
}

/** Writes one copy of a task (with its subtasks) and returns a change per new row. Nothing is published here. */
async function applyDuplicate(prisma: PrismaClient, taskId: string, userId: string) {
  // The same access rule as the other single-task writes: a member, and not a guest.
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Task not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  const original = await prisma.task.findUnique({
    where: { id: taskId },
    // Filtered so duplicating a task does not resurrect deleted subtasks or
    // checklist items into the copy.
    include: {
      subtasks: { where: { deletedAt: null } },
      checklistItems: { where: { deletedAt: null }, orderBy: { sortOrder: "asc" } },
    },
  });
  if (!original) return { error: "NOT_FOUND" as const, message: "Task not found" };

  const maxTask = await prisma.task.aggregate({
    where: { projectId: original.projectId, sectionId: original.sectionId },
    _max: { sortOrder: true },
  });
  const sortOrder = computeAppendSortOrder(maxTask._max.sortOrder);

  const newTask = await prisma.task.create({
    data: {
      projectId: original.projectId,
      workspaceId: original.workspaceId,
      sectionId: original.sectionId,
      title: `${original.title} (copy)`,
      description: original.description ?? undefined,
      status: original.status,
      priority: original.priority,
      assigneeId: original.assigneeId,
      creatorId: userId,
      dueDate: original.dueDate,
      startDate: original.startDate,
      sortOrder,
      estimateMinutes: original.estimateMinutes,
      subtasks: {
        create: original.subtasks.map((st) => ({
          projectId: original.projectId,
          workspaceId: original.workspaceId,
          sectionId: original.sectionId,
          title: st.title,
          description: st.description ?? undefined,
          status: st.status,
          priority: st.priority,
          creatorId: userId,
          sortOrder: st.sortOrder,
        })),
      },
      checklistItems: {
        create: original.checklistItems.map((ci) => ({
          title: ci.title,
          sortOrder: ci.sortOrder,
          isRecurring: ci.isRecurring,
          dueDate: ci.dueDate,
          assigneeId: ci.assigneeId,
        })),
      },
    },
    include: TASK_INCLUDE,
  });

  // The copy and each of its new subtasks are created rows: each is a `task.created`.
  const changes: TaskChange[] = [{ kind: "created", task: newTask, actorId: userId }];
  for (const sub of newTask.subtasks) {
    changes.push({ kind: "created", task: sub, actorId: userId });
  }
  return { data: newTask, changes };
}

export async function duplicateTask(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  opts: TaskWriteOptions = {},
) {
  const applied = await applyDuplicate(prisma, taskId, userId);
  if ("error" in applied) return applied;
  await publishTaskChanges(prisma, applied.changes, publishOpts(opts));
  return { data: applied.data };
}

/** Tasks per chunk in a bulk action (spec 080, T034). */
const BULK_CHUNK_SIZE = 50;

/** A refused task write: the code and the sentence the client shows. */
type Failure = { error: string; message: string };

/**
 * Whether a task write was refused. A type guard: a plain `"error" in x` check does not narrow
 * these unions, and the fields came back `string | undefined`.
 */
function isFailure(outcome: unknown): outcome is Failure {
  return typeof outcome === "object" && outcome !== null && "error" in outcome;
}

/** The outcome of one task in a bulk action: an error to report, or the changes it made. */
type BulkStep =
  | Failure
  | { changes: TaskChange[]; activity: Prisma.ActivityLogCreateManyInput[] };

function updateStep(applied: Awaited<ReturnType<typeof applyTaskUpdate>>): BulkStep {
  if (isFailure(applied)) return { error: applied.error, message: applied.message };
  return { changes: [applied.change], activity: [] };
}

/** Runs one task of a bulk action through the same code the single-task functions use. */
async function bulkOne(
  prisma: PrismaClient,
  action: string,
  taskId: string,
  userId: string,
  payload: Record<string, unknown>,
  opts: TaskWriteOptions,
  scope: BulkScope,
): Promise<BulkStep> {
  switch (action) {
    case "set_status":
      return updateStep(await applyTaskUpdate(prisma, taskId, userId, { status: payload["status"] as string }, opts, scope));
    case "set_priority":
      return updateStep(
        await applyTaskUpdate(prisma, taskId, userId, { priority: payload["priority"] as UpdateTaskInput["priority"] }, opts, scope),
      );
    case "assign":
      return updateStep(
        await applyTaskUpdate(prisma, taskId, userId, { assigneeId: (payload["assigneeId"] as string) ?? null }, opts, scope),
      );
    case "move": {
      // A bulk move keeps each task's place in its column: the sort order is the task's own.
      const current = await prisma.task.findUnique({ where: { id: taskId }, select: { sortOrder: true } });
      if (!current) return { error: "NOT_FOUND", message: "Task not found" };
      const sectionId = payload["sectionId"];
      const projectId = payload["projectId"];
      const applied = await applyMove(prisma, taskId, userId, {
        sortOrder: current.sortOrder,
        sectionId: typeof sectionId === "string" ? sectionId : undefined,
        projectId: typeof projectId === "string" ? projectId : undefined,
      }, opts, scope);
      if (isFailure(applied)) return { error: applied.error, message: applied.message };
      return { changes: applied.change ? [applied.change] : [], activity: [] };
    }
    case "delete": {
      const applied = await applyDelete(prisma, taskId, userId);
      if (isFailure(applied)) return { error: applied.error, message: applied.message };
      // Already in the trash (a subtask the parent's cascade took earlier in this request): skipped silently.
      if (!applied.change) return { changes: [], activity: [] };
      return {
        changes: [applied.change],
        activity: [{ taskId, actorId: userId, type: "deleted", ...activitySource(opts) }],
      };
    }
    case "duplicate": {
      const applied = await applyDuplicate(prisma, taskId, userId);
      if (isFailure(applied)) return { error: applied.error, message: applied.message };
      return { changes: applied.changes, activity: [] };
    }
    default:
      return { changes: [], activity: [] };
  }
}

/**
 * A bulk action (spec 080, T034). Each task goes through the single-task code, so the
 * checklist guard, the activity rows and the soft delete all apply. A task that is refused
 * is listed in `failed` and the rest go on. Changes are published once, after every write.
 * The tasks are written one at a time: the single-task functions open their own
 * transactions, so a chunk cannot be one transaction without changing them.
 */
export async function bulkAction(
  prisma: PrismaClient,
  userId: string,
  action: string,
  taskIds: string[],
  payload: Record<string, unknown>,
  opts: TaskWriteOptions = {},
) {
  // Verify access to all tasks
  for (const id of taskIds) {
    const access = await verifyTaskAccess(prisma, id, userId);
    if (!access) return { error: "FORBIDDEN" as const, message: `No access to task ${id}` };
  }

  const changes: TaskChange[] = [];
  const failed: { taskId: string; code: string; message: string }[] = [];
  const scope: BulkScope = { projects: new Set() };
  let processed = 0;

  try {
    for (let start = 0; start < taskIds.length; start += BULK_CHUNK_SIZE) {
      const activity: Prisma.ActivityLogCreateManyInput[] = [];
      try {
        for (const taskId of taskIds.slice(start, start + BULK_CHUNK_SIZE)) {
          let step: BulkStep;
          try {
            step = await bulkOne(prisma, action, taskId, userId, payload, opts, scope);
          } catch (err) {
            // One task's throw is its own entry, with a plain message; the rest of the request goes on.
            reportError(err, { tags: { area: "task-bulk", action, taskId } });
            failed.push({ taskId, code: "ERROR", message: "This task could not be changed." });
            continue;
          }
          if (isFailure(step)) {
            failed.push({ taskId, code: step.error, message: step.message });
            continue;
          }
          processed += 1;
          changes.push(...step.changes);
          activity.push(...step.activity);
        }
      } finally {
        // One createMany per chunk for the rows the bulk path writes itself (deletes).
        if (activity.length > 0) await prisma.activityLog.createMany({ data: activity }).catch(() => {});
      }
    }
    // Project completion, once per project the request changed a status in.
    for (const projectId of scope.projects) {
      try {
        await refreshProjectCompletion(prisma, projectId);
      } catch (err) {
        reportError(err, { tags: { area: "task-bulk", projectId } });
      }
    }
  } finally {
    // Even when a write throws, the changes already committed are published, and their watchers told (T120).
    await publishTaskChanges(prisma, changes, publishOpts(opts));
    for (const change of changes) {
      await notifyTaskAssigned(prisma, change, userId);
      await notifyTaskWatchers(prisma, { taskId: change.task.id, actorId: userId, changes: watchedChangesOf(change) });
    }
  }

  // `requested` is every id the client asked for; `processed` is the ones that were written.
  return { data: { requested: taskIds.length, processed, failed } };
}

export async function reorderProjectTasks(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  items: Array<{
    id: string;
    parentTaskId: string | null;
    sectionId?: string | null;
    subSectionId?: string | null;
  }>,
  opts: TaskWriteOptions = {},
): Promise<ServiceResult<{ reordered: true }>> {
  const access = await verifyProjectMembership(prisma, projectId, userId);
  if (!access) return { error: "FORBIDDEN", message: "Not authorized" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };

  // Every task of the project, trashed ones included: a tab that has not yet seen a
  // delete still sends the trashed task in its list, and the reorder must not fail for
  // that. Trashed tasks are validated but neither written nor published.
  const all = await prisma.task.findMany({
    where: { projectId },
    select: { ...LIGHT_TASK_SELECT, deletedAt: true },
  });
  const existingIds = new Set(all.map((t) => t.id));
  const trashedIds = new Set(all.filter((t) => t.deletedAt !== null).map((t) => t.id));
  const existing = all.filter((t) => t.deletedAt === null);

  // Validate every item belongs to the project
  for (const it of items) {
    if (!existingIds.has(it.id)) {
      return { error: "VALIDATION", message: "item id must reference a task in this project" };
    }
    if (it.parentTaskId !== null && !existingIds.has(it.parentTaskId)) {
      return { error: "VALIDATION", message: "parentTaskId must reference a task in this project" };
    }
    if (it.parentTaskId === it.id) {
      return { error: "VALIDATION", message: "A task cannot be its own parent" };
    }
  }

  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      if (trashedIds.has(it.id)) continue;
      const data: Prisma.TaskUncheckedUpdateInput = {
        sortOrder: i,
        parentTaskId: it.parentTaskId,
      };
      if (it.sectionId !== undefined) {
        data.sectionId = it.sectionId;
      }
      if (it.subSectionId !== undefined) {
        data.subSectionId = it.subSectionId;
      }
      await tx.task.update({
        where: { id: it.id },
        data,
      });
    }
  });

  // Only a task whose column changed is a move. Its snapshot before the write is in `existing`.
  const before = new Map(existing.map((t) => [t.id, t]));
  const moves = items.flatMap((it, i) => {
    const prev = before.get(it.id);
    if (!prev || it.sectionId === undefined || it.sectionId === prev.sectionId) return [];
    return [{ id: it.id, sortOrder: i, prev }];
  });
  if (moves.length > 0) {
    const after = await prisma.task.findMany({
      where: { id: { in: moves.map((m) => m.id) } },
      select: LIGHT_TASK_SELECT,
    });
    const afterById = new Map(after.map((t) => [t.id, t]));
    const changes: TaskChange[] = [];
    for (const move of moves) {
      const task = afterById.get(move.id);
      if (!task) continue;
      changes.push({
        kind: "moved",
        task,
        before: move.prev,
        changed: ["sectionId"],
        sortOrder: move.sortOrder,
        actorId: userId,
      });
    }
    await publishTaskChanges(prisma, changes, publishOpts(opts));
  }

  return { data: { reordered: true } };
}

// ─── System writers (spec 080, T036) ────────────────────────────────
// The paths outside the request flow (integration import, recurring clone, automations, template
// instantiation, reopen) write task rows through these. They do not check membership: each caller
// has already authorised its write, as it did before. They return the change and publish nothing.
// The caller publishes with publishTaskChange / publishTaskChanges, after its transaction commits
// when it has one, so a rolled-back write is never announced.

/** A task row as the publisher reads it: the same include the REST routes return. */
export type TaskRow = Prisma.TaskGetPayload<{ include: typeof TASK_INCLUDE }>;

/** Inserts a task row for a system path. `writer` is the root client or the caller's transaction. */
export async function insertTaskRow(
  writer: Prisma.TransactionClient,
  data: Prisma.TaskUncheckedCreateInput,
  actorId: string | null,
): Promise<TaskChange<TaskRow>> {
  const task = await writer.task.create({ data, include: TASK_INCLUDE });
  return { kind: "created", task, actorId };
}

/**
 * Updates a task row for a system path. `before` is the row as it was; `changed` lists the
 * fields that really differ and `changes` carries their new values for the socket event.
 */
export async function patchTaskRow(
  writer: Prisma.TransactionClient,
  before: TaskSnapshot,
  data: Prisma.TaskUpdateInput,
  changed: string[],
  changes: Record<string, unknown>,
  actorId: string | null,
): Promise<TaskChange<TaskRow>> {
  const patch = { ...data };
  if (changed.includes("status") && typeof changes["status"] === "string") {
    const completedAt = completedAtForStatusChange(before.status, changes["status"]);
    if (completedAt !== undefined) patch.completedAt = completedAt;
  }
  const task = await writer.task.update({ where: { id: before.id }, data: patch, include: TASK_INCLUDE });
  return { kind: "updated", task, before, changed, changes, actorId };
}
