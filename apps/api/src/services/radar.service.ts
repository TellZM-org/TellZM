import type { PrismaClient } from "@prisma/client";
import { addDays, startOfWeek, endOfWeek, startOfMonth, endOfMonth, format, isBefore, isAfter, addMonths } from "date-fns";
import type {
  RadarResponse,
  DailyRadarItem,
  ListRadarItem,
  QuarterlyRadarItem,
  DailyCellState,
  RoutineRadarStatus,
  QuarterlyBucket,
  RadarRoutineInfo,
  RoutineRunCell,
  RoutineRunCellState,
  RadarToggleInput,
  CreateRadarPresetInput,
  UpdateRadarPresetInput,
  RadarFilterPresetDTO,
  RadarFilterPresetConfig,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import type { WorkspaceResolver } from "../lib/workspace-guard.js";
import { reachesAnyOf } from "./permission-resolver.service.js";

// Day-of-week keys indexed by JS getDay() (0=Sun..6=Sat)
const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

// ─── getRadarData ──────────────────────────────────────────────

export async function getRadarData(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  weekStart?: string,
  showArchived?: boolean,
): Promise<ServiceResult<RadarResponse>> {
  // 1. Compute week boundaries
  const baseDate = weekStart ? new Date(weekStart) : new Date();
  const weekStartDate = startOfWeek(baseDate, { weekStartsOn: 0 }); // Sunday
  const weekEndDate = endOfWeek(baseDate, { weekStartsOn: 0 });

  // 2. Fetch all routines in workspace
  const routines = await prisma.routine.findMany({
    where: {
      workspaceId,
      deletedAt: null,
      ...(showArchived ? {} : { isActive: true }),
    },
    include: {
      participants: {
        include: {
          user: {
            select: { id: true, name: true, avatarUrl: true },
          },
        },
      },
      creator: {
        select: { id: true, name: true, avatarUrl: true },
      },
      // The step that toggleDailyCompletion asks about.
      tasks: { where: { deletedAt: null }, take: 1, select: { assigneeId: true } },
    },
  });

  // 3. Fetch workspace tags for filter options
  const workspaceTags = await prisma.tag.findMany({
    where: { workspaceId },
    select: { id: true, name: true, color: true },
  });

  // 4. Fetch RoutineRuns for the week (used by daily routines)
  const routineIds = routines.map((r) => r.id);
  const runs = routineIds.length > 0
    ? await prisma.routineRun.findMany({
        where: {
          routineId: { in: routineIds },
          scheduledAt: { gte: weekStartDate, lte: weekEndDate },
        },
        include: {
          runTasks: true,
        },
      })
    : [];

  // Index runs by routineId + date
  const runMap = new Map<string, typeof runs>();
  for (const run of runs) {
    const key = run.routineId;
    if (!runMap.has(key)) runMap.set(key, []);
    runMap.get(key)!.push(run);
  }

  // 4b. Fetch the last ~6 occurrences for non-daily routines so the
  // list rows can render a compact "last 6 runs" status strip. We pull a
  // generous 18-month window then trim to 6 newest in code — covers
  // weekly (≈26 occurrences), monthly (18), quarterly (6), yearly (≈1).
  const nonDailyIds = routines
    .filter((r) => r.frequency !== "DAILY")
    .map((r) => r.id);
  const historyStart = addDays(new Date(), -550); // ~18 months
  const historyRuns = nonDailyIds.length > 0
    ? await prisma.routineRun.findMany({
        where: {
          routineId: { in: nonDailyIds },
          scheduledAt: { gte: historyStart, lte: weekEndDate },
        },
        select: { routineId: true, scheduledAt: true, status: true, completedAt: true },
        orderBy: { scheduledAt: "desc" },
      })
    : [];

  // 5. Group routines by frequency
  const daily: DailyRadarItem[] = [];
  const weekly: ListRadarItem[] = [];
  const monthly: ListRadarItem[] = [];
  const quarterly: QuarterlyRadarItem[] = [];

  const now = new Date();
  const usersMap = new Map<string, { id: string; name: string | null; avatarUrl: string | null }>();

  for (const routine of routines) {
    // Collect users for filter
    for (const p of routine.participants) {
      usersMap.set(p.user.id, p.user);
    }
    if (routine.creator) {
      usersMap.set(routine.creator.id, routine.creator);
    }

    const info: RadarRoutineInfo = {
      id: routine.id,
      name: routine.name,
      frequency: routine.frequency,
      isActive: routine.isActive,
      ownerId: routine.creatorId,
      ownerName: routine.creator?.name ?? null,
      ownerAvatar: routine.creator?.avatarUrl ?? null,
      participantIds: routine.participants.map((p) => p.userId),
      stepHolderId: routine.tasks[0]?.assigneeId ?? null,
      processTemplateId: null,
      daysOfWeek: routine.daysOfWeek,
      tags: [], // Tags are workspace-level, not per-routine
    };

    switch (routine.frequency) {
      case "DAILY": {
        const completions: Record<string, DailyCellState> = {};
        const routineRuns = runMap.get(routine.id) ?? [];

        for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
          const date = addDays(weekStartDate, dayOffset);
          const dayKey = DAY_KEYS[date.getDay()]!;
          const jsDay = date.getDay(); // 0=Sun..6=Sat

          // Check if this day is scheduled
          const isScheduled = routine.daysOfWeek.length === 0 || routine.daysOfWeek.includes(jsDay);

          if (!isScheduled) {
            completions[dayKey] = "not_scheduled";
            continue;
          }

          if (!routine.isActive) {
            completions[dayKey] = "archived";
            continue;
          }

          // Find a run for this date
          const dateStr = format(date, "yyyy-MM-dd");
          const matchingRun = routineRuns.find(
            (r) => format(r.scheduledAt, "yyyy-MM-dd") === dateStr,
          );

          if (matchingRun && (matchingRun.status === "COMPLETED" || matchingRun.completedAt)) {
            completions[dayKey] = "completed";
          } else if (isBefore(date, startOfWeek(now, { weekStartsOn: 0 })) || (format(date, "yyyy-MM-dd") < format(now, "yyyy-MM-dd"))) {
            // Past day, not completed
            completions[dayKey] = "overdue";
          } else if (format(date, "yyyy-MM-dd") === format(now, "yyyy-MM-dd")) {
            // Today
            completions[dayKey] = matchingRun ? "incomplete" : "incomplete";
          } else {
            // Future day
            completions[dayKey] = "incomplete";
          }
        }

        daily.push({ routine: info, completions });
        break;
      }

      case "WEEKLY":
      case "BIWEEKLY": {
        const item = buildListRadarItem(info, routine, historyRuns, now);
        weekly.push(item);
        break;
      }

      case "MONTHLY": {
        const item = buildListRadarItem(info, routine, historyRuns, now);
        monthly.push(item);
        break;
      }

      case "QUARTERLY":
      case "YEARLY": {
        const item = buildListRadarItem(info, routine, historyRuns, now);
        const bucket = computeQuarterlyBucket(routine.nextRunAt, now);
        quarterly.push({ ...item, bucket });
        break;
      }

      default: {
        // MINUTELY, HOURLY — treat as daily
        const fallbackCompletions: Record<string, DailyCellState> = {};
        for (const key of DAY_KEYS) {
          fallbackCompletions[key] = "not_scheduled";
        }
        daily.push({ routine: info, completions: fallbackCompletions });
        break;
      }
    }
  }

  // 6. Build filters
  const users = Array.from(usersMap.values()).map((u) => ({
    id: u.id,
    name: u.name,
    avatarUrl: u.avatarUrl,
  }));

  const cadences = [...new Set(routines.map((r) => r.frequency))].sort();

  return {
    data: {
      daily,
      weekly,
      monthly,
      quarterly,
      filters: {
        users,
        tags: workspaceTags,
        cadences,
      },
    },
  };
}

