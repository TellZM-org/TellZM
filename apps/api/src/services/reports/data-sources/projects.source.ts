import type { PrismaClient } from "@prisma/client";
import type {
  WidgetConfig,
  NumberTileEnhanced,
  StackedBarData,
  HeatmapData,
  BurndownData,
  LeaderboardData,
  BarChartData,
  ChartSeries,
  NumberTileData,
} from "@axon/shared-types";
import { getProjectAccess, openProjectIds } from "../../project-access/index.js";

export type MetricOptions = {
  /** Called with every project the figure is calculated from, also more than once. */
  onProjects?: (projectIds: string[]) => void;
  /** Called when the labels of the figure are text that people typed: names, addresses, anything. */
  onTypedLabels?: () => void;
  /** Leaves out the small line of a number tile, which costs up to 30 queries. */
  withoutTrendLine?: boolean;
};

/** Fields whose values are chosen from a list or calculated with, not typed freely. */
const FIXED_LABEL_FIELDS = new Set(["SELECT", "MULTI_SELECT", "CHECKBOX", "NUMBER", "DATE"]);

const TERMINAL = new Set(["done", "completed"]);

// ─── Date helpers ─────────────────────────────────────────────

function getDateRange(config: WidgetConfig): { gte?: Date; lte?: Date } {
  if (config.timeRange.from && config.timeRange.to) {
    return { gte: new Date(config.timeRange.from), lte: new Date(config.timeRange.to) };
  }
  const presetDays: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
  const days = presetDays[config.timeRange.preset ?? "30d"];
  if (!days) return {};
  return { gte: new Date(Date.now() - days * 86400000) };
}

/** Returns [start, end] dates for the current window and previous equal-length window. */
function getPeriods(config: WidgetConfig): {
  current: { gte: Date; lte: Date } | null;
  previous: { gte: Date; lte: Date } | null;
  days: number;
} {
  const range = getDateRange(config);
  if (!range.gte) return { current: null, previous: null, days: 0 };
  const lte = range.lte ?? new Date();
  const gte = range.gte;
  const ms = lte.getTime() - gte.getTime();
  const days = Math.max(1, Math.ceil(ms / 86400000));
  const prevLte = new Date(gte.getTime() - 1);
  const prevGte = new Date(gte.getTime() - ms);
  return {
    current: { gte, lte },
    previous: { gte: prevGte, lte: prevLte },
    days,
  };
}

/**
 * Build drillDown WHERE clause additions.
 *
 * "projectId" is deliberately NOT returned here: every caller spreads this
 * object AFTER `projectId: { in: projectIds }`, so `{ projectId: value }`
 * would overwrite the workspace-scoped set and leak another workspace's data.
 * The projectId drill-down narrows `projectIds` itself in queryProjectMetric;
 * the fields below can only narrow (they never overwrite a scoping key).
 */
function drillDownWhere(config: WidgetConfig): Record<string, unknown> {
  if (!config.drillDown) return {};
  const { field, value } = config.drillDown;
  switch (field) {
    case "status":
      return { status: value };
    case "assigneeId":
      return { assigneeId: value };
    case "priority":
      return { priority: value };
    default:
      return {};
  }
}

// ─── Sparkline / comparison helper ───────────────────────────

