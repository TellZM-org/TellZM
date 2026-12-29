import type { MemberRole, Prisma, PrismaClient } from "@prisma/client";
import type {
  TeamDashboardDTO,
  TeamAnalyticsDTO,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import type { WorkspaceResolver } from "../lib/workspace-guard.js";
import { refuseWithoutRight } from "./administrators.js";
import { getProjectAccess, openTask, taskWhere, type ProjectAccess } from "./project-access/index.js";
import { getVisiblePeople, seesPerson, withoutAddress } from "./visible-people.service.js";

// ─── Helpers ──────────────────────────────────────────────────

async function verifyTeamAccess(prisma: PrismaClient, teamId: string, userId: string) {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, workspaceId: true, leadId: true },
  });
  if (!team) return null;
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: team.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return null;
  return { team, member, projects: await getProjectAccess(prisma, userId, team.workspaceId) };
}

/** A team's figures hold the projects open to the reader (spec 086), the same ones in every number. */
function tasksIn(projects: ProjectAccess, ...and: Prisma.TaskWhereInput[]): Prisma.TaskWhereInput {
  return taskWhere(projects, { assigned: false }, { deletedAt: null }, ...and);
}

/** The lead of the team and whoever manages teams. A guest changes nothing, also as a lead. */
async function mayPin(prisma: PrismaClient, { team, member }: { team: { id: string; workspaceId: string; leadId: string | null }; member: { userId: string; role: MemberRole } }): Promise<boolean> {
  const { userId } = member;
  if ((await refuseWithoutRight(prisma, { workspaceId: team.workspaceId, userId }, "manage_teams")) === null) return true;
  if (member.role === "GUEST") return false;
  if (team.leadId === userId) return true;
  return (await prisma.teamMember.count({ where: { teamId: team.id, userId, role: "LEAD" } })) > 0;
}

// ─── getTeamDashboard ─────────────────────────────────────────

