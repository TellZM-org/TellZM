import type { PrismaClient } from "@prisma/client";
import { addDays, format, startOfDay, endOfDay } from "date-fns";
import type {
  MyWorkFilters,
  MyWorkResponse,
  MyWorkItem,
  MyWorkTaskItem,
  MyWorkProjectItem,
  MyWorkRoutineItem,
  MyWorkGtdItem,
  MyWorkFormProcessInstanceItem,
  MyDashboardResponse,
  FormProcessNodeDef,
  NodeState,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import { getAccessibleProjectIds } from "./permission-check.js";

// ─── getMyWork ──────────────────────────────────────────────────

export async function getMyWork(
  prisma: PrismaClient,
  userId: string,
  filters: MyWorkFilters,
): Promise<ServiceResult<MyWorkResponse>> {
  // 1. Get all workspace memberships
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    include: { workspace: true },
  });

  if (memberships.length === 0) {
    return {
      data: {
        items: [],
        total: 0,
        filters: { workspaces: [], statuses: [], priorities: [] },
      },
    };
  }

  // 2. Filter to single workspace if specified
  const targetMemberships = filters.workspaceId
    ? memberships.filter((m) => m.workspaceId === filters.workspaceId)
    : memberships;

  if (targetMemberships.length === 0) {
    return { error: "FORBIDDEN", message: "Not a member of this workspace" };
  }

  const workspaceIds = targetMemberships.map((m) => m.workspaceId);
  const wsMap = new Map(targetMemberships.map((m) => [m.workspace.id, m.workspace]));

  // Get accessible project IDs across all target workspaces
  const accessibleProjectIdSets = await Promise.all(
    workspaceIds.map((wsId) => getAccessibleProjectIds(prisma, userId, wsId)),
  );
  const accessibleProjectIds = accessibleProjectIdSets.flat();

  const type = filters.type ?? "all";
  const limit = filters.limit ?? 50;
  const offset = filters.offset ?? 0;

  // 3. Run parallel queries based on type
  const items: MyWorkItem[] = [];
  const allStatuses = new Set<string>();
  const allPriorities = new Set<string>();

  // Build task date filter
  const taskDateFilter: Record<string, Date | undefined> = {};
  if (filters.dueDateFrom) taskDateFilter["gte"] = new Date(filters.dueDateFrom);
  if (filters.dueDateTo) taskDateFilter["lte"] = new Date(filters.dueDateTo);

  const [tasks, projects, routines, formProcessInstances] = await Promise.all([
    // Tasks
    type === "all" || type === "tasks"
      ? prisma.task.findMany({
          where: {
            assigneeId: userId,
            projectId: { in: accessibleProjectIds },
            workspaceId: { in: workspaceIds },
            deletedAt: null,
            ...(filters.status ? { status: filters.status } : {}),
            ...(filters.priority ? { priority: filters.priority as "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE" } : {}),
            ...(Object.keys(taskDateFilter).length > 0 ? { dueDate: taskDateFilter } : {}),
          },
          include: {
            project: {
              select: {
                name: true,
                slug: true,
                workspace: { select: { id: true, name: true, slug: true } },
              },
            },
          },
          orderBy: filters.sort === "createdAt"
            ? { createdAt: "desc" }
            : filters.sort === "updatedAt"
              ? { updatedAt: "desc" }
              : { dueDate: "asc" },
        })
      : Promise.resolve([]),

    // Projects
    type === "all" || type === "projects"
      ? prisma.project.findMany({
          where: {
            workspaceId: { in: workspaceIds },
            id: { in: accessibleProjectIds },
            deletedAt: null,
            members: { some: { userId } },
          },
          include: {
            workspace: { select: { id: true, name: true, slug: true } },
            _count: {
              select: {
                tasks: { where: { deletedAt: null } },
              },
            },
          },
        })
      : Promise.resolve([]),

    // Routines
    type === "all" || type === "routines"
      ? prisma.routine.findMany({
          where: {
            workspaceId: { in: workspaceIds },
            deletedAt: null,
            OR: [
              { participants: { some: { userId } } },
              { creatorId: userId },
            ],
          },
          include: {
            workspace: { select: { id: true, name: true, slug: true } },
          },
        })
      : Promise.resolve([]),

    // Form-process instances where the user is an active assignee. Statuses
    // limited to states the user can act on; COMPLETED/CANCELLED excluded.
    //
    // Note on BLOCKED_UNRESOLVED_OWNER: when owner resolution fails the engine
    // sets assigneeId = null on the blocked node, so the activeAssigneeIds
    // filter below would skip the instance. It still lands here only when a
    // *concurrent* branch on the same instance has an active node assigned to
    // the caller. Primary escalation for fully-blocked instances is the
    // notifyInstanceBlocked path in engine.service.ts, not this feed.
    type === "all" || type === "formProcessInstances"
      ? prisma.formProcessInstance.findMany({
          where: {
            workspaceId: { in: workspaceIds },
            activeAssigneeIds: { has: userId },
            status: { in: ["ACTIVE", "BLOCKED_NO_TRANSITION", "BLOCKED_UNRESOLVED_OWNER", "SLA_BREACHED"] },
          },
          include: {
            template: { select: { name: true, nodes: true } },
            masterRecord: { select: { sourceEntityName: true } },
            workspace: { select: { id: true, name: true, slug: true } },
          },
          orderBy: { slaDeadline: "asc" },
        })
      : Promise.resolve([]),
  ]);

  // 4. Map to MyWorkItem union types
  for (const task of tasks) {
    allStatuses.add(task.status);
    allPriorities.add(task.priority);
    const item: MyWorkTaskItem = {
      type: "task",
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      dueDate: task.dueDate?.toISOString() ?? null,
      projectName: task.project.name,
      projectSlug: task.project.slug,
      workspaceId: task.project.workspace.id,
      workspaceName: task.project.workspace.name,
      workspaceSlug: task.project.workspace.slug,
      assigneeId: task.assigneeId,
    };
    items.push(item);
  }

  for (const proj of projects) {
    allStatuses.add(proj.status);
    // Count completed tasks for this project
    const completedCount = await prisma.task.count({
      where: { projectId: proj.id, deletedAt: null, status: "done" },
    });
    const item: MyWorkProjectItem = {
      type: "project",
      id: proj.id,
      name: proj.name,
      status: proj.status,
      workspaceId: proj.workspace.id,
      workspaceName: proj.workspace.name,
      workspaceSlug: proj.workspace.slug,
      slug: proj.slug,
      taskCount: proj._count.tasks,
      completedCount,
    };
    items.push(item);
  }

  for (const routine of routines) {
    const item: MyWorkRoutineItem = {
      type: "routine",
      id: routine.id,
      name: routine.name,
      frequency: routine.frequency,
      nextRunDate: routine.nextRunAt?.toISOString() ?? null,
      workspaceId: routine.workspace.id,
      workspaceName: routine.workspace.name,
      workspaceSlug: routine.workspace.slug,
    };
    items.push(item);
  }

  for (const instance of formProcessInstances) {
    const nodes = (instance.template.nodes as FormProcessNodeDef[]) ?? [];
    const states = (instance.nodeStates as unknown as NodeState[]) ?? [];
    const activeNodeLabels = states
      .filter((s) => s.status === "active" && s.assigneeId === userId)
      .map((s) => nodes.find((n) => n.ref === s.ref)?.label)
      .filter((l): l is string => Boolean(l));

    const item: MyWorkFormProcessInstanceItem = {
      type: "form-process-instance",
      id: instance.id,
      masterName: instance.masterRecord?.sourceEntityName ?? "Untitled",
      templateName: instance.template.name,
      status: instance.status as MyWorkFormProcessInstanceItem["status"],
      activeNodeLabels,
      slaDeadline: instance.slaDeadline?.toISOString() ?? null,
      workspaceId: instance.workspace.id,
      workspaceName: instance.workspace.name,
      workspaceSlug: instance.workspace.slug,
    };
    items.push(item);
  }

  // 4b. GTD records from personal workspace
  if (type === "all" || type === "gtd") {
    const personalWs = targetMemberships.find((m) => (m.workspace as { isPersonal?: boolean }).isPersonal);
    if (personalWs) {
      const gtdTable = await prisma.baseTable.findFirst({
        where: { workspaceId: personalWs.workspaceId, isSystemGtd: true, deletedAt: null },
        include: { fields: { where: { deletedAt: null }, orderBy: { position: "asc" } } },
      });
      if (gtdTable) {
        // Build field name -> id map
        const fieldByName = new Map(gtdTable.fields.map((f) => [f.name, f.id]));
        const titleFieldId = fieldByName.get("Title");
        const statusFieldId = fieldByName.get("Status");
        const priorityFieldId = fieldByName.get("Priority");
        const dueDateFieldId = fieldByName.get("Due Date");

        const gtdRecords = await prisma.baseRecord.findMany({
          where: { tableId: gtdTable.id, deletedAt: null },
        });

        for (const record of gtdRecords) {
          const values = record.values as Record<string, unknown>;
          const statusVal = statusFieldId ? (values[statusFieldId] as string | null) : null;
          // Exclude done and someday items
          if (statusVal === "done" || statusVal === "someday") continue;

          const title = titleFieldId ? String(values[titleFieldId] ?? "") : record.id.slice(0, 8);
          const priority = priorityFieldId ? (values[priorityFieldId] as string | null) : null;
          const dueDate = dueDateFieldId ? (values[dueDateFieldId] as string | null) : null;

          if (title) allStatuses.add(statusVal ?? "todo");
          if (priority) allPriorities.add(priority);

          const gtdItem: MyWorkGtdItem = {
            type: "gtd",
            id: record.id,
            title,
            status: statusVal ?? "todo",
            priority,
            dueDate: typeof dueDate === "string" ? dueDate : null,
            workspaceId: personalWs.workspace.id,
            workspaceName: personalWs.workspace.name,
            workspaceSlug: personalWs.workspace.slug,
          };
          items.push(gtdItem);
        }
      }
    }
  }

  // 5. Sort merged items
  items.sort((a, b) => {
    if (filters.sort === "dueDate" || !filters.sort) {
      const aDate = a.type === "task"
        ? a.dueDate
        : a.type === "gtd"
          ? a.dueDate
          : a.type === "form-process-instance"
            ? a.slaDeadline
            : null;
      const bDate = b.type === "task"
        ? b.dueDate
        : b.type === "gtd"
          ? b.dueDate
          : b.type === "form-process-instance"
            ? b.slaDeadline
            : null;
      if (!aDate && !bDate) return 0;
      if (!aDate) return 1;
      if (!bDate) return -1;
      return new Date(aDate).getTime() - new Date(bDate).getTime();
    }
    return 0;
  });

  const total = items.length;

  // 6. Paginate
  const paginatedItems = items.slice(offset, offset + limit);

  // 7. Build filters response
  const workspacesForFilter = targetMemberships.map((m) => ({
    id: m.workspace.id,
    name: m.workspace.name,
    isPersonal: m.workspace.isPersonal,
  }));

  return {
    data: {
      items: paginatedItems,
      total,
      filters: {
        workspaces: workspacesForFilter,
        statuses: Array.from(allStatuses),
        priorities: Array.from(allPriorities),
      },
    },
  };
}

