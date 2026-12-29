import type { Prisma, PrismaClient } from "@prisma/client";
import {
  mayWork,
  type DashboardSummaryDTO,
  type DashboardTaskDTO,
  type ProjectInsightDTO,
  type AtRiskProcessDTO,
  type TaskListFilters,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import { canOpen, getProjectAccess, getProjectAccessAndPerson, projectWhere, taskWhere, type ProjectAccess } from "./project-access/index.js";
import { hasCapability } from "./permission-resolver.service.js";
import { nameOfRun, RUN_NAME_TEMPLATE } from "./form-process/run-projects.js";

// SLA tier the dashboard widget paints rows by. Mirrors the status-page banner
// thresholds — 80% approaching, 100% overdue, 150%+ breached.
function elapsedToUrgency(elapsedPct: number): "approaching" | "overdue" | "breached" {
  if (elapsedPct >= 150) return "breached";
  if (elapsedPct >= 100) return "overdue";
  return "approaching";
}

/**
 * List process instances at >= 80% of their SLA window or already SLA_BREACHED,
 * in the workspaces where the person may view processes, and elsewhere those with a
 * step of their own. Used by the workspace home page widget. Always returns an array (empty when nothing is at risk).
 *
 * Excludes COMPLETED / CANCELLED so the widget doesn't bloat with finished work
 * that happened to breach before completion. SLA_BREACHED instances stay until
 * they're explicitly cancelled or completed.
 */
export async function listAtRiskProcesses(
  prisma: PrismaClient,
  userId: string,
  accesses: readonly ProjectAccess[],
  limit = 25,
): Promise<AtRiskProcessDTO[]> {
  if (accesses.length === 0) return [];
  const workspaceIds = accesses.map((access) => access.workspaceId);
  const mayView = await Promise.all(workspaceIds.map((id) => hasCapability(prisma, userId, id, "view_processes")));
  const candidates = await prisma.formProcessInstance.findMany({
    where: {
      OR: [
        { workspaceId: { in: workspaceIds.filter((_, i) => mayView[i]) } },
        { workspaceId: { in: workspaceIds }, activeAssigneeIds: { has: userId } },
      ],
      status: { in: ["ACTIVE", "SLA_BREACHED"] },
      slaDeadline: { not: null },
    },
    include: {
      template: { select: RUN_NAME_TEMPLATE },
      workspace: { select: { slug: true } },
      masterRecord: { select: { sourceEntityName: true } },
    },
    orderBy: [{ slaBreachedAt: "asc" }, { triggeredAt: "asc" }],
    take: 200, // cap the in-memory filter set
  });

  const now = Date.now();
  const atRisk: AtRiskProcessDTO[] = [];
  for (const inst of candidates) {
    const total = inst.slaDeadline!.getTime() - inst.triggeredAt.getTime();
    if (total <= 0) continue;
    const elapsedPct = ((now - inst.triggeredAt.getTime()) / total) * 100;
    if (elapsedPct < 80 && !inst.slaBreachedAt) continue;

    const nodeStates = (inst.nodeStates as { ref: string; status: string; assigneeId?: string | null }[]) ?? [];
    // Resolve node labels + assignee names for the active blockers.
    const activeStates = nodeStates.filter(s => s.status === "active" && s.assigneeId);
    const tplNodes = (await prisma.formProcessTemplate.findUnique({
      where: { id: inst.templateId },
      select: { nodes: true },
    }))?.nodes as { ref: string; label: string }[] | undefined ?? [];
    const assigneeIds = activeStates.map(s => s.assigneeId!).filter(Boolean);
    const assigneeUsers = assigneeIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, name: true } })
      : [];
    const userById = new Map(assigneeUsers.map(u => [u.id, u]));
    const blockingAssignees = activeStates.map(s => ({
      userId: s.assigneeId!,
      name: userById.get(s.assigneeId!)?.name ?? null,
      nodeLabel: tplNodes.find(n => n.ref === s.ref)?.label ?? s.ref,
    }));

    atRisk.push({
      instanceId: inst.id,
      templateId: inst.templateId,
      templateName: inst.template.name,
      instanceName: nameOfRun(accesses, inst, inst.template.name),
      workspaceSlug: inst.workspace.slug ?? "app",
      status: inst.status,
      triggeredAt: inst.triggeredAt.toISOString(),
      slaDeadline: inst.slaDeadline?.toISOString() ?? null,
      slaBreachedAt: inst.slaBreachedAt?.toISOString() ?? null,
      elapsedPct: Math.round(elapsedPct),
      urgency: elapsedToUrgency(elapsedPct),
      blockingAssignees,
    });
  }
  // Worst-first ordering: breached → overdue → approaching, then highest pct.
  atRisk.sort((a, b) => b.elapsedPct - a.elapsedPct);
  return atRisk.slice(0, limit);
}

