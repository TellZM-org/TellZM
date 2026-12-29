import type { Prisma, PrismaClient } from "@prisma/client";
import type { CreateTimeEntryInput, TaskTimeTrackingDTO, TimeEntryDTO } from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import { asMissing, getProjectAccess, openTask, taskWhere } from "./project-access/index.js";

// ─── Helpers ──────────────────────────────────────────────────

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
  const access = await openTask(prisma, taskId, userId, "read");
  if ("error" in access) return access;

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
  const access = await openTask(prisma, taskId, userId, "take_part");
  if ("error" in access) return access;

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
  const access = await openTask(prisma, entry.taskId, userId, "take_part");
  if ("error" in access) return asMissing(access, "Time entry not found");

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

  // Work on a task that is closed by now is not in the list; it stays with the task.
  const access = await getProjectAccess(prisma, userId, workspaceId);
  const where: Prisma.TimeEntryWhereInput = { userId, task: taskWhere(access, { assigned: true }) };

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