async function withSparkline(
  options: MetricOptions,
  config: WidgetConfig,
  countFn: (dateFilter: { createdAt?: { gte: Date; lte: Date } }) => Promise<number>,
  baseResult: { value: number; label: string },
): Promise<NumberTileEnhanced> {
  const { current, previous, days } = getPeriods(config);

  // Build sparkline — max 30 points
  const sparkline: number[] = [];
  if (current && !options.withoutTrendLine) {
    const step = Math.max(1, Math.ceil(days / 30));
    let cursor = new Date(current.gte);
    while (cursor <= current.lte && sparkline.length < 30) {
      const dayEnd = new Date(Math.min(cursor.getTime() + step * 86400000 - 1, current.lte.getTime()));
      const count = await countFn({ createdAt: { gte: cursor, lte: dayEnd } });
      sparkline.push(count);
      cursor = new Date(dayEnd.getTime() + 1);
    }
  }

  // Previous period value
  let previousValue: number | null = null;
  if (previous) {
    previousValue = await countFn({ createdAt: previous });
  }

  // Derive delta / direction
  let delta: number | null = null;
  let deltaPercent: number | null = null;
  let direction: "up" | "down" | "flat" | "new" = "flat";

  if (previousValue !== null) {
    delta = baseResult.value - previousValue;
    if (previousValue === 0) {
      direction = baseResult.value > 0 ? "new" : "flat";
      deltaPercent = null;
    } else {
      deltaPercent = Math.round((delta / previousValue) * 100);
      direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
    }
  }

  return {
    value: baseResult.value,
    label: baseResult.label,
    sparkline,
    previousValue,
    delta,
    deltaPercent,
    direction,
  };
}

/** The projects a figure is calculated from: those the person may see, narrowed by the tile and the drill-down. */
async function projectsOfFigure(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
): Promise<string[]> {
  let projectIds = await openProjectIds(prisma, await getProjectAccess(prisma, userId, workspaceId));
  if (config.sourceIds?.length) {
    const allowed = new Set(projectIds);
    projectIds = config.sourceIds.filter((id) => allowed.has(id));
  }
  // A projectId drill-down may only NARROW the allowed set: a value outside it
  // leaves nothing to query (an empty result, not an error). Letting the
  // drill-down fragment overwrite `projectId: { in: projectIds }` downstream
  // would scope the queries to a foreign project instead.
  const drillDown = config.drillDown;
  if (drillDown?.field === "projectId") {
    projectIds = projectIds.filter((id) => id === drillDown.value);
  }
  return projectIds;
}

// ─── Main query entry-point ───────────────────────────────────