export async function getTeamDashboard(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
): Promise<ServiceResult<TeamDashboardDTO>> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  const now = new Date();

  // Get team with members
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    include: {
      members: {
        include: {
          user: { select: { id: true, name: true, email: true, avatarUrl: true } },
        },
      },
    },
  });
  if (!team) return { error: "NOT_FOUND", message: "Team not found" };

  const memberUserIds = team.members.map((m) => m.user.id);
  const visible = await getVisiblePeople(prisma, userId, access.team.workspaceId);

  const ofTeam = (...and: Prisma.TaskWhereInput[]) => tasksIn(access.projects, { assigneeId: { in: memberUserIds } }, ...and);
  const notCancelled = ofTeam({ status: { notIn: ["cancelled"] } });
  const overdue = ofTeam({ status: { notIn: ["done", "cancelled"] }, dueDate: { lt: now } });

  // Per-member workload (batched — 4 queries total instead of 4×N)

  // Batch: status counts per assignee (1 query)
  const memberStatusCounts = await prisma.task.groupBy({
    by: ["assigneeId", "status"],
    where: notCancelled,
    _count: true,
  });

  // Batch: overdue per assignee (1 query)
  const memberOverdueCounts = await prisma.task.groupBy({
    by: ["assigneeId"],
    where: overdue,
    _count: true,
  });

  // Batch: current focus per member — get most recent in_progress task per assignee
  // Prisma doesn't support DISTINCT ON, so fetch recent in_progress tasks and pick first per assignee
  const focusTasks = await prisma.task.findMany({
    where: ofTeam({ status: "in_progress" }),
    orderBy: { updatedAt: "desc" },
    select: { id: true, title: true, status: true, updatedAt: true, assigneeId: true, project: { select: { name: true } } },
    take: memberUserIds.length * 2, // fetch enough to cover all members
  });

  // Build lookup maps
  const openMap = new Map<string, number>();
  const inProgressMap = new Map<string, number>();
  for (const sc of memberStatusCounts) {
    if (!sc.assigneeId) continue;
    if (sc.status === "todo" || sc.status === "blocked") {
      openMap.set(sc.assigneeId, (openMap.get(sc.assigneeId) ?? 0) + sc._count);
    } else if (sc.status === "in_progress" || sc.status === "in_review") {
      inProgressMap.set(sc.assigneeId, (inProgressMap.get(sc.assigneeId) ?? 0) + sc._count);
      openMap.set(sc.assigneeId, (openMap.get(sc.assigneeId) ?? 0) + sc._count);
    }
  }

  const overdueMap = new Map<string, number>();
  for (const oc of memberOverdueCounts) {
    if (oc.assigneeId) overdueMap.set(oc.assigneeId, oc._count);
  }

  const focusMap = new Map<string, typeof focusTasks[0]>();
  for (const ft of focusTasks) {
    if (ft.assigneeId && !focusMap.has(ft.assigneeId)) {
      focusMap.set(ft.assigneeId, ft);
    }
  }

  const members = team.members.map((m) => {
    const focus = focusMap.get(m.user.id);
    return {
      ...withoutAddress(visible, m.user),
      openTasks: openMap.get(m.user.id) ?? 0,
      overdueTasks: overdueMap.get(m.user.id) ?? 0,
      inProgressTasks: inProgressMap.get(m.user.id) ?? 0,
      isOverloaded: false,
      currentFocus: focus
        ? { id: focus.id, title: focus.title, projectName: focus.project.name, status: focus.status, updatedAt: focus.updatedAt.toISOString() }
        : null,
    };
  });

  // Compute overloaded (>2x average)
  const totalOpen = members.reduce((s, m) => s + m.openTasks, 0);
  const avg = members.length > 0 ? totalOpen / members.length : 0;
  for (const m of members) {
    m.isOverloaded = avg > 0 && m.openTasks > avg * 2;
  }

  // Task summary
  const [totalTasks, openTasks, inProgressTasks, doneTasks, overdueTasks] = await Promise.all([
    prisma.task.count({ where: notCancelled }),
    prisma.task.count({ where: ofTeam({ status: "todo" }) }),
    prisma.task.count({ where: ofTeam({ status: { in: ["in_progress", "in_review"] } }) }),
    prisma.task.count({ where: ofTeam({ status: "done" }) }),
    prisma.task.count({ where: overdue }),
  ]);

  // Project breakdown
  const projectGroups = await prisma.task.groupBy({
    by: ["projectId"],
    where: notCancelled,
    _count: true,
  });

  const projectIds = projectGroups.map((g) => g.projectId);
  const projects = await prisma.project.findMany({
    where: { id: { in: projectIds } },
    select: { id: true, name: true, color: true },
  });
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  // Batch: done counts per project (1 query instead of N)
  const projDoneCounts = await prisma.task.groupBy({
    by: ["projectId"],
    where: ofTeam({ status: "done" }),
    _count: true,
  });
  const projDoneMap = new Map(projDoneCounts.map((d) => [d.projectId, d._count]));

  // Batch: overdue counts per project (1 query instead of N)
  const projOverdueCounts = await prisma.task.groupBy({
    by: ["projectId"],
    where: overdue,
    _count: true,
  });
  const projOverdueMap = new Map(projOverdueCounts.map((o) => [o.projectId, o._count]));

  const projectBreakdown = projectGroups.map((g) => {
    const proj = projectMap.get(g.projectId);
    return {
      projectId: g.projectId,
      projectName: proj?.name ?? "Unknown",
      projectColor: proj?.color ?? null,
      taskCount: g._count,
      doneCount: projDoneMap.get(g.projectId) ?? 0,
      overdueCount: projOverdueMap.get(g.projectId) ?? 0,
    };
  });

  // Activity feed (last 20)
  const activityLogs = await prisma.activityLog.findMany({
    where: {
      task: taskWhere(access.projects, { assigned: false }, { assigneeId: { in: memberUserIds } }),
    },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      type: true,
      before: true,
      after: true,
      createdAt: true,
      actorId: true,
      task: { select: { id: true, title: true } },
    },
  });

  // Resolve actor names
  const actorIds = [...new Set(activityLogs.map((a) => a.actorId).filter(Boolean))] as string[];
  const actors = await prisma.user.findMany({
    where: { id: { in: actorIds } },
    select: { id: true, name: true, avatarUrl: true },
  });
  const actorMap = new Map(actors.map((a) => [a.id, a]));

  const activity = activityLogs.map((a) => {
    const actor = a.actorId ? actorMap.get(a.actorId) : null;
    // From which project to which: one of them can be closed to the reader.
    const values = a.type === "moved_project" ? null : a;
    return {
      id: a.id,
      type: a.type,
      taskId: a.task.id,
      taskTitle: a.task.title,
      actorName: actor?.name ?? null,
      actorAvatarUrl: actor?.avatarUrl ?? null,
      before: typeof values?.before === "string" ? values.before : undefined,
      after: typeof values?.after === "string" ? values.after : undefined,
      createdAt: a.createdAt.toISOString(),
    };
  });

  // Pinned tasks
  const pins = await prisma.teamPinnedTask.findMany({
    where: { teamId, task: tasksIn(access.projects) },
    include: {
      task: { select: { id: true, title: true, status: true, priority: true, project: { select: { name: true } } } },
      pinner: { select: { name: true } },
    },
    orderBy: { pinnedAt: "desc" },
  });

  const pinnedTasks = pins.map((p) => ({
    id: p.id,
    taskId: p.task.id,
    title: p.task.title,
    projectName: p.task.project.name,
    status: p.task.status,
    priority: p.task.priority,
    pinnedBy: p.pinner.name ?? "Unknown",
    pinnedAt: p.pinnedAt.toISOString(),
  }));

  // Blockers (tasks with status "blocked")
  const blockedTasks = await prisma.task.findMany({
    where: ofTeam({ status: "blocked" }),
    select: {
      id: true,
      title: true,
      status: true,
      assignee: { select: { name: true } },
      project: { select: { name: true } },
    },
    take: 20,
  });

  const blockers = blockedTasks.map((t) => ({
    id: t.id,
    title: t.title,
    projectName: t.project.name,
    assigneeName: t.assignee?.name ?? null,
    status: t.status,
  }));

  return {
    data: {
      team: {
        id: team.id,
        name: team.name,
        description: team.description,
        color: team.color,
        leadId: team.leadId !== null && seesPerson(visible, team.leadId) ? team.leadId : null,
      },
      members: members.filter(({ id }) => seesPerson(visible, id)).sort((a, b) => b.openTasks - a.openTasks),
      summary: { totalTasks, openTasks, inProgressTasks, doneTasks, overdueTasks },
      projectBreakdown: projectBreakdown.sort((a, b) => b.taskCount - a.taskCount),
      activity,
      mayPin: await mayPin(prisma, access),
      pinnedTasks,
      blockers,
    },
  };
}