// ─── toggleDailyCompletion ─────────────────────────────────────

export async function toggleDailyCompletion(
  prisma: PrismaClient,
  userId: string,
  input: RadarToggleInput,
  expectedWorkspaceId?: string,
): Promise<ServiceResult<{ runId: string; status: string }>> {
  const { routineId, date, completed } = input;
  const scheduledAt = new Date(date);

  // Verify routine exists
  const routine = await prisma.routine.findUnique({
    where: { id: routineId },
    include: {
      tasks: { where: { deletedAt: null }, take: 1 },
      participants: { where: { userId }, select: { id: true } },
    },
  });

  if (!routine || routine.deletedAt !== null) {
    return { error: "NOT_FOUND", message: "Routine not found" };
  }

  // The routineId arrives in the request BODY, which the URL guard cannot
  // see (spec 078 §2 item 5): when the caller supplies the workspace the URL
  // names, a routine of another workspace answers the same NOT_FOUND as a
  // missing one.
  if (expectedWorkspaceId !== undefined && routine.workspaceId !== expectedWorkspaceId) {
    return { error: "NOT_FOUND", message: "Routine not found" };
  }

  // Taking part or holding the step is enough; otherwise the right has to reach the maker (spec 088).
  const invited = routine.participants.length > 0 || routine.tasks[0]?.assigneeId === userId;
  if (!invited && !(await reachesAnyOf(prisma, userId, routine.workspaceId, "manage_routines", [routine.creatorId]))) {
    return { error: "FORBIDDEN", message: "Your role allows this only for your own routines" };
  }

  // Find or create RoutineRun for the date
  let run = await prisma.routineRun.findFirst({
    where: {
      routineId,
      scheduledAt: {
        gte: new Date(format(scheduledAt, "yyyy-MM-dd") + "T00:00:00.000Z"),
        lt: new Date(format(addDays(scheduledAt, 1), "yyyy-MM-dd") + "T00:00:00.000Z"),
      },
    },
  });

  if (!run) {
    run = await prisma.routineRun.create({
      data: {
        routineId,
        scheduledAt,
        status: completed ? "COMPLETED" : "PENDING",
      },
    });
  }

  // If routine has tasks, toggle the first task for this user
  if (routine.tasks.length > 0) {
    const routineTask = routine.tasks[0]!;
    await prisma.routineRunTask.upsert({
      where: {
        runId_routineTaskId: {
          runId: run.id,
          routineTaskId: routineTask.id,
        },
      },
      create: {
        runId: run.id,
        routineTaskId: routineTask.id,
        isCompleted: completed,
        completedAt: completed ? new Date() : null,
        completedById: completed ? userId : null,
      },
      update: {
        isCompleted: completed,
        completedAt: completed ? new Date() : null,
        completedById: completed ? userId : null,
      },
    });
  }

  // Update run status
  const newStatus = completed ? "COMPLETED" : "PENDING";
  await prisma.routineRun.update({
    where: { id: run.id },
    data: {
      status: newStatus,
      completedAt: completed ? new Date() : null,
      startedAt: run.startedAt ?? (completed ? new Date() : null),
    },
  });

  return { data: { runId: run.id, status: newStatus } };
}

