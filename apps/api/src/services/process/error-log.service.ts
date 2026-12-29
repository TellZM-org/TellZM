import type { PrismaClient } from "@prisma/client";
import { getProjectAccess, openTask, taskWhere } from "../project-access/index.js";
import { openProcess } from "./open-process.js";
import { patchTaskRow } from "../task.service.js";
import { publishTaskChange } from "../task-events.js";
import { PERSON } from "../../lib/person-select.js";

export type ErrorReasonCategory =
  | "MISSING_STEP"
  | "UNCLEAR_GUIDANCE"
  | "WRONG_TEMPLATE"
  | "DEPENDENCY_FAILED"
  | "EXTERNAL_DELAY";

const COMPLETED_STATUSES = new Set(["done", "completed"]);

export async function reopenTaskWithReason(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  reasonCategory: ErrorReasonCategory | undefined,
  reasonNote: string | undefined,
) {
  const access = await openTask(prisma, taskId, userId, "edit_tasks");
  if ("error" in access) return access;

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      status: true,
      workspaceId: true,
      projectId: true,
      // The rest of the publisher's task snapshot (the status reset is published).
      sectionId: true,
      parentTaskId: true,
      title: true,
      priority: true,
      assigneeId: true,
      creatorId: true,
      dueDate: true,
      project: { select: { id: true, processTemplateId: true } },
    },
  });
  if (!task) return { error: "NOT_FOUND" as const, message: "Task not found" };

  if (!COMPLETED_STATUSES.has(task.status.toLowerCase())) {
    return {
      error: "VALIDATION_ERROR" as const,
      message: "Task is not in a completed state",
    };
  }

  // Reason is required when reopening a task that belongs to a process template instance.
  // For ad-hoc tasks the reason is optional but still recorded if provided.
  if (task.project.processTemplateId && !reasonCategory) {
    return {
      error: "VALIDATION_ERROR" as const,
      message: "A reason category is required when reopening tasks in a process template",
    };
  }

  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const change = await patchTaskRow(
      tx,
      task,
      { status: "todo", completedAt: null, reopenedAt: now },
      ["status"],
      { status: "todo" },
      userId,
    );

    let errorLogId: string | null = null;
    if (reasonCategory) {
      const log = await tx.processErrorLog.create({
        data: {
          workspaceId: task.workspaceId,
          processTemplateId: task.project.processTemplateId,
          taskId,
          reasonCategory,
          reasonNote: reasonNote ?? null,
          reportedById: userId,
        },
        select: { id: true },
      });
      errorLogId = log.id;
    }

    // If the parent project was previously marked complete, that's no longer true.
    await tx.project.update({
      where: { id: task.projectId },
      data: { processCompletedAt: null },
    });

    return { change, errorLogId };
  });

  // The reopen is committed: publish the status reset (task.status_changed for the workflows).
  await publishTaskChange(prisma, result.change);

  return {
    data: {
      taskId,
      reopenedAt: now.toISOString(),
      status: result.change.task.status,
      errorLogId: result.errorLogId,
      processTemplateId: task.project.processTemplateId,
      workspaceId: task.workspaceId,
    },
  };
}

export async function listErrorLogs(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  filters: { since?: Date; until?: Date; category?: ErrorReasonCategory; limit?: number; offset?: number } = {},
) {
  const opened = await openProcess(prisma, templateId, userId, "read");
  if ("error" in opened) return opened;
  const access = await getProjectAccess(prisma, userId, opened.process.workspaceId);

  const rows = await prisma.processErrorLog.findMany({
    where: {
      processTemplateId: templateId,
      // Errors of tasks in open runs only.
      task: taskWhere(access, { assigned: false }),
      ...(filters.since && { createdAt: { gte: filters.since } }),
      ...(filters.until && { createdAt: { ...(filters.since && { gte: filters.since }), lte: filters.until } }),
      ...(filters.category && { reasonCategory: filters.category }),
    },
    include: {
      task: { select: { id: true, title: true } },
      reportedBy: { select: PERSON },
    },
    orderBy: { createdAt: "desc" },
    take: filters.limit ?? 100,
    skip: filters.offset ?? 0,
  });

  return { data: rows };
}