// ─── getTeamAnalytics ─────────────────────────────────────────

export async function getTeamAnalytics(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
  range: string,
): Promise<ServiceResult<TeamAnalyticsDTO>> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  const teamMembers = await prisma.teamMember.findMany({
    where: { teamId },
    select: { userId: true },
  });
  const memberUserIds = teamMembers.map((m) => m.userId);

  // Determine weeks to look back
  let weeks = 12;
  if (range === "7d") weeks = 1;
  else if (range === "30d") weeks = 4;
  else if (range === "90d") weeks = 12;

  const now = new Date();
  const startDate = new Date(now);
  startDate.setDate(startDate.getDate() - weeks * 7);

  // Weekly completed counts
  const completed = tasksIn(access.projects, { assigneeId: { in: memberUserIds }, completedAt: { gte: startDate } });
  const completedTasks = await prisma.task.findMany({
    where: completed,
    select: { completedAt: true },
  });

  // Group by week
  const weeklyMap = new Map<string, number>();
  for (let i = 0; i < weeks; i++) {
    const weekStart = new Date(now);
    weekStart.setDate(weekStart.getDate() - (weeks - i) * 7);
    const key = weekStart.toISOString().slice(0, 10);
    weeklyMap.set(key, 0);
  }

  for (const t of completedTasks) {
    if (!t.completedAt) continue;
    // Find which week bucket
    const diff = Math.floor((now.getTime() - t.completedAt.getTime()) / (7 * 24 * 60 * 60 * 1000));
    const weekIdx = weeks - 1 - diff;
    if (weekIdx >= 0 && weekIdx < weeks) {
      const weekStart = new Date(now);
      weekStart.setDate(weekStart.getDate() - (weeks - weekIdx) * 7);
      const key = weekStart.toISOString().slice(0, 10);
      weeklyMap.set(key, (weeklyMap.get(key) ?? 0) + 1);
    }
  }

  const weeklyCompleted = [...weeklyMap.entries()].map(([week, count]) => ({ week, count }));

  // Velocity (4-week rolling average)
  const velocity = weeklyCompleted.map((entry, idx) => {
    const windowStart = Math.max(0, idx - 3);
    const window = weeklyCompleted.slice(windowStart, idx + 1);
    const avg = window.reduce((s, w) => s + w.count, 0) / window.length;
    return { week: entry.week, average: Math.round(avg * 10) / 10 };
  });

  // Member contributions
  const visible = await getVisiblePeople(prisma, userId, access.team.workspaceId);
  const memberUsers = await prisma.user.findMany({
    where: { id: { in: memberUserIds.filter((id) => seesPerson(visible, id)) } },
    select: { id: true, name: true, avatarUrl: true },
  });

  // Batch: member contributions (3 queries instead of 3×N)
  const [completedByMember, createdByMember, commentsByMember] = await Promise.all([
    prisma.task.groupBy({
      by: ["assigneeId"],
      where: completed,
      _count: true,
    }),
    prisma.task.groupBy({
      by: ["creatorId"],
      where: tasksIn(access.projects, { creatorId: { in: memberUserIds }, createdAt: { gte: startDate } }),
      _count: true,
    }),
    prisma.comment.groupBy({
      by: ["authorId"],
      where: { authorId: { in: memberUserIds }, task: tasksIn(access.projects), createdAt: { gte: startDate } },
      _count: true,
    }),
  ]);

  const completedMap = new Map(completedByMember.map((c) => [c.assigneeId, c._count]));
  const createdMap = new Map(createdByMember.map((c) => [c.creatorId, c._count]));
  const commentsMap = new Map(commentsByMember.map((c) => [c.authorId, c._count]));

  const memberContributions = memberUsers.map((user) => ({
    userId: user.id,
    name: user.name,
    avatarUrl: user.avatarUrl,
    tasksCompleted: completedMap.get(user.id) ?? 0,
    tasksCreated: createdMap.get(user.id) ?? 0,
    commentsCount: commentsMap.get(user.id) ?? 0,
  }));

  // Average completion time
  const doneTasks = await prisma.task.findMany({
    where: { AND: [completed, { status: "done" }] },
    select: { createdAt: true, completedAt: true },
  });

  let averageCompletionDays: number | null = null;
  if (doneTasks.length > 0) {
    const totalDays = doneTasks.reduce((sum, t) => {
      if (!t.completedAt) return sum;
      return sum + (t.completedAt.getTime() - t.createdAt.getTime()) / (1000 * 60 * 60 * 24);
    }, 0);
    averageCompletionDays = Math.round((totalDays / doneTasks.length) * 10) / 10;
  }

  return {
    data: {
      weeklyCompleted,
      velocity,
      memberContributions: memberContributions.sort((a, b) => b.tasksCompleted - a.tasksCompleted),
      averageCompletionDays,
    },
  };
}

