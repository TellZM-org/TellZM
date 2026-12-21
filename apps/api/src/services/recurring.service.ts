import type { PrismaClient } from "@prisma/client";
import type {
  CreateRecurringRuleInput,
  UpdateRecurringRuleInput,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import { verifyTaskAccess } from "./task-access.js";
import {
  computeNextRunAt,
  scheduleNextRun,
  cancelScheduledRun,
  recurringTasksQueue,
} from "../lib/recurring-scheduler.js";
import { assertCapability } from "../edition/entitlements.js";

type RecurringRuleWithTask = {
  id: string;
  frequency: string;
  interval: number;
  daysOfWeek: number[];
  dayOfMonth: number | null;
  monthOfYear: number | null;
  startDate: Date;
  endDate: Date | null;
  maxOccurrences: number | null;
  occurrenceCount: number;
  nextRunAt: Date;
  timezone: string;
  createdAt: Date;
  updatedAt: Date;
  tasks: Array<{
    id: string;
    title: string;
    projectId: string;
    status: string;
  }>;
};

export async function createRule(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: CreateRecurringRuleInput,
): Promise<ServiceResult<RecurringRuleWithTask>> {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) {
    return { error: "FORBIDDEN", message: "Task not found or access denied" };
  }

  // Check if task already has a recurring rule
  const existingTask = await prisma.task.findUnique({
    where: { id: taskId },
    select: { recurringRuleId: true },
  });
  if (existingTask?.recurringRuleId) {
    return {
      error: "CONFLICT",
      message: "Task already has a recurring rule",
    };
  }

  const capGate = await assertCapability(
    prisma,
    { workspaceId: access.task.workspaceId },
    "recurringTasks",
    { actorUserId: userId },
  );
  if (!capGate.ok) return capGate.error;

  const startDate = new Date(data.startDate);
  const nextRunAt = computeNextRunAt(
    data.frequency,
    data.interval,
    data.daysOfWeek,
    data.dayOfMonth,
    startDate,
  );

  const rule = await prisma.recurringRule.create({
    data: {
      frequency: data.frequency,
      interval: data.interval,
      daysOfWeek: data.daysOfWeek ?? [],
      dayOfMonth: data.dayOfMonth ?? null,
      monthOfYear: data.monthOfYear ?? null,
      startDate,
      endDate: data.endDate ? new Date(data.endDate) : null,
      maxOccurrences: data.maxOccurrences ?? null,
      nextRunAt,
      timezone: data.timezone,
    },
    include: {
      tasks: {
        select: { id: true, title: true, projectId: true, status: true },
      },
    },
  });

  await prisma.task.update({
    where: { id: taskId },
    data: { recurringRuleId: rule.id, isRecurring: true },
  });

  await scheduleNextRun(rule.id, nextRunAt);

  return { data: rule };
}

export async function updateRule(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: UpdateRecurringRuleInput,
): Promise<ServiceResult<RecurringRuleWithTask>> {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) {
    return { error: "FORBIDDEN", message: "Task not found or access denied" };
  }

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { recurringRuleId: true },
  });
  if (!task?.recurringRuleId) {
    return { error: "NOT_FOUND", message: "Task has no recurring rule" };
  }

  await cancelScheduledRun(task.recurringRuleId);

  const existingRule = await prisma.recurringRule.findUnique({
    where: { id: task.recurringRuleId },
  });
  if (!existingRule) {
    return { error: "NOT_FOUND", message: "Recurring rule not found" };
  }

  const scheduledJob = await recurringTasksQueue.getJob(`recurring-${task.recurringRuleId}`);
  const isPaused = !scheduledJob;
  if (isPaused) {
    const capGate = await assertCapability(
      prisma,
      { workspaceId: access.task.workspaceId },
      "recurringTasks",
      { actorUserId: userId },
    );
    if (!capGate.ok) return capGate.error;
  }

  const frequency = data.frequency ?? existingRule.frequency;
  const interval = data.interval ?? existingRule.interval;
  const daysOfWeek = data.daysOfWeek ?? existingRule.daysOfWeek;
  const dayOfMonth =
    data.dayOfMonth !== undefined ? data.dayOfMonth : existingRule.dayOfMonth;

  const nextRunAt = computeNextRunAt(
    frequency,
    interval,
    daysOfWeek.length > 0 ? daysOfWeek : undefined,
    dayOfMonth,
    new Date(),
  );

  const rule = await prisma.recurringRule.update({
    where: { id: task.recurringRuleId },
    data: {
      ...(data.frequency !== undefined && { frequency: data.frequency }),
      ...(data.interval !== undefined && { interval: data.interval }),
      ...(data.daysOfWeek !== undefined && { daysOfWeek: data.daysOfWeek }),
      ...(data.dayOfMonth !== undefined && { dayOfMonth: data.dayOfMonth }),
      ...(data.monthOfYear !== undefined && { monthOfYear: data.monthOfYear }),
      ...(data.startDate !== undefined && {
        startDate: new Date(data.startDate),
      }),
      ...(data.endDate !== undefined && {
        endDate: data.endDate ? new Date(data.endDate) : null,
      }),
      ...(data.maxOccurrences !== undefined && {
        maxOccurrences: data.maxOccurrences,
      }),
      ...(data.timezone !== undefined && { timezone: data.timezone }),
      nextRunAt,
    },
    include: {
      tasks: {
        select: { id: true, title: true, projectId: true, status: true },
      },
    },
  });

  await scheduleNextRun(rule.id, nextRunAt);

  return { data: rule };
}

