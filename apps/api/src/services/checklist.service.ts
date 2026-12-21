import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { CreateChecklistItemInput, UpdateChecklistItemInput } from "@axon/shared-types";
import { verifyTaskAccess } from "./task-access.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { computeAppendSortOrder } from "../lib/sort-order.js";
import type { ActionSource } from "../lib/workflow/actions/registry.js";
import { publishWorkflowEvents, type WorkflowEvent } from "./workflow/events.js";

/** Set when a workflow run made the change (spec 080, R6): the activity row names the workflow and the event can chain. */
export type ChecklistWriteOptions = { source?: ActionSource };

/**
 * A body-borne assigneeId must be an ACTIVE member of the task's workspace —
 * anything else is the same "User not found" a missing id gets, and nothing
 * is stored/read back. `null` (unassign) is always allowed.
 */
async function assertAssigneeMember(
  prisma: PrismaClient,
  workspaceId: string,
  assigneeId: string | null | undefined,
): Promise<boolean> {
  if (assigneeId === undefined || assigneeId === null) return true;
  return isActiveWorkspaceMember(prisma, workspaceId, assigneeId);
}

export async function createItem(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: CreateChecklistItemInput,
  opts: ChecklistWriteOptions = {},
) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Task not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  if (!(await assertAssigneeMember(prisma, access.task.workspaceId, data.assigneeId))) {
    return { error: "NOT_FOUND" as const, message: "User not found" };
  }

  let sortOrder = data.sortOrder;
  if (sortOrder === undefined) {
    const maxItem = await prisma.checklistItem.aggregate({
      where: { taskId },
      _max: { sortOrder: true },
    });
    sortOrder = computeAppendSortOrder(maxItem._max.sortOrder);
  }

  const item = await prisma.checklistItem.create({
    data: {
      taskId,
      title: data.title,
      sortOrder,
      isRecurring: data.isRecurring ?? false,
      dueDate: data.dueDate ? new Date(data.dueDate) : undefined,
      assigneeId: data.assigneeId,
      // Process Management (feature 031)
      mandatory: data.mandatory ?? false,
      conditionalRule: (data.conditionalRule ?? undefined) as object | undefined,
    },
  });

  await prisma.activityLog.create({
    data: {
      taskId,
      actorId: userId,
      type: "checklist_added",
      after: { itemId: item.id, title: item.title },
      ...(opts.source ? { workflowId: opts.source.workflowId } : {}),
    },
  }).catch(() => {});

  return { data: item };
}