// ─── Preset CRUD ───────────────────────────────────────────────

export async function listPresets(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ServiceResult<RadarFilterPresetDTO[]>> {
  const presets = await prisma.radarFilterPreset.findMany({
    where: { workspaceId },
    include: {
      createdBy: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const data: RadarFilterPresetDTO[] = presets.map((p) => ({
    id: p.id,
    name: p.name,
    config: p.config as RadarFilterPresetConfig,
    createdById: p.createdById,
    createdByName: p.createdBy.name,
  }));

  return { data };
}

export async function createPreset(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  input: CreateRadarPresetInput,
): Promise<ServiceResult<RadarFilterPresetDTO>> {
  // Check for unique name
  const existing = await prisma.radarFilterPreset.findUnique({
    where: { workspaceId_name: { workspaceId, name: input.name } },
  });
  if (existing) {
    return { error: "CONFLICT", message: "A preset with this name already exists" };
  }

  const preset = await prisma.radarFilterPreset.create({
    data: {
      workspaceId,
      name: input.name,
      config: input.config,
      createdById: userId,
    },
    include: {
      createdBy: { select: { id: true, name: true } },
    },
  });

  return {
    data: {
      id: preset.id,
      name: preset.name,
      config: preset.config as RadarFilterPresetConfig,
      createdById: preset.createdById,
      createdByName: preset.createdBy.name,
    },
  };
}

export async function updatePreset(
  prisma: PrismaClient,
  presetId: string,
  userId: string,
  input: UpdateRadarPresetInput,
): Promise<ServiceResult<RadarFilterPresetDTO>> {
  const preset = await prisma.radarFilterPreset.findUnique({
    where: { id: presetId },
    include: { createdBy: { select: { id: true, name: true } } },
  });

  if (!preset) {
    return { error: "NOT_FOUND", message: "Preset not found" };
  }

  const updated = await prisma.radarFilterPreset.update({
    where: { id: presetId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.config !== undefined ? { config: input.config } : {}),
    },
    include: {
      createdBy: { select: { id: true, name: true } },
    },
  });

  return {
    data: {
      id: updated.id,
      name: updated.name,
      config: updated.config as RadarFilterPresetConfig,
      createdById: updated.createdById,
      createdByName: updated.createdBy.name,
    },
  };
}

export async function deletePreset(
  prisma: PrismaClient,
  presetId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const preset = await prisma.radarFilterPreset.findUnique({
    where: { id: presetId },
  });

  if (!preset) {
    return { error: "NOT_FOUND", message: "Preset not found" };
  }

  await prisma.radarFilterPreset.delete({ where: { id: presetId } });

  return { data: { deleted: true } };
}

// ─── Helpers ───────────────────────────────────────────────────

function buildListRadarItem(
  info: RadarRoutineInfo,
  routine: { nextRunAt: Date | null; isActive: boolean },
  allRuns: Array<{ routineId: string; scheduledAt: Date; status: string; completedAt: Date | null }>,
  now: Date,
): ListRadarItem {
  // Find last completed run
  const routineRuns = allRuns
    .filter((r) => r.routineId === info.id)
    .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime());

  const lastCompletedRun = routineRuns.find((r) => r.status === "COMPLETED" || r.completedAt);

  const lastRun = lastCompletedRun
    ? { date: format(lastCompletedRun.scheduledAt, "yyyy-MM-dd"), status: lastCompletedRun.status }
    : null;

  const nextDue = routine.nextRunAt ? format(routine.nextRunAt, "yyyy-MM-dd") : null;
  const status = computeStatus(routine, now);

  const recentRuns = buildRecentRuns(routineRuns, now);

  return { routine: info, lastRun, nextDue, status, recentRuns };
}

/** Take the 6 most recent runs (oldest → newest) and map each to a tracking
 *  cell. Pads with "empty" cells on the left so every row has a stable strip
 *  width. */
function buildRecentRuns(
  routineRuns: Array<{ scheduledAt: Date; status: string; completedAt: Date | null }>,
  now: Date,
): RoutineRunCell[] {
  const newest6 = routineRuns.slice(0, 6); // already sorted desc
  const cells: RoutineRunCell[] = newest6
    .map<RoutineRunCell>((r) => ({
      date: format(r.scheduledAt, "yyyy-MM-dd"),
      state: classifyRun(r, now),
    }))
    .reverse(); // oldest → newest for left-to-right rendering
  while (cells.length < 6) {
    // Left-pad with placeholders so the strip width is stable when a routine
    // hasn't accumulated 6 runs yet.
    cells.unshift({ date: "", state: "empty" });
  }
  return cells;
}

function classifyRun(
  r: { scheduledAt: Date; status: string; completedAt: Date | null },
  now: Date,
): RoutineRunCellState {
  if (r.status === "COMPLETED" || r.completedAt) return "completed";
  if (r.status === "SKIPPED") return "skipped";
  if (r.status === "MISSED") return "missed";
  // PENDING / IN_PROGRESS — past scheduled date with no completion = missed
  // window; future or today's still-pending = incomplete.
  if (isBefore(r.scheduledAt, now)) return "missed";
  return "incomplete";
}

function computeStatus(
  routine: { nextRunAt: Date | null; isActive: boolean },
  now: Date,
): RoutineRadarStatus {
  if (!routine.isActive) return "completed";
  if (!routine.nextRunAt) return "on_track";

  const twoDaysFromNow = addDays(now, 2);

  if (isBefore(routine.nextRunAt, now)) {
    return "overdue";
  }
  if (isBefore(routine.nextRunAt, twoDaysFromNow)) {
    return "due_soon";
  }
  return "on_track";
}

function computeQuarterlyBucket(nextRunAt: Date | null, now: Date): QuarterlyBucket {
  if (!nextRunAt) return "later";

  const thisMonthEnd = endOfMonth(now);
  const nextMonthEnd = endOfMonth(addMonths(now, 1));

  if (isBefore(nextRunAt, thisMonthEnd) || format(nextRunAt, "yyyy-MM") === format(now, "yyyy-MM")) {
    return "this_month";
  }
  if (isBefore(nextRunAt, nextMonthEnd) || format(nextRunAt, "yyyy-MM") === format(addMonths(now, 1), "yyyy-MM")) {
    return "next_month";
  }
  return "later";
}

// ─── workspace-guard helper (spec 078 §2) ───────────────────────────────────

/** :presetId → RadarFilterPreset (direct workspaceId; no deletedAt). */
export const resolveRadarPreset: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.radarFilterPreset.findUnique({
    where: { id },
    select: { workspaceId: true, createdById: true },
  });
  return row ? { workspaceId: row.workspaceId, ownerId: row.createdById } : null;
};