export async function queryProjectMetric(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
  options: MetricOptions = {},
): Promise<unknown> {
  const projectIds = await projectsOfFigure(prisma, workspaceId, userId, config);
  options.onProjects?.([...projectIds]);
  if (projectIds.length === 0) return { series: [] };
  const dateRange = getDateRange(config);
  const dateFilter = dateRange.gte ? { createdAt: dateRange } : {};
  const ddWhere = drillDownWhere(config);

  switch (config.metric) {
    // ── Scalar metrics with sparkline ─────────────────────────

    case "tasks_completed": {
      const current = await prisma.task.count({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          status: { in: ["done", "completed"] },
          ...dateFilter,
          ...ddWhere,
        },
      });
      return withSparkline(
        options,
        config,
        (df) =>
          prisma.task.count({
            where: {
              projectId: { in: projectIds },
              deletedAt: null,
              status: { in: ["done", "completed"] },
              ...df,
              ...ddWhere,
            },
          }),
        { value: current, label: "Tasks completed" },
      );
    }

    case "tasks_created": {
      const current = await prisma.task.count({
        where: { projectId: { in: projectIds }, deletedAt: null, ...dateFilter, ...ddWhere },
      });
      return withSparkline(
        options,
        config,
        (df) =>
          prisma.task.count({
            where: { projectId: { in: projectIds }, deletedAt: null, ...df, ...ddWhere },
          }),
        { value: current, label: "Tasks created" },
      );
    }

    case "tasks_overdue": {
      const current = await prisma.task.count({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          dueDate: { lt: new Date() },
          status: { notIn: ["done", "completed"] },
          ...ddWhere,
        },
      });
      // Overdue is a point-in-time metric; we can't meaningfully slice by createdAt,
      // so we compute previous as tasks that were overdue at the end of the previous period.
      return withSparkline(
        options,
        config,
        (df) =>
          prisma.task.count({
            where: {
              projectId: { in: projectIds },
              deletedAt: null,
              dueDate: df.createdAt ? { lt: df.createdAt.lte } : { lt: new Date() },
              status: { notIn: ["done", "completed"] },
              ...ddWhere,
            },
          }),
        { value: current, label: "Overdue tasks" },
      );
    }

    case "completion_rate": {
      const total = await prisma.task.count({
        where: { projectId: { in: projectIds }, deletedAt: null, ...dateFilter, ...ddWhere },
      });
      const done = await prisma.task.count({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          status: { in: ["done", "completed"] },
          ...dateFilter,
          ...ddWhere,
        },
      });
      const currentValue = total > 0 ? Math.round((done / total) * 100) : 0;

      return withSparkline(
        options,
        config,
        async (df) => {
          const t = await prisma.task.count({
            where: { projectId: { in: projectIds }, deletedAt: null, ...df, ...ddWhere },
          });
          const d = await prisma.task.count({
            where: {
              projectId: { in: projectIds },
              deletedAt: null,
              status: { in: ["done", "completed"] },
              ...df,
              ...ddWhere,
            },
          });
          return t > 0 ? Math.round((d / t) * 100) : 0;
        },
        { value: currentValue, label: "Completion rate" },
      );
    }

    // ── Existing non-scalar metrics (unchanged) ───────────────

    case "tasks_by_status": {
      const groups = await prisma.task.groupBy({
        by: ["status"],
        where: { projectId: { in: projectIds }, deletedAt: null, ...dateFilter, ...ddWhere },
        _count: { id: true },
      });
      return { series: groups.map((g) => ({ label: g.status, value: g._count.id })) };
    }

    case "tasks_by_priority": {
      const groups = await prisma.task.groupBy({
        by: ["priority"],
        where: { projectId: { in: projectIds }, deletedAt: null, ...dateFilter, ...ddWhere },
        _count: { id: true },
      });
      return { series: groups.map((g) => ({ label: g.priority, value: g._count.id })) };
    }

    case "tasks_by_assignee": {
      const tasks = await prisma.task.findMany({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          ...dateFilter,
          ...ddWhere,
        },
        select: { assigneeId: true, assignee: { select: { name: true, email: true } } },
      });
      const map = new Map<string, ChartSeries>();
      for (const t of tasks) {
        const key = t.assigneeId ?? "__unassigned__";
        const label = t.assigneeId
          ? (t.assignee?.name ?? t.assignee?.email ?? key)
          : "Unassigned";
        const existing = map.get(key);
        if (existing) existing.value++;
        else map.set(key, { label, value: 1, ...(t.assigneeId ? { userId: t.assigneeId } : {}) });
      }
      return { series: Array.from(map.values()).sort((a, b) => b.value - a.value) };
    }

    case "tasks_by_project": {
      const groups = await prisma.task.groupBy({
        by: ["projectId"],
        where: { projectId: { in: projectIds }, deletedAt: null, ...dateFilter, ...ddWhere },
        _count: { id: true },
      });
      const projects = await prisma.project.findMany({
        where: { id: { in: groups.map((g) => g.projectId) } },
        select: { id: true, name: true },
      });
      const nameMap = new Map(projects.map((p) => [p.id, p.name]));
      return {
        series: groups.map((g) => ({
          label: nameMap.get(g.projectId) ?? g.projectId,
          value: g._count.id,
        })),
      };
    }

    case "completion_rate_by_project": {
      const projects = await prisma.project.findMany({
        where: { id: { in: projectIds }, deletedAt: null },
        select: { id: true, name: true },
      });
      const series = [];
      for (const p of projects) {
        const total = await prisma.task.count({
          where: { projectId: p.id, deletedAt: null, ...dateFilter, ...ddWhere },
        });
        const done = await prisma.task.count({
          where: {
            projectId: p.id,
            deletedAt: null,
            status: { in: ["done", "completed"] },
            ...dateFilter,
            ...ddWhere,
          },
        });
        series.push({ label: p.name, value: total > 0 ? Math.round((done / total) * 100) : 0 });
      }
      return { series: series.sort((a, b) => b.value - a.value) };
    }

    case "tasks_trend": {
      const tasks = await prisma.task.findMany({
        where: { projectId: { in: projectIds }, deletedAt: null, ...dateFilter, ...ddWhere },
        select: { createdAt: true },
        orderBy: { createdAt: "asc" },
      });
      const byDay = new Map<string, number>();
      for (const t of tasks) {
        const day = t.createdAt.toISOString().slice(0, 10);
        byDay.set(day, (byDay.get(day) ?? 0) + 1);
      }
      return {
        series: [{ name: "Tasks created", data: Array.from(byDay.entries()).map(([x, y]) => ({ x, y })) }],
      };
    }

    case "completed_trend": {
      const tasks = await prisma.task.findMany({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          status: { in: ["done", "completed"] },
          ...dateFilter,
          ...ddWhere,
        },
        select: { updatedAt: true },
        orderBy: { updatedAt: "asc" },
      });
      const byDay = new Map<string, number>();
      for (const t of tasks) {
        const day = t.updatedAt.toISOString().slice(0, 10);
        byDay.set(day, (byDay.get(day) ?? 0) + 1);
      }
      return {
        series: [{ name: "Tasks completed", data: Array.from(byDay.entries()).map(([x, y]) => ({ x, y })) }],
      };
    }

    case "overdue_by_project": {
      const projects = await prisma.project.findMany({
        where: { id: { in: projectIds }, deletedAt: null },
        select: { id: true, name: true },
      });
      const series = [];
      for (const p of projects) {
        const count = await prisma.task.count({
          where: {
            projectId: p.id,
            deletedAt: null,
            dueDate: { lt: new Date() },
            status: { notIn: ["done", "completed"] },
            ...ddWhere,
          },
        });
        if (count > 0) series.push({ label: p.name, value: count });
      }
      return { series: series.sort((a, b) => b.value - a.value) };
    }

    // ── New metrics ───────────────────────────────────────────

    case "tasks_by_status_stacked": {
      const tasks = await prisma.task.findMany({
        where: { projectId: { in: projectIds }, deletedAt: null, ...dateFilter, ...ddWhere },
        select: { projectId: true, status: true },
      });

      const projects = await prisma.project.findMany({
        where: { id: { in: projectIds } },
        select: { id: true, name: true },
      });
      const projectNameMap = new Map(projects.map((p) => [p.id, p.name]));

      // Collect all unique statuses
      const allStatuses = [...new Set(tasks.map((t) => t.status))].sort();

      // Build matrix: projectId → status → count
      const matrix = new Map<string, Map<string, number>>();
      for (const t of tasks) {
        let statusMap = matrix.get(t.projectId);
        if (!statusMap) {
          statusMap = new Map();
          matrix.set(t.projectId, statusMap);
        }
        statusMap.set(t.status, (statusMap.get(t.status) ?? 0) + 1);
      }

      const categories = projectIds
        .filter((id) => matrix.has(id))
        .map((id) => projectNameMap.get(id) ?? id);

      const filteredProjectIds = projectIds.filter((id) => matrix.has(id));

      const stacks = allStatuses.map((status) => ({
        key: status,
        label: status,
        values: filteredProjectIds.map((pid) => matrix.get(pid)?.get(status) ?? 0),
      }));

      return { categories, stacks } satisfies StackedBarData;
    }

    case "activity_heatmap": {
      const range = getDateRange(config);
      const tasks = await prisma.task.findMany({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          status: { in: ["done", "completed"] },
          updatedAt: range.gte ? { gte: range.gte, ...(range.lte ? { lte: range.lte } : {}) } : undefined,
          ...ddWhere,
        },
        select: { updatedAt: true },
      });

      const cellMap = new Map<string, number>();
      for (const t of tasks) {
        const day = t.updatedAt.getDay(); // 0 = Sunday
        const hour = t.updatedAt.getHours();
        const key = `${day}:${hour}`;
        cellMap.set(key, (cellMap.get(key) ?? 0) + 1);
      }

      const cells: HeatmapData["cells"] = [];
      let maxValue = 0;
      for (const [key, value] of cellMap) {
        const parts = key.split(":");
        const dayStr = parts[0] ?? "0";
        const hourStr = parts[1] ?? "0";
        cells.push({ day: parseInt(dayStr, 10), hour: parseInt(hourStr, 10), value });
        if (value > maxValue) maxValue = value;
      }

      return { cells, maxValue } satisfies HeatmapData;
    }

    case "burndown": {
      const projectId = projectIds[0];
      if (!projectId) return { series: [], totalTasks: 0, completedTasks: 0 };

      const range = getDateRange(config);
      const gte = range.gte ?? new Date(Date.now() - 30 * 86400000);
      const lte = range.lte ?? new Date();

      // All tasks in project (created before or during range)
      const allTasks = await prisma.task.findMany({
        where: { projectId, deletedAt: null, createdAt: { lte }, ...ddWhere },
        select: { createdAt: true, status: true, updatedAt: true },
      });

      const totalTasks = allTasks.length;
      const completedTasks = allTasks.filter((t) => TERMINAL.has(t.status)).length;

      // Build day list
      const days: string[] = [];
      const cursor = new Date(gte);
      cursor.setHours(0, 0, 0, 0);
      const end = new Date(lte);
      end.setHours(23, 59, 59, 999);
      while (cursor <= end && days.length < 60) {
        days.push(cursor.toISOString().slice(0, 10));
        cursor.setDate(cursor.getDate() + 1);
      }

      const remainingData: Array<{ x: string; y: number }> = [];
      const idealData: Array<{ x: string; y: number }> = [];
      const firstDay = days[0] ?? gte.toISOString().slice(0, 10);
      const startTotal = allTasks.filter(
        (t) => t.createdAt <= new Date(firstDay + "T23:59:59Z"),
      ).length;

      for (let i = 0; i < days.length; i++) {
        const dayLabel = days[i] ?? "";
        const dayEnd = new Date(dayLabel + "T23:59:59.999Z");
        const created = allTasks.filter((t) => t.createdAt <= dayEnd).length;
        const completed = allTasks.filter(
          (t) => TERMINAL.has(t.status) && t.updatedAt <= dayEnd,
        ).length;
        remainingData.push({ x: dayLabel, y: Math.max(0, created - completed) });

        // Ideal: linear from startTotal → 0 over the full range
        const idealY = Math.max(0, Math.round(startTotal * (1 - i / (days.length - 1 || 1))));
        idealData.push({ x: dayLabel, y: idealY });
      }

      return {
        series: [
          { name: "Remaining", data: remainingData },
          { name: "Ideal", data: idealData },
        ],
        totalTasks,
        completedTasks,
      } satisfies BurndownData;
    }

    case "sla_compliance": {
      const withDue = await prisma.task.findMany({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          dueDate: { not: null },
          ...dateFilter,
          ...ddWhere,
        },
        select: { dueDate: true, status: true, updatedAt: true },
      });

      if (withDue.length === 0) return { value: 0, label: "SLA compliance" } satisfies NumberTileData;

      const met = withDue.filter(
        (t) => TERMINAL.has(t.status) && t.dueDate !== null && t.updatedAt <= t.dueDate,
      ).length;

      return {
        value: Math.round((met / withDue.length) * 100),
        label: "SLA compliance",
      } satisfies NumberTileData;
    }

    case "sla_by_project": {
      const projects = await prisma.project.findMany({
        where: { id: { in: projectIds }, deletedAt: null },
        select: { id: true, name: true },
      });

      const series: BarChartData["series"] = [];
      for (const p of projects) {
        const withDue = await prisma.task.findMany({
          where: {
            projectId: p.id,
            deletedAt: null,
            dueDate: { not: null },
            ...dateFilter,
            ...ddWhere,
          },
          select: { dueDate: true, status: true, updatedAt: true },
        });
        if (withDue.length === 0) continue;
        const met = withDue.filter(
          (t) => TERMINAL.has(t.status) && t.dueDate !== null && t.updatedAt <= t.dueDate,
        ).length;
        series.push({ label: p.name, value: Math.round((met / withDue.length) * 100) });
      }

      return { series: series.sort((a, b) => b.value - a.value) } satisfies BarChartData;
    }

    case "sla_by_assignee": {
      const tasks = await prisma.task.findMany({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          dueDate: { not: null },
          assigneeId: { not: null },
          ...dateFilter,
          ...ddWhere,
        },
        select: {
          assigneeId: true,
          dueDate: true,
          status: true,
          updatedAt: true,
          assignee: { select: { name: true, email: true } },
        },
      });

      // Group by assignee
      const assigneeMap = new Map<
        string,
        { userId: string; label: string; total: number; met: number }
      >();
      for (const t of tasks) {
        const key = t.assigneeId!;
        const entry = assigneeMap.get(key) ?? {
          userId: key,
          label: t.assignee?.name ?? t.assignee?.email ?? key,
          total: 0,
          met: 0,
        };
        entry.total++;
        if (TERMINAL.has(t.status) && t.dueDate !== null && t.updatedAt <= t.dueDate) {
          entry.met++;
        }
        assigneeMap.set(key, entry);
      }

      const series = Array.from(assigneeMap.values())
        .filter((e) => e.total > 0)
        .map((e) => ({ label: e.label, value: Math.round((e.met / e.total) * 100), userId: e.userId }))
        .sort((a, b) => b.value - a.value);

      return { series } satisfies BarChartData;
    }

    case "tasks_completed_leaderboard": {
      const tasks = await prisma.task.findMany({
        where: {
          projectId: { in: projectIds },
          deletedAt: null,
          status: { in: ["done", "completed"] },
          assigneeId: { not: null },
          ...dateFilter,
          ...ddWhere,
        },
        select: {
          assigneeId: true,
          assignee: { select: { name: true, email: true } },
        },
      });

      const countMap = new Map<string, { name: string; value: number }>();
      for (const t of tasks) {
        const key = t.assigneeId!;
        const entry = countMap.get(key) ?? {
          name: t.assignee?.name ?? t.assignee?.email ?? key,
          value: 0,
        };
        entry.value++;
        countMap.set(key, entry);
      }

      const sorted = Array.from(countMap.entries())
        .map(([userId, { name, value }]) => ({ userId, name, value }))
        .sort((a, b) => b.value - a.value);

      // Assign ranks with ties
      const entries: LeaderboardData["entries"] = [];
      let rank = 1;
      for (let i = 0; i < sorted.length; i++) {
        const cur = sorted[i];
        const prev = sorted[i - 1];
        if (!cur) continue;
        if (i > 0 && prev && cur.value < prev.value) {
          rank = i + 1;
        }
        entries.push({ rank, userId: cur.userId, name: cur.name, value: cur.value });
      }

      return { entries } satisfies LeaderboardData;
    }

    case "custom_field_sum":
    case "custom_field_avg":
    case "custom_field_min":
    case "custom_field_max": {
      const fieldName = config.customFieldName;
      const aggregation = config.customFieldAggregation ?? deriveAggregation(config.metric);
      if (!fieldName) return { value: 0, label: config.metric };

      const field = await prisma.customField.findFirst({
        where: { name: fieldName, projectId: { in: projectIds } },
        select: { id: true },
      });
      if (!field) return { value: 0, label: fieldName };

      const values = await prisma.customFieldValue.findMany({
        where: {
          customFieldId: field.id,
          task: { projectId: { in: projectIds }, deletedAt: null, ...ddWhere },
        },
        select: { value: true },
      });

      const nums = values
        .map((v) => parseFloat(String(v.value)))
        .filter((n) => !isNaN(n));

      let result = 0;
      if (nums.length > 0) {
        switch (aggregation) {
          case "sum":
            result = nums.reduce((a, b) => a + b, 0);
            break;
          case "avg":
            result = nums.reduce((a, b) => a + b, 0) / nums.length;
            break;
          case "min":
            result = Math.min(...nums);
            break;
          case "max":
            result = Math.max(...nums);
            break;
          case "count":
            result = nums.length;
            break;
        }
      }

      return { value: Math.round(result * 100) / 100, label: fieldName } satisfies NumberTileData;
    }

    case "custom_field_by_group": {
      const fieldName = config.customFieldName;
      const groupFieldName = config.groupByCustomField;
      const aggregation = config.customFieldAggregation ?? "sum";
      if (!fieldName || !groupFieldName) return { series: [] };

      const [valueField, groupField] = await Promise.all([
        prisma.customField.findFirst({
          where: { name: fieldName, projectId: { in: projectIds } },
          select: { id: true },
        }),
        prisma.customField.findFirst({
          where: { name: groupFieldName, projectId: { in: projectIds } },
          select: { id: true, type: true },
        }),
      ]);

      if (!valueField || !groupField) return { series: [] };
      if (!FIXED_LABEL_FIELDS.has(groupField.type)) options.onTypedLabels?.();

      // Fetch all relevant tasks and their field values
      const taskIds = (
        await prisma.task.findMany({
          where: { projectId: { in: projectIds }, deletedAt: null, ...ddWhere },
          select: { id: true },
        })
      ).map((t) => t.id);

      const [valueEntries, groupEntries] = await Promise.all([
        prisma.customFieldValue.findMany({
          where: { customFieldId: valueField.id, taskId: { in: taskIds } },
          select: { taskId: true, value: true },
        }),
        prisma.customFieldValue.findMany({
          where: { customFieldId: groupField.id, taskId: { in: taskIds } },
          select: { taskId: true, value: true },
        }),
      ]);

      const valueByTask = new Map(valueEntries.map((e) => [e.taskId, e.value]));
      const groupByTask = new Map(groupEntries.map((e) => [e.taskId, String(e.value)]));

      // Aggregate by group value
      const groupAcc = new Map<string, number[]>();
      for (const [taskId, groupVal] of groupByTask) {
        const rawNum = parseFloat(String(valueByTask.get(taskId) ?? ""));
        if (isNaN(rawNum)) continue;
        const arr = groupAcc.get(groupVal) ?? [];
        arr.push(rawNum);
        groupAcc.set(groupVal, arr);
      }

      const series: BarChartData["series"] = [];
      for (const [label, nums] of groupAcc) {
        let val = 0;
        switch (aggregation) {
          case "sum":
            val = nums.reduce((a, b) => a + b, 0);
            break;
          case "avg":
            val = nums.reduce((a, b) => a + b, 0) / nums.length;
            break;
          case "min":
            val = Math.min(...nums);
            break;
          case "max":
            val = Math.max(...nums);
            break;
          case "count":
            val = nums.length;
            break;
        }
        series.push({ label, value: Math.round(val * 100) / 100 });
      }

      return { series: series.sort((a, b) => b.value - a.value) } satisfies BarChartData;
    }

    default:
      return { value: 0, label: config.metric };
  }
}

// ─── Internal helpers ─────────────────────────────────────────

function deriveAggregation(metric: string): "sum" | "avg" | "min" | "max" | "count" {
  if (metric.endsWith("_sum")) return "sum";
  if (metric.endsWith("_avg")) return "avg";
  if (metric.endsWith("_min")) return "min";
  if (metric.endsWith("_max")) return "max";
  return "sum";
}