// ─── Pin/Unpin ────────────────────────────────────────────────

export async function pinTask(
  prisma: PrismaClient,
  teamId: string,
  taskId: string,
  userId: string,
): Promise<ServiceResult<unknown>> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  // The taskId arrives in the request BODY, which the URL guard cannot see
  // (spec 078 §2 item 5): the pinned task must belong to the team's own
  // workspace. Closed, foreign and missing are one answer.
  const task = await openTask(prisma, taskId, userId, "take_part");
  if ("error" in task) return task;
  if (task.task.workspaceId !== access.team.workspaceId) {
    return { error: "NOT_FOUND", message: "Task not found" };
  }

  if (!(await mayPin(prisma, access))) {
    return { error: "FORBIDDEN", message: "Only the lead of the team, or somebody who manages teams, can pin tasks" };
  }

  // A pin shows the task to the whole team. Being assigned to it is not enough for that (spec 086).
  if (task.via !== "project") return { error: "FORBIDDEN", message: "Only tasks of projects you can open can be pinned" };

  // Check max pins
  const pinCount = await prisma.teamPinnedTask.count({ where: { teamId, task: tasksIn(access.projects) } });
  if (pinCount >= 10) return { error: "VALIDATION", message: "Maximum 10 pinned tasks per team" };

  // Check duplicate
  const existing = await prisma.teamPinnedTask.findUnique({
    where: { teamId_taskId: { teamId, taskId } },
  });
  if (existing) return { error: "CONFLICT", message: "Task is already pinned" };

  const pin = await prisma.teamPinnedTask.create({
    data: { teamId, taskId, pinnedBy: userId },
  });

  return { data: pin };
}

export async function unpinTask(
  prisma: PrismaClient,
  teamId: string,
  taskId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const access = await verifyTeamAccess(prisma, teamId, userId);
  if (!access) return { error: "NOT_FOUND", message: "Team not found or access denied" };

  if (!(await mayPin(prisma, access))) {
    return { error: "FORBIDDEN", message: "Only the lead of the team, or somebody who manages teams, can unpin tasks" };
  }

  const existing = await prisma.teamPinnedTask.findUnique({
    where: { teamId_taskId: { teamId, taskId }, task: tasksIn(access.projects) },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Pin not found" };

  await prisma.teamPinnedTask.delete({ where: { teamId_taskId: { teamId, taskId } } });
  return { data: { deleted: true } };
}

// ─── workspace-guard helper (spec 078 §2) ───────────────────────────────────

/** :teamId → Team (direct workspaceId; no deletedAt). */
export const resolveTeam: WorkspaceResolver = async (prisma, id) => {
  const row = await prisma.team.findUnique({
    where: { id },
    select: { workspaceId: true },
  });
  return row ? { workspaceId: row.workspaceId } : null;
};