// ─── getMyDashboard ─────────────────────────────────────────────

export async function getMyDashboard(
  prisma: PrismaClient,
  userId: string,
): Promise<ServiceResult<MyDashboardResponse>> {
  // Get workspace memberships
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    select: { workspaceId: true },
  });
  const workspaceIds = memberships.map((m) => m.workspaceId);

  if (workspaceIds.length === 0) {
    return {
      data: {
        upcomingTasks: [],
        upcomingInstances: [],
        recentActivity: [],
        quickStats: { totalTasks: 0, overdueTasks: 0, completedToday: 0 },
      },
    };
  }

  // Get accessible project IDs
  const accessibleProjectIdSets = await Promise.all(
    workspaceIds.map((wsId) => getAccessibleProjectIds(prisma, userId, wsId)),
  );
  const accessibleProjectIds = accessibleProjectIdSets.flat();

  const now = new Date();
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);
  const sevenDaysOut = addDays(now, 7);

  const [upcomingTasksRaw, recentActivityRaw, totalOpenTasks, overdueTasks, completedToday, upcomingInstancesRaw] =
    await Promise.all([
      // 1. Upcoming tasks: assigned to user, due in next 7 days
      prisma.task.findMany({
        where: {
          assigneeId: userId,
          workspaceId: { in: workspaceIds },
          projectId: { in: accessibleProjectIds },
          deletedAt: null,
          status: { notIn: ["done", "cancelled"] },
          dueDate: { gte: todayStart, lte: sevenDaysOut },
        },
        include: {
          project: {
            select: {
              name: true,
              slug: true,
              workspace: { select: { id: true, name: true, slug: true } },
            },
          },
        },
        orderBy: { dueDate: "asc" },
        take: 50,
      }),

      // 2. Recent activity: last 10 entries by this user
      prisma.activityLog.findMany({
        where: {
          actorId: userId,
          task: {
            workspaceId: { in: workspaceIds },
            projectId: { in: accessibleProjectIds },
          },
        },
        include: {
          task: {
            select: {
              title: true,
              project: {
                select: {
                  workspace: { select: { name: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 10,
      }),

      // 3. Quick stats: total open tasks
      prisma.task.count({
        where: {
          assigneeId: userId,
          workspaceId: { in: workspaceIds },
          projectId: { in: accessibleProjectIds },
          deletedAt: null,
          status: { notIn: ["done", "cancelled"] },
        },
      }),

      // 4. Quick stats: overdue tasks
      prisma.task.count({
        where: {
          assigneeId: userId,
          workspaceId: { in: workspaceIds },
          projectId: { in: accessibleProjectIds },
          deletedAt: null,
          status: { notIn: ["done", "cancelled"] },
          dueDate: { lt: todayStart },
        },
      }),

      // 5. Quick stats: completed today
      prisma.task.count({
        where: {
          assigneeId: userId,
          workspaceId: { in: workspaceIds },
          projectId: { in: accessibleProjectIds },
          deletedAt: null,
          completedAt: { gte: todayStart, lte: todayEnd },
        },
      }),

      // Active form-process instances assigned to me with imminent SLA deadlines
      prisma.formProcessInstance.findMany({
        where: {
          workspaceId: { in: workspaceIds },
          activeAssigneeIds: { has: userId },
          status: { in: ["ACTIVE", "BLOCKED_NO_TRANSITION", "BLOCKED_UNRESOLVED_OWNER", "SLA_BREACHED"] },
          slaDeadline: { gte: todayStart, lte: sevenDaysOut },
        },
        include: {
          template: { select: { name: true } },
          masterRecord: { select: { sourceEntityName: true } },
          workspace: { select: { id: true, name: true, slug: true } },
        },
        orderBy: { slaDeadline: "asc" },
        take: 50,
      }),
    ]);

  // Group upcoming tasks by date
  const tasksByDate = new Map<string, MyWorkTaskItem[]>();
  for (const task of upcomingTasksRaw) {
    const dateKey = task.dueDate ? format(task.dueDate, "yyyy-MM-dd") : "no-date";
    const taskItem: MyWorkTaskItem = {
      type: "task",
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      dueDate: task.dueDate?.toISOString() ?? null,
      projectName: task.project.name,
      projectSlug: task.project.slug,
      workspaceId: task.project.workspace.id,
      workspaceName: task.project.workspace.name,
      workspaceSlug: task.project.workspace.slug,
      assigneeId: task.assigneeId,
    };
    if (!tasksByDate.has(dateKey)) tasksByDate.set(dateKey, []);
    tasksByDate.get(dateKey)!.push(taskItem);
  }

  const upcomingTasks = Array.from(tasksByDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, tasks]) => ({ date, tasks }));

  const instancesByDate = new Map<string, MyWorkFormProcessInstanceItem[]>();
  for (const instance of upcomingInstancesRaw) {
    const dateKey = instance.slaDeadline ? format(instance.slaDeadline, "yyyy-MM-dd") : "no-date";
    const item: MyWorkFormProcessInstanceItem = {
      type: "form-process-instance",
      id: instance.id,
      masterName: instance.masterRecord?.sourceEntityName ?? "Untitled",
      templateName: instance.template.name,
      status: instance.status as MyWorkFormProcessInstanceItem["status"],
      activeNodeLabels: [],
      slaDeadline: instance.slaDeadline?.toISOString() ?? null,
      workspaceId: instance.workspace.id,
      workspaceName: instance.workspace.name,
      workspaceSlug: instance.workspace.slug,
    };
    if (!instancesByDate.has(dateKey)) instancesByDate.set(dateKey, []);
    instancesByDate.get(dateKey)!.push(item);
  }
  const upcomingInstances = Array.from(instancesByDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, instances]) => ({ date, instances }));

  // Map recent activity
  const recentActivity = recentActivityRaw.map((log) => ({
    action: log.type,
    entityType: "task",
    entityName: log.task.title,
    workspaceName: log.task.project.workspace.name,
    timestamp: log.createdAt.toISOString(),
  }));

  return {
    data: {
      upcomingTasks,
      upcomingInstances,
      recentActivity,
      quickStats: {
        totalTasks: totalOpenTasks,
        overdueTasks,
        completedToday,
      },
    },
  };
}
