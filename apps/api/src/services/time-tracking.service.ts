import type { PrismaClient } from "@prisma/client";
import type { CreateTimeEntryInput, TaskTimeTrackingDTO, TimeEntryDTO } from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";

// ─── Helpers ──────────────────────────────────────────────────

async function verifyTaskAccess(prisma: PrismaClient, taskId: string, userId: string) {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, workspaceId: true },
  });
  if (!task) return null;

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: task.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return null;

  return task;
}

function toEntryDTO(entry: {
  id: string;
  taskId: string;
  userId: string;
  duration: number;
  description: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
  user: { id: string; name: string | null; avatarUrl: string | null };
}): TimeEntryDTO {
  return {
    id: entry.id,
    taskId: entry.taskId,
    userId: entry.userId,
    duration: entry.duration,
    description: entry.description,
    startedAt: entry.startedAt?.toISOString() ?? null,
    endedAt: entry.endedAt?.toISOString() ?? null,
    createdAt: entry.createdAt.toISOString(),
    user: entry.user,
  };
}

// ─── Service Functions ────────────────────────────────────────

export async function getTaskTimeEntries(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
): Promise<ServiceResult<TaskTimeTrackingDTO>> {
  const task = await verifyTaskAccess(prisma, taskId, userId);
  if (!task) return { error: "NOT_FOUND", message: "Task not found or access denied" };

  const entries = await prisma.timeEntry.findMany({
    where: { taskId },
    include: {
      user: { select: { id: true, name: true, avatarUrl: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  const entryDTOs = entries.map(toEntryDTO);

  const totalMinutes = entries.reduce((sum, e) => sum + e.duration, 0);

  // Aggregate per user
  const userMap = new Map<string, { userId: string; name: string | null; totalMinutes: number }>();
  for (const entry of entries) {
    const existing = userMap.get(entry.userId);
    if (existing) {
      existing.totalMinutes += entry.duration;
    } else {
      userMap.set(entry.userId, {
        userId: entry.userId,
        name: entry.user.name,
        totalMinutes: entry.duration,
      });
    }
  }

  return {
    data: {
      totalMinutes,
      entries: entryDTOs,
      byUser: Array.from(userMap.values()),
    },
  };
}

export async function createTimeEntry(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
  data: CreateTimeEntryInput,
): Promise<ServiceResult<TimeEntryDTO>> {
  const task = await verifyTaskAccess(prisma, taskId, userId);
  if (!task) return { error: "NOT_FOUND", message: "Task not found or access denied" };

  const entry = await prisma.timeEntry.create({
    data: {
      taskId,
      userId,
      duration: data.duration,
      description: data.description ?? null,
      startedAt: data.startedAt ? new Date(data.startedAt) : null,
      endedAt: data.endedAt ? new Date(data.endedAt) : null,
    },
    include: {
      user: { select: { id: true, name: true, avatarUrl: true } },
    },
  });

  return { data: toEntryDTO(entry) };
}

export async function deleteTimeEntry(
  prisma: PrismaClient,
  entryId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const entry = await prisma.timeEntry.findUnique({
    where: { id: entryId },
  });
  if (!entry) return { error: "NOT_FOUND", message: "Time entry not found" };

  if (entry.userId !== userId) {
    return { error: "FORBIDDEN", message: "Only the entry owner can delete this time entry" };
  }

  await prisma.timeEntry.delete({ where: { id: entryId } });
  return { data: { deleted: true } };
}

export async function getUserTimeEntries(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  dateRange?: { startDate: string; endDate: string },
): Promise<ServiceResult<TimeEntryDTO[]>> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };

  const where: {
    userId: string;
    task: { workspaceId: string };
    createdAt?: { gte: Date; lte: Date };
  } = {
    userId,
    task: { workspaceId },
  };

  if (dateRange) {
    where.createdAt = {
      gte: new Date(dateRange.startDate),
      lte: new Date(dateRange.endDate),
    };
  }

  const entries = await prisma.timeEntry.findMany({
    where,
    include: {
      user: { select: { id: true, name: true, avatarUrl: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return { data: entries.map(toEntryDTO) };
}