export async function deleteRule(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) {
    return { error: "FORBIDDEN", message: "Task not found or access denied" };
  }

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { recurringRuleId: true },
  });
  if (!task?.recurringRuleId) {
    return { error: "NOT_FOUND", message: "Task has no recurring rule" };
  }

  await cancelScheduledRun(task.recurringRuleId);

  await prisma.task.update({
    where: { id: taskId },
    data: { recurringRuleId: null, isRecurring: false },
  });

  await prisma.recurringRule.delete({
    where: { id: task.recurringRuleId },
  });

  return { data: { deleted: true } };
}

export async function pauseRule(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
): Promise<ServiceResult<{ paused: true }>> {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) {
    return { error: "FORBIDDEN", message: "Task not found or access denied" };
  }

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { recurringRuleId: true },
  });
  if (!task?.recurringRuleId) {
    return { error: "NOT_FOUND", message: "Task has no recurring rule" };
  }

  await cancelScheduledRun(task.recurringRuleId);

  return { data: { paused: true } };
}

export async function resumeRule(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
): Promise<ServiceResult<RecurringRuleWithTask>> {
  const access = await verifyTaskAccess(prisma, taskId, userId);
  if (!access) {
    return { error: "FORBIDDEN", message: "Task not found or access denied" };
  }

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { recurringRuleId: true },
  });
  if (!task?.recurringRuleId) {
    return { error: "NOT_FOUND", message: "Task has no recurring rule" };
  }

  const existingRule = await prisma.recurringRule.findUnique({
    where: { id: task.recurringRuleId },
  });
  if (!existingRule) {
    return { error: "NOT_FOUND", message: "Recurring rule not found" };
  }

  const capGate = await assertCapability(
    prisma,
    { workspaceId: access.task.workspaceId },
    "recurringTasks",
    { actorUserId: userId },
  );
  if (!capGate.ok) return capGate.error;

  const nextRunAt = computeNextRunAt(
    existingRule.frequency,
    existingRule.interval,
    existingRule.daysOfWeek.length > 0 ? existingRule.daysOfWeek : undefined,
    existingRule.dayOfMonth,
    new Date(),
  );

  const rule = await prisma.recurringRule.update({
    where: { id: task.recurringRuleId },
    data: { nextRunAt },
    include: {
      tasks: {
        select: { id: true, title: true, projectId: true, status: true },
      },
    },
  });

  await scheduleNextRun(rule.id, nextRunAt);

  return { data: rule };
}

export async function listWorkspaceRules(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<RecurringRuleWithTask[]>> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) {
    return { error: "FORBIDDEN", message: "Not a member of this workspace" };
  }

  const rules = await prisma.recurringRule.findMany({
    where: {
      tasks: {
        some: { workspaceId },
      },
    },
    include: {
      tasks: {
        select: { id: true, title: true, projectId: true, status: true },
      },
    },
    orderBy: { nextRunAt: "asc" },
  });

  return { data: rules };
}