// ─── Helpers ──────────────────────────────────────────────────

function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function endOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

function startOfWeek(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
}

type TaskWithRelations = {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: Date | null;
  projectId: string;
  workspaceId: string;
  project: { name: string; color: string | null; workspace: { name: string; slug: string } };
};

function toTaskDTO(accesses: ProjectAccess[], task: TaskWithRelations): DashboardTaskDTO {
  const open = accesses.some((access) => access.workspaceId === task.workspaceId && canOpen(access, { projectId: task.projectId }));
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate?.toISOString() ?? "",
    projectId: task.projectId,
    projectName: task.project.name,
    // A closed project has a name beside an assigned task, and nothing else.
    projectColor: open ? task.project.color : null,
    workspaceId: task.workspaceId,
    workspaceName: task.project.workspace.name,
    workspaceSlug: task.project.workspace.slug,
  };
}

/** What the person sees in each workspace. */
async function accessOf(prisma: PrismaClient, userId: string, workspaceIds: string[]): Promise<ProjectAccess[]> {
  return Promise.all(workspaceIds.map((workspaceId) => getProjectAccess(prisma, userId, workspaceId)));
}

/** The person's own tasks, also those assigned to them in a closed project (spec 086). */
function ownTasks(accesses: ProjectAccess[], userId: string, ...and: Prisma.TaskWhereInput[]): Prisma.TaskWhereInput {
  return { OR: accesses.map((access) => taskWhere(access, { assigned: true }, { assigneeId: userId, deletedAt: null }, ...and)) };
}

function projectsIn(accesses: ProjectAccess[], ...and: Prisma.ProjectWhereInput[]): Prisma.ProjectWhereInput {
  return { OR: accesses.map((access) => projectWhere(access, ...and)) };
}

// ─── getDashboardSummary ──────────────────────────────────────