export async function updateItem(
  prisma: PrismaClient,
  itemId: string,
  userId: string,
  data: UpdateChecklistItemInput,
  expectedTaskId?: string,
  opts: ChecklistWriteOptions = {},
) {
  // A trashed item is not there to change.
  const item = await prisma.checklistItem.findFirst({
    where: { id: itemId, deletedAt: null },
    select: { id: true, taskId: true, isCompleted: true },
  });
  if (!item || (expectedTaskId && item.taskId !== expectedTaskId)) {
    return { error: "NOT_FOUND" as const, message: "Checklist item not found" };
  }

  const access = await verifyTaskAccess(prisma, item.taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Checklist item not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  if (!(await assertAssigneeMember(prisma, access.task.workspaceId, data.assigneeId))) {
    return { error: "NOT_FOUND" as const, message: "User not found" };
  }

  const updateData: Record<string, unknown> = {};
  if (data.title !== undefined) updateData["title"] = data.title;
  if (data.sortOrder !== undefined) updateData["sortOrder"] = data.sortOrder;
  if (data.dueDate !== undefined) updateData["dueDate"] = data.dueDate ? new Date(data.dueDate) : null;
  if (data.assigneeId !== undefined) updateData["assigneeId"] = data.assigneeId;
  // Process Management (feature 031)
  if (data.mandatory !== undefined) updateData["mandatory"] = data.mandatory;
  if (data.conditionalRule !== undefined) updateData["conditionalRule"] = data.conditionalRule;

  if (data.isCompleted !== undefined) {
    updateData["isCompleted"] = data.isCompleted;
    updateData["completedAt"] = data.isCompleted ? new Date() : null;
    updateData["completedById"] = data.isCompleted ? userId : null;
  }

  // One transaction, with the task row locked (spec 080, T035). Two completions of this task's
  // items run one after the other, so only the one that leaves no item open sees the checklist
  // complete and fires the event. The transition is read under the lock, not before it.
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${item.taskId} FOR UPDATE`;
    const before = await tx.checklistItem.findFirst({
      where: { id: itemId, deletedAt: null },
      select: { isCompleted: true },
    });
    if (!before) return null;
    const written = await tx.checklistItem.update({ where: { id: itemId }, data: updateData });
    const completedNow = data.isCompleted === true && !before.isCompleted;
    const openAfter = completedNow
      ? await tx.checklistItem.count({ where: { taskId: item.taskId, deletedAt: null, isCompleted: false } })
      : null;
    return { written, wasCompleted: before.isCompleted, completedNow, openAfter };
  });
  if (!outcome) return { error: "NOT_FOUND" as const, message: "Checklist item not found" };
  const { written: updated, wasCompleted, completedNow, openAfter } = outcome;

  // Activity log: complete/uncomplete is the highest-signal checklist event.
  if (data.isCompleted !== undefined && data.isCompleted !== wasCompleted) {
    await prisma.activityLog.create({
      data: {
        taskId: item.taskId,
        actorId: userId,
        type: data.isCompleted ? "checklist_completed" : "checklist_uncompleted",
        after: { itemId: updated.id, title: updated.title },
        ...(opts.source ? { workflowId: opts.source.workflowId } : {}),
      },
    }).catch(() => {});
  }

  // spec 080, T035: this update completed the last open item, so the checklist is complete.
  // Published after the commit; un-completing an item never fires it.
  if (completedNow && openAfter === 0) {
    const event: WorkflowEvent = {
      eventId: randomUUID(),
      type: "checklist.all_completed",
      workspaceId: access.task.workspaceId,
      projectId: access.task.projectId,
      actorId: userId,
      item: { kind: "task", id: item.taskId },
      data: { checklistItemId: updated.id },
    };
    await publishWorkflowEvents(prisma, [event], opts.source?.origin ?? undefined);
  }

  return { data: updated };
}

export async function deleteItem(
  prisma: PrismaClient,
  itemId: string,
  userId: string,
  expectedTaskId?: string,
) {
  const item = await prisma.checklistItem.findUnique({
    where: { id: itemId },
    select: { id: true, taskId: true, title: true },
  });
  if (!item || (expectedTaskId && item.taskId !== expectedTaskId)) {
    return { error: "NOT_FOUND" as const, message: "Checklist item not found" };
  }

  const access = await verifyTaskAccess(prisma, item.taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Checklist item not found" };

  await prisma.checklistItem.update({ where: { id: itemId }, data: { deletedAt: new Date(), deletedById: userId } });
  await prisma.activityLog.create({
    data: { taskId: item.taskId, actorId: userId, type: "checklist_removed", before: { itemId: item.id, title: item.title } },
  }).catch(() => {});
  return { data: { deleted: true } };
}

export async function flagItem(
  prisma: PrismaClient,
  itemId: string,
  userId: string,
  reason: string | undefined,
  expectedTaskId?: string,
) {
  const item = await prisma.checklistItem.findUnique({
    where: { id: itemId },
    select: { id: true, taskId: true },
  });
  if (!item || (expectedTaskId && item.taskId !== expectedTaskId)) {
    return { error: "NOT_FOUND" as const, message: "Checklist item not found" };
  }

  const access = await verifyTaskAccess(prisma, item.taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Checklist item not found" };

  const flag = await prisma.checklistFeedbackFlag.upsert({
    where: { checklistItemId_flaggedById: { checklistItemId: itemId, flaggedById: userId } },
    create: { checklistItemId: itemId, flaggedById: userId, reason: reason ?? null },
    update: { reason: reason ?? null },
  });
  const totalFlagCount = await prisma.checklistFeedbackFlag.count({
    where: { checklistItemId: itemId, resolvedAt: null },
  });
  await prisma.checklistItem.update({
    where: { id: itemId },
    data: { flagCount: totalFlagCount },
  });

  return { data: { itemId, totalFlagCount, flagId: flag.id } };
}

export async function unflagItem(
  prisma: PrismaClient,
  itemId: string,
  userId: string,
  expectedTaskId?: string,
) {
  const item = await prisma.checklistItem.findUnique({
    where: { id: itemId },
    select: { id: true, taskId: true },
  });
  if (!item || (expectedTaskId && item.taskId !== expectedTaskId)) {
    return { error: "NOT_FOUND" as const, message: "Checklist item not found" };
  }

  const access = await verifyTaskAccess(prisma, item.taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Checklist item not found" };

  await prisma.checklistFeedbackFlag.deleteMany({
    where: { checklistItemId: itemId, flaggedById: userId },
  });
  const totalFlagCount = await prisma.checklistFeedbackFlag.count({
    where: { checklistItemId: itemId, resolvedAt: null },
  });
  await prisma.checklistItem.update({
    where: { id: itemId },
    data: { flagCount: totalFlagCount },
  });

  return { data: { itemId, totalFlagCount } };
}

export async function reorderItems(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  items: { id: string; sortOrder: number }[],
) {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Task not found" };

  const existing = await prisma.checklistItem.findMany({
    where: { taskId, deletedAt: null },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((e) => e.id));

  for (const item of items) {
    if (!existingIds.has(item.id)) {
      return { error: "VALIDATION_ERROR" as const, message: `Item ${item.id} does not belong to this task` };
    }
  }

  await prisma.$transaction(
    items.map((item) =>
      prisma.checklistItem.update({
        where: { id: item.id },
        data: { sortOrder: item.sortOrder },
      }),
    ),
  );

  return { data: { reordered: true } };
}
