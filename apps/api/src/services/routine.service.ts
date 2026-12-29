import { Prisma, type PrismaClient } from "@prisma/client";
import { decideScopedAccess } from "./permission-resolver.service.js";
import type {
  CreateRoutineInput,
  UpdateRoutineInput,
  CreateRoutineTaskInput,
  UpdateRoutineTaskInput,
  InviteParticipantInput,
  CompleteRoutineTaskInput,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import type { WorkspaceResolver, BelongsFn } from "../lib/workspace-guard.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { hasCapability } from "./permission-resolver.service.js";
import { createNotification } from "./notification.service.js";
import { PERSON } from "../lib/person-select.js";

// ─── Helpers ──────────────────────────────────────────────────

/**
 * A body-borne user id (an assignee) must be an ACTIVE member of the routine's
 * workspace — anything else is the same "User not found" a missing id gets,
 * and nothing is stored (the response include would otherwise return that
 * user's name and email).
 */
async function assertAssigneeMember(
  prisma: PrismaClient,
  workspaceId: string,
  assigneeId: string | null | undefined,
): Promise<boolean> {
  if (assigneeId === undefined || assigneeId === null) return true;
  return isActiveWorkspaceMember(prisma, workspaceId, assigneeId);
}

async function verifyWorkspaceMember(prisma: PrismaClient, workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

/** The right to manage routines reaches this one: its maker, a teammate of theirs, or everybody's. */
async function managesRoutine(prisma: PrismaClient, routine: { workspaceId: string; creatorId: string | null }, userId: string): Promise<boolean> {
  return (await decideScopedAccess(prisma, userId, routine.workspaceId, "manage_routines", [routine.creatorId])) === "allowed";
}

async function verifyRoutineAccess(prisma: PrismaClient, routineId: string, userId: string) {
  const routine = await prisma.routine.findUnique({
    where: { id: routineId },
    select: { id: true, workspaceId: true, creatorId: true },
  });
  if (!routine) return null;

  const member = await verifyWorkspaceMember(prisma, routine.workspaceId, userId);
  if (!member) return null;

  return routine;
}

// Feature #5 — apply an optional time-of-day (hour/minute) onto a base date for
// the display-only `nextRunAt`. Set in UTC: routines have no auto-run scheduler
// today, so this drives the "next due" display, not an actual firing time.
// (Timezone-precise firing would come with a scheduler worker — out of scope.)
function applyTimeOfDay(base: Date, runHour?: number | null, runMinute?: number | null): Date {
  const d = new Date(base);
  if (runHour != null) d.setUTCHours(runHour, runMinute ?? 0, 0, 0);
  return d;
}

// Evaluate a conditional `requiredWhen` rule against a source step's outcome.
// Mirrors the discriminated union defined in `RequiredWhenSchema`.
type RequiredWhenRule = {
  sourceTaskId: string;
  when:
    | { type: "status"; equals: string }
    | {
        type: "calculation";
        op: "eq" | "gt" | "lt" | "gte" | "lte" | "between";
        value: number;
        value2?: number;
      };
};

function evaluateRequiredWhen(
  rule: RequiredWhenRule,
  sourceCompletionStatus: string | null,
  sourceCompletionData: Record<string, unknown> | null,
): boolean {
  if (rule.when.type === "status") {
    return sourceCompletionStatus === rule.when.equals;
  }
  // calculation
  const raw = sourceCompletionData?.["result"] ?? sourceCompletionData?.["value"];
  const n = typeof raw === "number" ? raw : Number(raw);
  if (Number.isNaN(n)) return false;
  const { op, value, value2 } = rule.when;
  switch (op) {
    case "eq":
      return n === value;
    case "gt":
      return n > value;
    case "lt":
      return n < value;
    case "gte":
      return n >= value;
    case "lte":
      return n <= value;
    case "between":
      if (value2 === undefined) return false;
      return n >= Math.min(value, value2) && n <= Math.max(value, value2);
  }
}

// Reconcile every active run on this routine. Walks each in-progress run and,
// for each pending conditional step whose `requiredWhen.sourceTaskId` already
// completed with a non-matching outcome, auto-skips that step. Used to bring
// pre-existing runs (created before the auto-skip code shipped) up to date.
// Closes runs whose only remaining work was the now-auto-skipped conditionals.
async function reconcileRoutineConditionals(
  prisma: PrismaClient,
  routineId: string,
): Promise<void> {
  // Active runs on this routine.
  const runs = await prisma.routineRun.findMany({
    where: { routineId, deletedAt: null, status: { in: ["PENDING", "IN_PROGRESS"] } },
    select: {
      id: true,
      runTasks: {
        select: {
          id: true,
          isCompleted: true,
          completionStatus: true,
          completionData: true,
          routineTaskId: true,
        },
      },
    },
  });
  if (runs.length === 0) return;

  // All routine tasks for this routine that have a requiredWhen rule.
  const conditionalTasks = await prisma.routineTask.findMany({
    where: { routineId, requiredWhen: { not: Prisma.JsonNull } },
    select: { id: true, requiredWhen: true },
  });
  if (conditionalTasks.length === 0) return;

  type Now = { runId: string; runTaskId: string };
  const toSkip: Now[] = [];

  for (const run of runs) {
    const byRoutineTaskId = new Map(
      run.runTasks.map((rt) => [rt.routineTaskId, rt]),
    );
    for (const ct of conditionalTasks) {
      const rule = ct.requiredWhen as unknown as RequiredWhenRule | null;
      if (!rule) continue;
      const downstream = byRoutineTaskId.get(ct.id);
      if (!downstream || downstream.isCompleted) continue;
      const src = byRoutineTaskId.get(rule.sourceTaskId);
      if (!src || !src.isCompleted) continue;
      const matched = evaluateRequiredWhen(
        rule,
        src.completionStatus ?? null,
        (src.completionData ?? null) as Record<string, unknown> | null,
      );
      if (!matched) toSkip.push({ runId: run.id, runTaskId: downstream.id });
    }
  }
  if (toSkip.length === 0) return;

  await prisma.routineRunTask.updateMany({
    where: { id: { in: toSkip.map((s) => s.runTaskId) } },
    data: {
      isCompleted: true,
      completedAt: new Date(),
      completionStatus: "auto_skipped",
    },
  });

  // For each affected run, recompute completion and close if needed.
  const affectedRunIds = [...new Set(toSkip.map((s) => s.runId))];
  for (const runId of affectedRunIds) {
    const stillIncomplete = await prisma.routineRunTask.count({
      where: { runId, isCompleted: false },
    });
    if (stillIncomplete === 0) {
      await prisma.routineRun.update({
        where: { id: runId },
        data: { status: "COMPLETED", completedAt: new Date() },
      });
    }
  }
}

// When a routine step completes, auto-skip every downstream run task whose
// `requiredWhen` clause targets this step AND whose rule does NOT match the
// outcome. Auto-skipped tasks are marked `isCompleted=true` with status
// `auto_skipped` so the run can naturally close out.
async function autoSkipConditionalDownstream(
  prisma: PrismaClient,
  args: {
    runId: string;
    sourceRoutineTaskId: string;
    sourceCompletionStatus: string | null;
    sourceCompletionData: Record<string, unknown> | null;
    actorId: string;
  },
): Promise<void> {
  // Find conditional steps on this routine whose source is the just-completed
  // step. Postgres JSON path filter via raw — Prisma's JSON filters can't
  // index into the nested `sourceTaskId` reliably across versions.
  const candidates = await prisma.routineTask.findMany({
    where: {
      runTasks: { some: { runId: args.runId } },
      requiredWhen: { not: Prisma.JsonNull },
    },
    select: { id: true, requiredWhen: true },
  });

  const toSkip: string[] = [];
  for (const c of candidates) {
    const rule = c.requiredWhen as unknown as RequiredWhenRule | null;
    if (!rule || rule.sourceTaskId !== args.sourceRoutineTaskId) continue;
    const matched = evaluateRequiredWhen(
      rule,
      args.sourceCompletionStatus,
      args.sourceCompletionData,
    );
    if (!matched) toSkip.push(c.id);
  }

  if (toSkip.length === 0) return;

  await prisma.routineRunTask.updateMany({
    where: {
      runId: args.runId,
      routineTaskId: { in: toSkip },
      isCompleted: false,
    },
    data: {
      isCompleted: true,
      completedAt: new Date(),
      completedById: args.actorId,
      completionStatus: "auto_skipped",
    },
  });
}

const routineInclude = {
  tasks: {
    orderBy: { sortOrder: "asc" as const },
    include: {
      assignee: { select: PERSON },
      dependents: { select: { dependsOnId: true } },
    },
  },
  participants: {
    include: {
      user: { select: PERSON },
    },
  },
  creator: { select: PERSON },
  _count: { select: { runs: true } },
};

// ─── CRUD ─────────────────────────────────────────────────────

export async function listRoutines(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<unknown[]>> {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };

  const routines = await prisma.routine.findMany({
    where: { workspaceId },
    include: {
      creator: { select: PERSON },
      _count: { select: { tasks: true, participants: true, runs: true } },
      // Identity and a label only. The list must not disclose more about people
      // than the viewer could already see, and filtering needs neither role,
      // joinedAt, email nor avatar.
      participants: {
        select: { userId: true, user: { select: { name: true } } },
      },
      runs: {
        orderBy: { scheduledAt: "desc" },
        take: 1,
        select: { status: true, completedAt: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const result = routines.map((r) => ({
    ...r,
    taskCount: r._count.tasks,
    participantCount: r._count.participants,
    // Flattened so the client filters on a plain id, and so the nested user
    // object never reaches the wire.
    participants: r.participants.map((p) => ({
      userId: p.userId,
      name: p.user?.name ?? null,
    })),
    lastRun: r.runs[0] ?? null,
    runs: undefined,
  }));

  return { data: result };
}

export async function getRoutine(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
): Promise<ServiceResult<unknown>> {
  const routine = await prisma.routine.findUnique({
    where: { id: routineId },
    include: routineInclude,
  });
  if (!routine) return { error: "NOT_FOUND", message: "Routine not found" };

  const member = await verifyWorkspaceMember(prisma, routine.workspaceId, userId);
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };

  // Map dependents to flat dependencies array for frontend
  const mapped = {
    ...routine,
    tasks: routine.tasks.map((t) => ({
      ...t,
      dependencies: (t.dependents ?? []).map((d: { dependsOnId: string }) => d.dependsOnId),
      dependents: undefined,
    })),
  };

  return { data: mapped };
}

export async function createRoutine(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: CreateRoutineInput,
): Promise<ServiceResult<unknown>> {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN", message: "Not a member of this workspace" };

  for (const t of data.tasks ?? []) {
    if (!(await assertAssigneeMember(prisma, workspaceId, t.assigneeId))) {
      return { error: "NOT_FOUND", message: "User not found" };
    }
  }

  const routine = await prisma.routine.create({
    data: {
      workspaceId,
      creatorId: userId,
      name: data.name,
      description: data.description,
      frequency: data.frequency,
      interval: data.interval,
      daysOfWeek: data.daysOfWeek ?? [],
      dayOfMonth: data.dayOfMonth,
      monthOfYear: data.monthOfYear,
      priority: data.priority,
      startDate: new Date(data.startDate),
      endDate: data.endDate ? new Date(data.endDate) : null,
      timezone: data.timezone,
      runHour: data.runHour ?? null,
      runMinute: data.runMinute ?? null,
      color: data.color,
      nextRunAt: applyTimeOfDay(new Date(data.startDate), data.runHour, data.runMinute),
      tasks: data.tasks
        ? {
            create: data.tasks.map((t, i) => ({
              title: t.title,
              description: t.description,
              assigneeId: t.assigneeId,
              sortOrder: i,
            })),
          }
        : undefined,
      participants: {
        create: { userId, role: "OWNER" },
      },
    },
    include: routineInclude,
  });

  return { data: routine };
}

export async function updateRoutine(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
  data: UpdateRoutineInput,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  if (data.ownerId !== undefined && data.ownerId !== access.creatorId) {
    if (!(await isActiveWorkspaceMember(prisma, access.workspaceId, data.ownerId))) return { error: "NOT_FOUND", message: "User not found" };
    if (!(await hasCapability(prisma, data.ownerId, access.workspaceId, "view_routines"))) {
      return { error: "FORBIDDEN", message: "The role of this person does not show routines, so they cannot be given one." };
    }
  }

  // Recompute the display-only nextRunAt when any scheduling field that feeds
  // it changes, merging incoming values with the routine's current ones.
  let nextRunAt: Date | undefined;
  if (data.startDate !== undefined || data.runHour !== undefined || data.runMinute !== undefined) {
    const cur = await prisma.routine.findUnique({
      where: { id: routineId },
      select: { startDate: true, runHour: true, runMinute: true },
    });
    const startDate = data.startDate !== undefined ? new Date(data.startDate) : cur?.startDate ?? new Date();
    const runHour = data.runHour !== undefined ? data.runHour : cur?.runHour ?? null;
    const runMinute = data.runMinute !== undefined ? data.runMinute : cur?.runMinute ?? null;
    nextRunAt = applyTimeOfDay(startDate, runHour, runMinute);
  }

  const routine = await prisma.routine.update({
    where: { id: routineId },
    data: {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.frequency !== undefined && { frequency: data.frequency }),
      ...(data.interval !== undefined && { interval: data.interval }),
      ...(data.daysOfWeek !== undefined && { daysOfWeek: data.daysOfWeek }),
      ...(data.dayOfMonth !== undefined && { dayOfMonth: data.dayOfMonth }),
      ...(data.monthOfYear !== undefined && { monthOfYear: data.monthOfYear }),
      ...(data.priority !== undefined && { priority: data.priority }),
      ...(data.isActive !== undefined && { isActive: data.isActive }),
      ...(data.startDate !== undefined && { startDate: new Date(data.startDate) }),
      ...(data.endDate !== undefined && { endDate: data.endDate ? new Date(data.endDate) : null }),
      ...(data.timezone !== undefined && { timezone: data.timezone }),
      ...(data.runHour !== undefined && { runHour: data.runHour }),
      ...(data.runMinute !== undefined && { runMinute: data.runMinute }),
      ...(data.color !== undefined && { color: data.color }),
      ...(data.ownerId !== undefined && { creatorId: data.ownerId }),
      ...(nextRunAt !== undefined && { nextRunAt }),
    },
    include: routineInclude,
  });

  return { data: routine };
}

export async function deleteRoutine(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  if (!(await managesRoutine(prisma, access, userId))) {
    return { error: "FORBIDDEN", message: "Your role does not let you delete this routine" };
  }

  await prisma.routine.delete({ where: { id: routineId } });
  return { data: { deleted: true } };
}

// ─── Tasks ────────────────────────────────────────────────────

export async function addTask(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
  data: CreateRoutineTaskInput,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  if (!(await assertAssigneeMember(prisma, access.workspaceId, data.assigneeId))) {
    return { error: "NOT_FOUND", message: "User not found" };
  }

  const maxSort = await prisma.routineTask.aggregate({
    where: { routineId },
    _max: { sortOrder: true },
  });

  const task = await prisma.routineTask.create({
    data: {
      routineId,
      title: data.title,
      description: data.description,
      assigneeId: data.assigneeId,
      sortOrder: data.sortOrder ?? (maxSort._max.sortOrder ?? 0) + 1,
      ...(data.taskType !== undefined && { taskType: data.taskType }),
      ...(data.config !== undefined && { config: data.config as Prisma.InputJsonValue }),
      ...(data.isActive !== undefined && { isActive: data.isActive }),
      ...(data.requiredWhen !== undefined && {
        requiredWhen: (data.requiredWhen ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      }),
    },
    include: {
      assignee: { select: PERSON },
    },
  });

  return { data: task };
}

export async function updateTask(
  prisma: PrismaClient,
  routineId: string,
  taskId: string,
  userId: string,
  data: UpdateRoutineTaskInput,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  const existing = await prisma.routineTask.findFirst({
    where: { id: taskId, routineId },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Task not found in this routine" };

  if (!(await assertAssigneeMember(prisma, access.workspaceId, data.assigneeId))) {
    return { error: "NOT_FOUND", message: "User not found" };
  }

  const task = await prisma.routineTask.update({
    where: { id: taskId },
    data: {
      ...(data.title !== undefined && { title: data.title }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.assigneeId !== undefined && { assigneeId: data.assigneeId }),
      ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
      ...(data.taskType !== undefined && { taskType: data.taskType }),
      ...(data.config !== undefined && { config: data.config as Prisma.InputJsonValue }),
      ...(data.isActive !== undefined && { isActive: data.isActive }),
      ...(data.requiredWhen !== undefined && {
        requiredWhen: (data.requiredWhen ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      }),
    },
    include: {
      assignee: { select: PERSON },
    },
  });

  return { data: task };
}

export async function deleteTask(
  prisma: PrismaClient,
  routineId: string,
  taskId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  const existing = await prisma.routineTask.findFirst({
    where: { id: taskId, routineId },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Task not found in this routine" };

  await prisma.routineTask.delete({ where: { id: taskId } });
  return { data: { deleted: true } };
}

// ─── Participants ─────────────────────────────────────────────

export async function inviteParticipant(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
  data: InviteParticipantInput,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  // Verify target user is a workspace member
  const targetMember = await verifyWorkspaceMember(prisma, access.workspaceId, data.userId);
  if (!targetMember) return { error: "NOT_FOUND", message: "User is not a member of this workspace" };

  const existing = await prisma.routineParticipant.findUnique({
    where: { routineId_userId: { routineId, userId: data.userId } },
  });
  if (existing) return { error: "CONFLICT", message: "User is already a participant" };

  const participant = await prisma.routineParticipant.create({
    data: {
      routineId,
      userId: data.userId,
      role: data.role,
    },
    include: {
      user: { select: PERSON },
    },
  });

  return { data: participant };
}

export async function removeParticipant(
  prisma: PrismaClient,
  routineId: string,
  participantId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  const participant = await prisma.routineParticipant.findFirst({
    where: { id: participantId, routineId },
  });
  if (!participant) return { error: "NOT_FOUND", message: "Participant not found" };

  // Can't remove the last OWNER
  if (participant.role === "OWNER") {
    const ownerCount = await prisma.routineParticipant.count({
      where: { routineId, role: "OWNER" },
    });
    if (ownerCount <= 1) return { error: "FORBIDDEN", message: "Cannot remove the last owner" };
  }

  await prisma.routineParticipant.delete({ where: { id: participantId } });
  return { data: { deleted: true } };
}

// ─── Runs ─────────────────────────────────────────────────────

/**
 * Mark overdue runs as MISSED. Called before creating a new run
 * and can be called periodically (e.g., via cron/worker).
 */
export async function markMissedRuns(
  prisma: PrismaClient,
  routineId: string,
): Promise<number> {
  const now = new Date();
  const result = await prisma.routineRun.updateMany({
    where: {
      routineId,
      status: { in: ["PENDING", "IN_PROGRESS"] },
      dueBy: { lt: now },
    },
    data: {
      status: "MISSED",
      missedAt: now,
    },
  });
  return result.count;
}

export async function createRun(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  // Only include active steps in the new run. Inactive steps are skipped
  // entirely so the routine can complete without them.
  const tasks = await prisma.routineTask.findMany({
    where: { routineId, isActive: true },
    orderBy: { sortOrder: "asc" },
  });

  if (tasks.length === 0) return { error: "VALIDATION", message: "Routine has no active tasks" };

  // Mark any previous pending/in-progress runs as missed before creating new one
  await markMissedRuns(prisma, routineId);

  // Calculate dueBy based on frequency
  const routine = await prisma.routine.findUnique({
    where: { id: routineId },
    select: { frequency: true, interval: true },
  });
  const now = new Date();
  const dueBy = new Date(now);
  if (routine) {
    const freq = routine.frequency;
    const interval = routine.interval;
    if (freq === "MINUTELY") dueBy.setMinutes(dueBy.getMinutes() + interval);
    else if (freq === "HOURLY") dueBy.setHours(dueBy.getHours() + interval);
    else if (freq === "DAILY") dueBy.setDate(dueBy.getDate() + interval);
    else if (freq === "WEEKLY" || freq === "BIWEEKLY") dueBy.setDate(dueBy.getDate() + 7 * interval);
    else if (freq === "MONTHLY") dueBy.setMonth(dueBy.getMonth() + interval);
    else if (freq === "QUARTERLY") dueBy.setMonth(dueBy.getMonth() + 3 * interval);
    else if (freq === "YEARLY") dueBy.setFullYear(dueBy.getFullYear() + interval);
    else dueBy.setDate(dueBy.getDate() + 1); // fallback: 1 day
  }

  const run = await prisma.routineRun.create({
    data: {
      routineId,
      scheduledAt: now,
      dueBy,
      status: "IN_PROGRESS",
      startedAt: now,
      runTasks: {
        create: tasks.map((t) => ({
          routineTaskId: t.id,
        })),
      },
    },
    include: {
      runTasks: {
        include: {
          routineTask: { select: { title: true } },
          completedBy: { select: { id: true, name: true } },
        },
      },
    },
  });

  // Flatten for DTO
  const result = {
    ...run,
    runTasks: run.runTasks.map((rt) => ({
      ...rt,
      title: rt.routineTask.title,
      routineTask: undefined,
    })),
    progress: { total: run.runTasks.length, completed: 0 },
  };

  return { data: result };
}

export async function listRuns(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
  limit = 20,
): Promise<ServiceResult<unknown[]>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  // Reconcile every active run on this routine — auto-skip conditional steps
  // whose source has already completed with a non-matching outcome but were
  // never marked auto_skipped (e.g. completed before the auto-skip code
  // shipped). Idempotent: re-runs do nothing on already-reconciled runs.
  await reconcileRoutineConditionals(prisma, routineId);

  const runs = await prisma.routineRun.findMany({
    where: { routineId, deletedAt: null },
    include: {
      runTasks: {
        include: {
          routineTask: { select: { title: true, taskType: true, config: true } },
          completedBy: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: { scheduledAt: "desc" },
    take: limit,
  });

  const result = runs.map((run) => ({
    ...run,
    runTasks: run.runTasks.map((rt) => ({
      ...rt,
      title: rt.routineTask.title,
      taskType: rt.routineTask.taskType,
      taskConfig: rt.routineTask.config,
      routineTask: undefined,
    })),
    progress: {
      total: run.runTasks.length,
      completed: run.runTasks.filter((rt) => rt.isCompleted).length,
    },
  }));

  return { data: result };
}

export async function toggleRunTask(
  prisma: PrismaClient,
  routineId: string,
  runId: string,
  runTaskId: string,
  userId: string,
  input: CompleteRoutineTaskInput,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  const runTask = await prisma.routineRunTask.findFirst({
    where: { id: runTaskId, runId },
    include: {
      routineTask: {
        select: { id: true, assigneeId: true },
      },
    },
  });
  if (!runTask) return { error: "NOT_FOUND", message: "Run task not found" };

  const { completed, completionData, completionStatus } = input;

  if (completed) {
    // Check assignee restriction
    if (runTask.routineTask.assigneeId && runTask.routineTask.assigneeId !== userId) {
      if (!(await managesRoutine(prisma, access, userId))) {
        return { error: "FORBIDDEN", message: "Only the assigned person, or somebody who manages this routine, can complete this task" };
      }
    }

    // Check prerequisites are met
    const prerequisites = await prisma.routineTaskDependency.findMany({
      where: { taskId: runTask.routineTaskId },
      select: { dependsOnId: true },
    });

    if (prerequisites.length > 0) {
      const prereqTaskIds = prerequisites.map((p) => p.dependsOnId);
      const prereqRunTasks = await prisma.routineRunTask.findMany({
        where: {
          runId,
          routineTaskId: { in: prereqTaskIds },
        },
      });
      const allPrereqsDone = prereqRunTasks.length === prereqTaskIds.length &&
        prereqRunTasks.every((rt) => rt.isCompleted);
      if (!allPrereqsDone) {
        return { error: "VALIDATION", message: "Not all prerequisite tasks are completed" };
      }
    }
  }

  const updated = await prisma.routineRunTask.update({
    where: { id: runTaskId },
    data: {
      isCompleted: completed,
      completedAt: completed ? new Date() : null,
      completedById: completed ? userId : null,
      completionData: completed
        ? (completionData as Prisma.InputJsonValue ?? Prisma.JsonNull)
        : Prisma.JsonNull,
      completionStatus: completed ? (completionStatus ?? null) : null,
    },
  });

  // Auto-skip downstream conditional run-tasks whose `requiredWhen` rule does
  // NOT match this just-completed source step. Example: step A (approval) gets
  // rejected → any step B conditional on `A === approved` is auto-skipped so
  // the run can complete without it. Approved-on-approval steps are left
  // alone and become required as usual.
  if (completed) {
    await autoSkipConditionalDownstream(prisma, {
      runId,
      sourceRoutineTaskId: runTask.routineTaskId,
      sourceCompletionStatus: completionStatus ?? null,
      sourceCompletionData: (completionData ?? null) as Record<string, unknown> | null,
      actorId: userId,
    });
  }

  // Check if all tasks in the run are completed (count query instead of fetching all)
  const incompleteCount = completed
    ? await prisma.routineRunTask.count({ where: { runId, isCompleted: false, id: { not: runTaskId } } })
    : 1; // if uncompleting, definitely not all done

  await prisma.routineRun.update({
    where: { id: runId },
    data: {
      status: incompleteCount === 0 ? "COMPLETED" : "IN_PROGRESS",
      completedAt: incompleteCount === 0 ? new Date() : null,
    },
  });

  // After completing: notify assignees of newly unblocked tasks (batched — 4 queries max instead of 3×N)
  if (completed) {
    const dependentLinks = await prisma.routineTaskDependency.findMany({
      where: { dependsOnId: runTask.routineTaskId },
      select: { taskId: true },
    });

    if (dependentLinks.length > 0) {
      const depTaskIds = dependentLinks.map((l) => l.taskId);

      // Batch: get all prerequisites for all dependent tasks (1 query)
      const allPrereqLinks = await prisma.routineTaskDependency.findMany({
        where: { taskId: { in: depTaskIds } },
        select: { taskId: true, dependsOnId: true },
      });

      // Batch: get all prerequisite run task statuses (1 query)
      const allPrereqIds = [...new Set(allPrereqLinks.map((p) => p.dependsOnId))];
      const prereqRunStatuses = await prisma.routineRunTask.findMany({
        where: { runId, routineTaskId: { in: allPrereqIds } },
        select: { routineTaskId: true, isCompleted: true },
      });
      const completedSet = new Set(prereqRunStatuses.filter((r) => r.isCompleted).map((r) => r.routineTaskId));

      // Batch: get dependent task details (1 query)
      const depTasks = await prisma.routineTask.findMany({
        where: { id: { in: depTaskIds } },
        select: { id: true, title: true, assigneeId: true },
      });
      const depTaskMap = new Map(depTasks.map((t) => [t.id, t]));

      // Check and notify — no DB queries in this loop
      for (const link of dependentLinks) {
        const taskPrereqs = allPrereqLinks.filter((p) => p.taskId === link.taskId);
        const allMet = taskPrereqs.length > 0 && taskPrereqs.every((p) => completedSet.has(p.dependsOnId));

        if (allMet) {
          const depTask = depTaskMap.get(link.taskId);
          if (depTask?.assigneeId && depTask.assigneeId !== userId) {
            await createNotification(prisma, {
              userIds: [depTask.assigneeId],
              type: "routine_task_ready",
              title: "Task ready for action",
              body: `Task "${depTask.title}" is now unblocked and ready for you.`,
              data: { routineId, runId, routineTaskId: depTask.id },
              about: { workspaceId: access.workspaceId },
            });
          }
        }
      }
    }
  }

  return { data: updated };
}

export async function skipRun(
  prisma: PrismaClient,
  routineId: string,
  runId: string,
  userId: string,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  const run = await prisma.routineRun.findFirst({
    where: { id: runId, routineId, deletedAt: null },
  });
  if (!run) return { error: "NOT_FOUND", message: "Run not found" };

  const updated = await prisma.routineRun.update({
    where: { id: runId },
    data: { status: "SKIPPED", completedAt: new Date() },
  });

  return { data: updated };
}

// ─── Metrics ─────────────────────────────────────────────────

export async function getRoutineMetrics(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
  taskId?: string,
  range?: string,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  // Calculate date range
  const now = new Date();
  const startDate = new Date(now);
  if (range === "7d") startDate.setDate(startDate.getDate() - 7);
  else if (range === "90d") startDate.setDate(startDate.getDate() - 90);
  else startDate.setDate(startDate.getDate() - 30); // default 30d

  // Get routine tasks (include createdAt so we can scope metrics to runs after task creation)
  const tasks = await prisma.routineTask.findMany({
    where: { routineId, ...(taskId ? { id: taskId } : {}) },
    select: { id: true, title: true, taskType: true, config: true, createdAt: true },
  });

  // Mark any overdue runs as missed before computing metrics
  await markMissedRuns(prisma, routineId);

  // Get all runs in range (include status to separate missed, exclude deleted)
  const runs = await prisma.routineRun.findMany({
    where: { routineId, scheduledAt: { gte: startDate }, deletedAt: null },
    select: { id: true, scheduledAt: true, status: true },
    orderBy: { scheduledAt: "asc" },
  });
  const runIds = runs.map((r) => r.id);
  const missedRunIds = new Set(runs.filter((r) => r.status === "MISSED").map((r) => r.id));
  const submittedRuns = runs.filter((r) => r.status !== "MISSED");

  // Get all run tasks for these runs
  const runTasks = await prisma.routineRunTask.findMany({
    where: { runId: { in: runIds }, ...(taskId ? { routineTaskId: taskId } : {}) },
    select: {
      routineTaskId: true,
      runId: true,
      isCompleted: true,
      completionData: true,
      completionStatus: true,
      completedAt: true,
    },
  });

  // Aggregate per task (scope to runs after task creation + exclude missed)
  const result = tasks.map((task) => {
    // Only count runs that happened at or after this task was created
    const eligibleRunIds = new Set(
      runs.filter((r) => r.scheduledAt >= task.createdAt).map((r) => r.id),
    );
    const eligibleRunCount = eligibleRunIds.size;
    const eligibleSubmittedRuns = runs.filter(
      (r) => eligibleRunIds.has(r.id) && r.status !== "MISSED",
    );

    const taskRunTasks = runTasks.filter(
      (rt) => rt.routineTaskId === task.id && eligibleRunIds.has(rt.runId),
    );
    const submittedRunTasks = taskRunTasks.filter((rt) => !missedRunIds.has(rt.runId));
    const completed = submittedRunTasks.filter((rt) => rt.isCompleted);
    const missedCount = taskRunTasks.filter((rt) => missedRunIds.has(rt.runId)).length;

    // Status breakdown
    const statusBreakdown: Record<string, number> = {};
    for (const rt of completed) {
      const s = rt.completionStatus ?? "completed";
      statusBreakdown[s] = (statusBreakdown[s] ?? 0) + 1;
    }

    // Extract numeric metrics from completionData
    const metrics: Record<
      string,
      {
        type: string;
        values?: number[];
        avg?: number;
        min?: number;
        max?: number;
        count?: number;
      }
    > = {};

    if (task.taskType === "DATA_COLLECTION" && task.config) {
      const fields = (task.config as Record<string, unknown>).fields as
        | Array<{ name: string; type: string }>
        | undefined;
      if (fields) {
        for (const field of fields) {
          if (field.type === "number") {
            const values = completed
              .map((rt) => {
                const data = rt.completionData as Record<string, unknown> | null;
                const val = data?.[field.name];
                return typeof val === "string"
                  ? parseFloat(val)
                  : typeof val === "number"
                    ? val
                    : NaN;
              })
              .filter((v) => !isNaN(v));

            metrics[field.name] = {
              type: "number",
              values,
              avg:
                values.length > 0
                  ? Math.round(
                      (values.reduce((s, v) => s + v, 0) / values.length) * 100,
                    ) / 100
                  : undefined,
              min: values.length > 0 ? Math.min(...values) : undefined,
              max: values.length > 0 ? Math.max(...values) : undefined,
            };
          } else {
            metrics[field.name] = {
              type: field.type,
              count: completed.filter(
                (rt) =>
                  (rt.completionData as Record<string, unknown> | null)?.[
                    field.name
                  ],
              ).length,
            };
          }
        }
      }
    }

    // Timeline (only eligible runs + missed status)
    const timeline = runs
      .filter((run) => eligibleRunIds.has(run.id))
      .map((run) => {
      const isMissed = missedRunIds.has(run.id);
      const rt = taskRunTasks.find((t) => t.runId === run.id);
      return {
        runId: run.id,
        date: run.scheduledAt.toISOString(),
        status: isMissed
          ? "missed"
          : rt?.isCompleted
            ? (rt.completionStatus ?? "completed")
            : "pending",
        data: rt?.isCompleted ? rt.completionData : null,
      };
    });

    return {
      taskId: task.id,
      taskTitle: task.title,
      taskType: task.taskType,
      taskCreatedAt: task.createdAt.toISOString(),
      runCount: eligibleRunCount,
      submittedCount: eligibleSubmittedRuns.length,
      missedCount,
      completionRate:
        eligibleSubmittedRuns.length > 0
          ? Math.round((completed.length / eligibleSubmittedRuns.length) * 100)
          : 0,
      missedRate:
        eligibleRunCount > 0
          ? Math.round((missedCount / eligibleRunCount) * 100)
          : 0,
      statusBreakdown,
      metrics,
      timeline,
    };
  });

  return { data: { tasks: result } };
}

// ─── Dependencies ────────────────────────────────────────────

export async function addDependency(
  prisma: PrismaClient,
  routineId: string,
  taskId: string,
  dependsOnId: string,
  userId: string,
): Promise<ServiceResult<unknown>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  if (taskId === dependsOnId) {
    return { error: "VALIDATION", message: "A task cannot depend on itself" };
  }

  // Verify both tasks belong to this routine
  const [task, prerequisite] = await Promise.all([
    prisma.routineTask.findFirst({ where: { id: taskId, routineId } }),
    prisma.routineTask.findFirst({ where: { id: dependsOnId, routineId } }),
  ]);
  if (!task) return { error: "NOT_FOUND", message: "Task not found in this routine" };
  if (!prerequisite) return { error: "NOT_FOUND", message: "Prerequisite task not found in this routine" };

  // Check for circular dependency: fetch entire graph once, then BFS in memory (1 query instead of O(V))
  const allDeps = await prisma.routineTaskDependency.findMany({
    where: { task: { routineId } },
    select: { taskId: true, dependsOnId: true },
  });
  const depMap = new Map<string, string[]>();
  for (const dep of allDeps) {
    if (!depMap.has(dep.taskId)) depMap.set(dep.taskId, []);
    depMap.get(dep.taskId)!.push(dep.dependsOnId);
  }

  const visited = new Set<string>();
  const queue = [dependsOnId];
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (current === taskId) {
      return { error: "VALIDATION", message: "Adding this dependency would create a circular reference" };
    }
    if (visited.has(current)) continue;
    visited.add(current);
    const prereqs = depMap.get(current) ?? [];
    queue.push(...prereqs);
  }

  const dependency = await prisma.routineTaskDependency.create({
    data: { taskId, dependsOnId },
  });

  return { data: dependency };
}

export async function reorderTasks(
  prisma: PrismaClient,
  routineId: string,
  userId: string,
  items: Array<{ id: string; parentId: string | null }>,
): Promise<ServiceResult<{ reordered: true }>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  // Verify all items belong to this routine
  const existing = await prisma.routineTask.findMany({
    where: { routineId },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((t) => t.id));
  if (items.length !== existingIds.size || !items.every((it) => existingIds.has(it.id))) {
    return { error: "VALIDATION", message: "items must match exactly the tasks of this routine" };
  }
  // All parentIds must either be null or reference a task in this routine
  for (const it of items) {
    if (it.parentId !== null && !existingIds.has(it.parentId)) {
      return { error: "VALIDATION", message: "parentId must reference a task in this routine" };
    }
    if (it.parentId === it.id) {
      return { error: "VALIDATION", message: "A task cannot be its own parent" };
    }
  }

  await prisma.$transaction(async (tx) => {
    // Update parentId and sortOrder for each task
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      await tx.routineTask.update({
        where: { id: it.id },
        data: { sortOrder: i, parentId: it.parentId },
      });
    }

    // Delete all existing dependencies for tasks in this routine
    await tx.routineTaskDependency.deleteMany({
      where: { task: { routineId } },
    });

    // Rebuild dependencies based on hierarchy:
    // - Each child depends on its parent
    // - Siblings at the same level depend on the previous sibling at that level
    const deps: Array<{ taskId: string; dependsOnId: string }> = [];
    // Group by parentId, preserving the order in items
    const byParent = new Map<string | null, string[]>();
    for (const it of items) {
      const key = it.parentId;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(it.id);
    }

    for (const [parentId, siblings] of byParent.entries()) {
      for (let i = 0; i < siblings.length; i++) {
        const taskId = siblings[i]!;
        if (i === 0) {
          // First sibling — depends on parent (if any)
          if (parentId) {
            deps.push({ taskId, dependsOnId: parentId });
          }
        } else {
          // Subsequent sibling — depends on previous sibling at same level
          deps.push({ taskId, dependsOnId: siblings[i - 1]! });
        }
      }
    }

    if (deps.length > 0) {
      await tx.routineTaskDependency.createMany({ data: deps });
    }
  });

  return { data: { reordered: true } };
}

export async function removeDependency(
  prisma: PrismaClient,
  routineId: string,
  taskId: string,
  dependsOnId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Routine not found or access denied" };

  // Both tasks must belong to the URL routine — the (taskId, dependsOnId)
  // composite alone can name another workspace's edge. Same messages as
  // addDependency so a probe cannot distinguish the cases.
  const [task, prerequisite] = await Promise.all([
    prisma.routineTask.findFirst({ where: { id: taskId, routineId } }),
    prisma.routineTask.findFirst({ where: { id: dependsOnId, routineId } }),
  ]);
  if (!task) return { error: "NOT_FOUND", message: "Task not found in this routine" };
  if (!prerequisite) return { error: "NOT_FOUND", message: "Prerequisite task not found in this routine" };

  const dependency = await prisma.routineTaskDependency.findUnique({
    where: { taskId_dependsOnId: { taskId, dependsOnId } },
  });
  if (!dependency) return { error: "NOT_FOUND", message: "Dependency not found" };

  await prisma.routineTaskDependency.delete({
    where: { id: dependency.id },
  });

  return { data: { deleted: true } };
}

// Feature #7 — delete a single run step (RoutineRunTask) on its own, without
// touching the rest of the run. A hard delete; the @@unique([runId,
// routineTaskId]) lets the same step be re-added later if the run is re-seeded.
export async function deleteRunTask(
  prisma: PrismaClient,
  routineId: string,
  runId: string,
  runTaskId: string,
  userId: string,
) {
  const access = await verifyRoutineAccess(prisma, routineId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Routine not found" };

  const runTask = await prisma.routineRunTask.findUnique({
    where: { id: runTaskId },
    select: { id: true, runId: true, run: { select: { routineId: true, deletedAt: true } } },
  });
  if (!runTask || runTask.runId !== runId || runTask.run.routineId !== routineId || runTask.run.deletedAt) {
    return { error: "NOT_FOUND" as const, message: "Run step not found" };
  }

  await prisma.routineRunTask.delete({ where: { id: runTaskId } });
  return { data: { deleted: true, runTaskId } };
}

// ─── workspace-guard helpers (spec 078 §2) ──────────────────────────────────

/**
 * :routineId → Routine (direct workspaceId; deletedAt). Used by the run-route
 * workspaceGuard.
 */
export const resolveRoutine: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.routine.findUnique({
    where: { id },
    select: { workspaceId: true, creatorId: true, deletedAt: true },
  });
  return row && row.deletedAt === null ? { workspaceId: row.workspaceId, ownerId: row.creatorId } : null;
};

/**
 * Belongs-check for the run routes (contract §2 item 4): a :runId in the URL
 * must name a run of the :routineId, and a :runTaskId must name a step of
 * that :runId. Routes without the extra params pass trivially.
 */
export const runBelongsToRoutine: BelongsFn = async (prisma, _scope, params) => {
  if (params.runId && params.routineId) {
    const run = await prisma.routineRun.findUnique({
      where: { id: params.runId },
      select: { routineId: true },
    });
    if (run?.routineId !== params.routineId) return false;
  }
  if (params.runTaskId && params.runId) {
    const runTask = await prisma.routineRunTask.findUnique({
      where: { id: params.runTaskId },
      select: { runId: true },
    });
    if (runTask?.runId !== params.runId) return false;
  }
  return true;
};