export async function getDashboardSummary(
  prisma: PrismaClient,
  userId: string,
  scopeWorkspaceId?: string,
): Promise<ServiceResult<DashboardSummaryDTO>> {
  // Get all workspace IDs user belongs to
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    select: { workspaceId: true },
  });
  const allWorkspaceIds = memberships.map((m) => m.workspaceId);

  // If scoped to a single workspace, verify membership and narrow
  if (scopeWorkspaceId && !allWorkspaceIds.includes(scopeWorkspaceId)) {
    return { error: "FORBIDDEN", message: "Not a member of this workspace" };
  }
  const workspaceIds = scopeWorkspaceId ? [scopeWorkspaceId] : allWorkspaceIds;

  if (workspaceIds.length === 0) {
    return {
      data: {
        tasks: { overdue: [], dueToday: [], upcoming: [], counts: { overdue: 0, dueToday: 0, upcoming: 0 } },
        insights: { tasksCompletedThisWeek: 0, tasksCompletedLastWeek: 0, tasksCreatedThisWeek: 0, activeRoutinesCount: 0, routineCompletionRate: 0 },
        workspaces: [],
        routines: [],
        projectInsights: [],
        atRiskProcesses: [],
      },
    };
  }

  const seen = await Promise.all(workspaceIds.map((id) => getProjectAccessAndPerson(prisma, userId, id, "create_tasks")));
  const accesses = seen.map(({ access }) => access);
  const mayCreateIn = new Set(
    seen.flatMap(({ access, person }) => (person !== null && mayWork(person, "create_tasks", []) ? [access.workspaceId] : [])),
  );

  const now = new Date();
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);
  const weekFromNow = new Date(now);
  weekFromNow.setDate(weekFromNow.getDate() + 7);
  const thisWeekStart = startOfWeek(now);
  const lastWeekStart = new Date(thisWeekStart);
  lastWeekStart.setDate(lastWeekStart.getDate() - 7);

  const taskInclude = {
    project: {
      select: {
        name: true,
        color: true,
        workspace: { select: { name: true, slug: true } },
      },
    },
  } as const;

  const mine = (...and: Prisma.TaskWhereInput[]) => ownTasks(accesses, userId, ...and);
  const due = (dueDate: Prisma.DateTimeNullableFilter) => mine({ status: { notIn: ["done", "cancelled"] }, dueDate });
  const overdue = due({ lt: todayStart });
  const dueToday = due({ gte: todayStart, lte: todayEnd });
  const upcoming = due({ gt: todayEnd, lte: weekFromNow });

  // Parallel queries
  const [
    overdueTasks,
    todayTasks,
    upcomingTasks,
    overdueCount,
    todayCount,
    upcomingCount,
    completedThisWeek,
    completedLastWeek,
    createdThisWeek,
    workspacesData,
    routinesData,
  ] = await Promise.all([
    // Overdue tasks (dueDate < today start)
    prisma.task.findMany({
      where: overdue,
      include: taskInclude,
      orderBy: [{ priority: "asc" }, { dueDate: "asc" }],
      take: 20,
    }),
    // Due today
    prisma.task.findMany({
      where: dueToday,
      include: taskInclude,
      orderBy: [{ priority: "asc" }, { dueDate: "asc" }],
      take: 10,
    }),
    // Upcoming (tomorrow to 7 days)
    prisma.task.findMany({
      where: upcoming,
      include: taskInclude,
      orderBy: [{ dueDate: "asc" }, { priority: "asc" }],
      take: 15,
    }),
    // Counts (for "View all" links)
    prisma.task.count({ where: overdue }),
    prisma.task.count({ where: dueToday }),
    prisma.task.count({ where: upcoming }),
    // Insights: completed this week
    prisma.task.count({ where: mine({ completedAt: { gte: thisWeekStart } }) }),
    // Insights: completed last week
    prisma.task.count({ where: mine({ completedAt: { gte: lastWeekStart, lt: thisWeekStart } }) }),
    // Insights: created this week
    prisma.task.count({ where: mine({ createdAt: { gte: thisWeekStart } }) }),
    // Workspaces with projects (mirrors listProjects: archived + soft-deleted hidden)
    prisma.workspace.findMany({
      where: { id: { in: workspaceIds } },
      include: {
        company: { select: { effectivePlanKey: true } },
        projects: {
          where: projectsIn(accesses, { archivedAt: null }),
          select: { id: true, slug: true, name: true, color: true },
          orderBy: { name: "asc" },
        },
        _count: { select: { members: true } },
      },
    }),
    // Active routines user participates in
    prisma.routine.findMany({
      where: {
        workspaceId: { in: workspaceIds },
        isActive: true,
        participants: { some: { userId } },
      },
      include: {
        runs: {
          where: { status: { in: ["PENDING", "IN_PROGRESS"] } },
          take: 1,
          orderBy: { scheduledAt: "desc" },
        },
      },
    }),
  ]);

  // Routine completion rate
  let routineCompletionRate = 0;
  if (routinesData.length > 0) {
    const recentRuns = await prisma.routineRun.findMany({
      where: {
        routineId: { in: routinesData.map((r) => r.id) },
        scheduledAt: { gte: thisWeekStart },
      },
      select: { status: true },
    });
    if (recentRuns.length > 0) {
      const completed = recentRuns.filter((r) => r.status === "COMPLETED").length;
      routineCompletionRate = Math.round((completed / recentRuns.length) * 100) / 100;
    }
  }

  // ─── Project Insights (batched — 4 queries total instead of 4×N) ──
  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const projectsWithStats = await prisma.project.findMany({
    where: projectsIn(accesses, { archivedAt: null, status: { not: "ARCHIVED" } }),
    select: { id: true, slug: true, name: true, color: true, workspaceId: true },
  });

  // Their projects are open: the list above asked.
  const inThem = { projectId: { in: projectsWithStats.map((p) => p.id) }, deletedAt: null };

  // Batch: status counts per project (1 query)
  const statusCountsBatch = await prisma.task.groupBy({
    by: ["projectId", "status"],
    where: { ...inThem, status: { notIn: ["cancelled"] } },
    _count: true,
  });

  // Batch: overdue counts per project (1 query)
  const overdueCountsBatch = await prisma.task.groupBy({
    by: ["projectId"],
    where: { ...inThem, dueDate: { lt: now }, status: { notIn: ["done", "cancelled"] } },
    _count: true,
  });

  // Batch: last activity per project (1 query — get max updatedAt)
  const lastActivityBatch = await prisma.task.groupBy({
    by: ["projectId"],
    where: inThem,
    _max: { updatedAt: true },
  });

  // Batch: unassigned counts per project (1 query)
  const unassignedCountsBatch = await prisma.task.groupBy({
    by: ["projectId"],
    where: { ...inThem, assigneeId: null, status: { notIn: ["cancelled"] } },
    _count: true,
  });

  // Build lookup maps
  const statusMap = new Map<string, { open: number; inProgress: number; done: number; total: number }>();
  for (const sc of statusCountsBatch) {
    const entry = statusMap.get(sc.projectId) ?? { open: 0, inProgress: 0, done: 0, total: 0 };
    entry.total += sc._count;
    if (sc.status === "todo") entry.open += sc._count;
    else if (sc.status === "in_progress" || sc.status === "in_review") entry.inProgress += sc._count;
    else if (sc.status === "done") entry.done += sc._count;
    statusMap.set(sc.projectId, entry);
  }

  const overdueMap = new Map<string, number>();
  for (const oc of overdueCountsBatch) overdueMap.set(oc.projectId, oc._count);

  const lastActivityMap = new Map<string, Date | null>();
  for (const la of lastActivityBatch) lastActivityMap.set(la.projectId, la._max.updatedAt);

  const unassignedMap = new Map<string, number>();
  for (const uc of unassignedCountsBatch) unassignedMap.set(uc.projectId, uc._count);

  const wsSlugMap = new Map<string, string>();
  for (const ws of workspacesData) wsSlugMap.set(ws.id, ws.slug);

  const projectInsights: ProjectInsightDTO[] = projectsWithStats.map((proj) => {
    const stats = statusMap.get(proj.id) ?? { open: 0, inProgress: 0, done: 0, total: 0 };
    const overdueCount = overdueMap.get(proj.id) ?? 0;
    const lastActivityAt = lastActivityMap.get(proj.id) ?? null;
    const unassignedCount = unassignedMap.get(proj.id) ?? 0;
    const isStale = lastActivityAt ? lastActivityAt < sevenDaysAgo : stats.total > 0;
    const allUnassigned = stats.total > 0 && unassignedCount === stats.total;
    const completionPercent = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;

    let health: ProjectInsightDTO["health"] = "on_track";
    if (overdueCount > 0) health = "overdue";
    else if (isStale) health = "stale";
    else if (allUnassigned) health = "at_risk";

    return {
      id: proj.id,
      slug: proj.slug,
      name: proj.name,
      color: proj.color,
      workspaceSlug: wsSlugMap.get(proj.workspaceId) ?? "",
      totalTasks: stats.total,
      openTasks: stats.open,
      inProgressTasks: stats.inProgress,
      doneTasks: stats.done,
      completionPercent,
      overdueCount,
      lastActivityAt: lastActivityAt?.toISOString() ?? null,
      isStale,
      hasUnassigned: allUnassigned,
      health,
    };
  });

  projectInsights.sort((a, b) => {
    if (a.overdueCount !== b.overdueCount) return b.overdueCount - a.overdueCount;
    return a.completionPercent - b.completionPercent;
  });

  const limitedInsights = projectInsights.slice(0, 12);

  const summary: DashboardSummaryDTO = {
    tasks: {
      overdue: overdueTasks.map((task) => toTaskDTO(accesses, task)),
      dueToday: todayTasks.map((task) => toTaskDTO(accesses, task)),
      upcoming: upcomingTasks.map((task) => toTaskDTO(accesses, task)),
      counts: { overdue: overdueCount, dueToday: todayCount, upcoming: upcomingCount },
    },
    insights: {
      tasksCompletedThisWeek: completedThisWeek,
      tasksCompletedLastWeek: completedLastWeek,
      tasksCreatedThisWeek: createdThisWeek,
      activeRoutinesCount: routinesData.length,
      routineCompletionRate,
    },
    workspaces: workspacesData.map((w) => ({
      id: w.id,
      name: w.name,
      slug: w.slug,
      plan: w.company.effectivePlanKey,
      projectCount: w.projects.length,
      memberCount: w._count.members,
      projects: w.projects,
      mayCreateTasks: mayCreateIn.has(w.id),
    })),
    routines: routinesData.map((r) => ({
      id: r.id,
      name: r.name,
      nextRunAt: r.nextRunAt?.toISOString() ?? null,
      frequency: r.frequency,
      hasActiveRun: r.runs.length > 0,
    })),
    projectInsights: limitedInsights,
    atRiskProcesses: await listAtRiskProcesses(prisma, userId, accesses),
  };

  return { data: summary };
}

// ─── getTaskList ──────────────────────────────────────────────

export async function getTaskList(
  prisma: PrismaClient,
  userId: string,
  filters: TaskListFilters,
): Promise<ServiceResult<{ tasks: DashboardTaskDTO[]; meta: { page: number; limit: number; total: number } }>> {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    select: { workspaceId: true },
  });
  const workspaceIds = memberships.map((m) => m.workspaceId);

  const now = new Date();
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);
  const weekFromNow = new Date(now);
  weekFromNow.setDate(weekFromNow.getDate() + 7);

  let dateFilter: Prisma.DateTimeNullableFilter = { not: null };
  if (filters.group === "overdue") dateFilter = { lt: todayStart };
  else if (filters.group === "today") dateFilter = { gte: todayStart, lte: todayEnd };
  else if (filters.group === "upcoming") dateFilter = { gt: todayEnd, lte: weekFromNow };

  // A workspaceId from the QUERY is honoured only while it names one of the
  // caller's ACTIVE workspaces (spec 078 R5) — a deactivated membership or a
  // foreign id falls back to the active list instead of overriding it.
  const scoped = filters.workspaceId && workspaceIds.includes(filters.workspaceId) ? [filters.workspaceId] : workspaceIds;
  const accesses = await accessOf(prisma, userId, scoped);
  const where = ownTasks(accesses, userId, {
    status: { notIn: ["done", "cancelled"] },
    dueDate: dateFilter,
    ...(filters.projectId && { projectId: filters.projectId }),
    ...(filters.priority && { priority: filters.priority }),
    ...(filters.search && { title: { contains: filters.search, mode: "insensitive" as const } }),
  });

  const [tasks, total] = await Promise.all([
    prisma.task.findMany({
      where,
      include: {
        project: {
          select: {
            name: true,
            color: true,
            workspace: { select: { name: true, slug: true } },
          },
        },
      },
      orderBy: [{ priority: "asc" }, { dueDate: "asc" }],
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    }),
    prisma.task.count({ where }),
  ]);

  return {
    data: {
      tasks: tasks.map((task) => toTaskDTO(accesses, task)),
      meta: { page: filters.page, limit: filters.limit, total },
    },
  };
}
