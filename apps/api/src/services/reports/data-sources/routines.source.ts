import type { PrismaClient } from "@prisma/client";
import type { WidgetConfig, PivotTableData, LineChartData, NumberTileEnhanced, StackedBarData, HeatmapData, LeaderboardData } from "@axon/shared-types";
import { hasCapability } from "../../permission-resolver.service.js";
import type { MetricOptions } from "./projects.source.js";
import { PERSON } from "../../../lib/person-select.js";

function getDateRange(config: WidgetConfig): { gte?: Date; lte?: Date } {
  if (config.timeRange.from && config.timeRange.to) {
    return { gte: new Date(config.timeRange.from), lte: new Date(config.timeRange.to) };
  }
  const presetDays: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
  const days = presetDays[config.timeRange.preset ?? "30d"];
  if (!days) return {};
  return { gte: new Date(Date.now() - days * 86400000) };
}

/** The collected date a widget uses as its time axis, if it uses one. */
function dateFieldOf(config: WidgetConfig): string | null {
  const dim = config.pivotGroupBy?.find((d) => d.dimension.startsWith("field_date:"));
  return dim ? dim.dimension.replace("field_date:", "") : null;
}

/**
 * The finished runs whose collected values a widget shows. The time range
 * applies to when the run was finished, as it does for the run counts. A widget
 * on a collected date applies it to that date instead: `isInRange`, per run.
 */
function completedRunsInRange(routineIds: string[], config: WidgetConfig) {
  const range = getDateRange(config);
  return {
    routineId: { in: routineIds },
    status: "COMPLETED" as const,
    deletedAt: null,
    ...(range.gte && dateFieldOf(config) === null ? { completedAt: range } : {}),
  };
}

/** Whether a run belongs in a widget on a collected date; a run without a readable date counts by when it was finished. */
function isInRange(config: WidgetConfig, cd: Record<string, unknown>, completedAt: Date): boolean {
  const field = dateFieldOf(config);
  const range = getDateRange(config);
  if (field === null || !range.gte) return true;
  const entered = new Date(String(cd[field] ?? ""));
  const at = isNaN(entered.getTime()) ? completedAt : entered;
  return at >= range.gte && (!range.lte || at <= range.lte);
}

function getPeriods(config: WidgetConfig) {
  const range = getDateRange(config);
  if (!range.gte) return { current: null, previous: null, days: 0 };
  const lte = range.lte ?? new Date();
  const ms = lte.getTime() - range.gte.getTime();
  const days = Math.max(1, Math.ceil(ms / 86400000));
  return {
    current: { gte: range.gte, lte },
    previous: { gte: new Date(range.gte.getTime() - ms), lte: new Date(range.gte.getTime() - 1) },
    days,
  };
}

async function withRunSparkline(
  prisma: PrismaClient,
  routineIds: string[],
  config: WidgetConfig,
  countFn: (df: { completedAt?: { gte: Date; lte: Date } }) => Promise<number>,
  baseResult: { value: number; label: string },
  options: MetricOptions,
): Promise<NumberTileEnhanced> {
  const { current, previous, days } = getPeriods(config);
  const sparkline: number[] = [];
  if (current && !options.withoutTrendLine) {
    const step = Math.max(1, Math.ceil(days / 30));
    let cursor = new Date(current.gte);
    while (cursor <= current.lte && sparkline.length < 30) {
      const dayEnd = new Date(Math.min(cursor.getTime() + step * 86400000 - 1, current.lte.getTime()));
      sparkline.push(await countFn({ completedAt: { gte: cursor, lte: dayEnd } }));
      cursor = new Date(dayEnd.getTime() + 1);
    }
  }
  let previousValue: number | null = null;
  if (previous) previousValue = await countFn({ completedAt: previous });

  let delta: number | null = null;
  let deltaPercent: number | null = null;
  let direction: "up" | "down" | "flat" | "new" = "flat";
  if (previousValue !== null) {
    delta = baseResult.value - previousValue;
    if (previousValue === 0) { direction = baseResult.value > 0 ? "new" : "flat"; }
    else { deltaPercent = Math.round((delta / previousValue) * 100); direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat"; }
  }
  return { ...baseResult, sparkline, previousValue, delta, deltaPercent, direction };
}

/**
 * Build drillDown WHERE clause additions.
 *
 * "routineId" is deliberately NOT returned here: callers spread this object
 * AFTER `routineId: { in: routineIds }`, so `{ routineId: value }` would
 * overwrite the workspace-scoped set. The routineId drill-down narrows
 * `routineIds` itself in queryRoutineMetric.
 */
function drillDownRunWhere(config: WidgetConfig): Record<string, unknown> {
  return {};
}

export async function queryRoutineMetric(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
  options: MetricOptions = {},
): Promise<unknown> {
  if (!(await hasCapability(prisma, userId, workspaceId, "view_routines"))) throw new Error("Your role does not include viewing routines");
  const routineWhere = config.sourceIds?.length
    ? { id: { in: config.sourceIds }, workspaceId }
    : { workspaceId };
  const routines = await prisma.routine.findMany({
    where: routineWhere,
    select: { id: true, name: true },
  });
  const routineIds = routines.map((r) => r.id);
  // A routineId drill-down may only NARROW the workspace-scoped set — intersect
  // it with the routines the caller can actually see; a value outside the set
  // leaves nothing to query (an empty result, not an error).
  if (config.drillDown?.field === "routineId") {
    const narrowed = routineIds.includes(config.drillDown.value) ? [config.drillDown.value] : [];
    routineIds.length = 0;
    routineIds.push(...narrowed);
  }
  if (routineIds.length === 0) return { series: [] };

  const dateRange = getDateRange(config);
  const dateFilter = dateRange.gte ? { completedAt: dateRange } : {};
  const ddWhere = drillDownRunWhere(config);

  switch (config.metric) {
    case "runs_completed": {
      const count = await prisma.routineRun.count({
        where: { routineId: { in: routineIds }, status: "COMPLETED", deletedAt: null, ...dateFilter, ...ddWhere },
      });
      return withRunSparkline(prisma, routineIds, config,
        (df) => prisma.routineRun.count({ where: { routineId: { in: routineIds }, status: "COMPLETED", deletedAt: null, ...df, ...ddWhere } }),
        { value: count, label: "Runs completed" },
        options,
      );
    }
    case "runs_pending": {
      const count = await prisma.routineRun.count({
        where: { routineId: { in: routineIds }, status: "IN_PROGRESS", deletedAt: null, ...ddWhere },
      });
      return { value: count, label: "Runs pending" };
    }
    case "avg_cycle_time": {
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, status: "COMPLETED", deletedAt: null, ...dateFilter, ...ddWhere },
        select: { createdAt: true, completedAt: true },
      });
      if (runs.length === 0) return { value: 0, label: "Avg cycle time (hours)" };
      const totalMs = runs.reduce((sum, r) => {
        if (!r.completedAt) return sum;
        return sum + (r.completedAt.getTime() - r.createdAt.getTime());
      }, 0);
      const avgHours = Math.round((totalMs / runs.length) / (1000 * 60 * 60) * 10) / 10;
      return { value: avgHours, label: "Avg cycle time (hours)" };
    }
    case "completion_rate_trend": {
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, ...dateFilter },
        select: { createdAt: true, status: true },
        orderBy: { createdAt: "asc" },
      });
      const byWeek = new Map<string, { total: number; completed: number }>();
      for (const r of runs) {
        const week = r.createdAt.toISOString().slice(0, 10);
        const entry = byWeek.get(week) ?? { total: 0, completed: 0 };
        entry.total++;
        if (r.status === "COMPLETED") entry.completed++;
        byWeek.set(week, entry);
      }
      const data = Array.from(byWeek.entries()).map(([x, v]) => ({
        x,
        y: v.total > 0 ? Math.round((v.completed / v.total) * 100) : 0,
      }));
      return { series: [{ name: "Completion rate %", data }] } satisfies LineChartData;
    }
    case "runs_by_routine": {
      const routineMap = new Map(routines.map((r) => [r.id, r.name]));
      const groups = await prisma.routineRun.groupBy({
        by: ["routineId"],
        where: { routineId: { in: routineIds }, deletedAt: null, ...dateFilter },
        _count: { id: true },
      });
      return {
        series: groups
          .map((g) => ({ label: routineMap.get(g.routineId) ?? g.routineId, value: g._count.id }))
          .sort((a, b) => b.value - a.value),
      };
    }
    case "runs_by_assignee": {
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, deletedAt: null, ...dateFilter },
        select: { id: true },
      });
      const runIds = runs.map((r) => r.id);
      if (runIds.length === 0) return { series: [] };
      const runTasks = await prisma.routineRunTask.findMany({
        where: { runId: { in: runIds }, completedById: { not: null } },
        select: { runId: true, completedBy: { select: PERSON } },
      });
      const byUser = new Map<string, { userId: string; label: string; value: number }>();
      const seenRuns = new Map<string, Set<string>>();
      for (const rt of runTasks) {
        if (!rt.completedBy) continue;
        const uid = rt.completedBy.id;
        if (!seenRuns.has(uid)) seenRuns.set(uid, new Set());
        if (seenRuns.get(uid)!.has(rt.runId)) continue;
        seenRuns.get(uid)!.add(rt.runId);
        const existing = byUser.get(uid);
        if (existing) existing.value++;
        else byUser.set(uid, { userId: uid, label: rt.completedBy.name ?? "Somebody", value: 1 });
      }
      return { series: Array.from(byUser.values()).sort((a, b) => b.value - a.value) };
    }
    case "runs_trend": {
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, deletedAt: null, ...dateFilter },
        select: { createdAt: true },
        orderBy: { createdAt: "asc" },
      });
      const byDay = new Map<string, number>();
      for (const r of runs) {
        const day = r.createdAt.toISOString().slice(0, 10);
        byDay.set(day, (byDay.get(day) ?? 0) + 1);
      }
      return {
        series: [{ name: "Runs", data: Array.from(byDay.entries()).map(([x, y]) => ({ x, y })) }],
      };
    }
    case "completion_rate_by_routine": {
      const routineMap = new Map(routines.map((r) => [r.id, r.name]));
      const series = [];
      for (const rid of routineIds) {
        const total = await prisma.routineRun.count({ where: { routineId: rid, deletedAt: null, ...dateFilter } });
        const done = await prisma.routineRun.count({ where: { routineId: rid, status: "COMPLETED", deletedAt: null, ...dateFilter } });
        series.push({ label: routineMap.get(rid) ?? rid, value: total > 0 ? Math.round((done / total) * 100) : 0 });
      }
      return { series: series.sort((a, b) => b.value - a.value) };
    }
    case "avg_cycle_time_by_routine": {
      const routineMap = new Map(routines.map((r) => [r.id, r.name]));
      const series = [];
      for (const rid of routineIds) {
        const runs = await prisma.routineRun.findMany({
          where: { routineId: rid, status: "COMPLETED", deletedAt: null, ...dateFilter },
          select: { createdAt: true, completedAt: true },
        });
        if (runs.length === 0) continue;
        const totalMs = runs.reduce((sum, r) => r.completedAt ? sum + (r.completedAt.getTime() - r.createdAt.getTime()) : sum, 0);
        const avgHours = Math.round((totalMs / runs.length) / 3600000 * 10) / 10;
        series.push({ label: routineMap.get(rid) ?? rid, value: avgHours });
      }
      return { series: series.sort((a, b) => b.value - a.value) };
    }
    case "runs_completed_by_routine_trend": {
      const routineMap = new Map(routines.map((r) => [r.id, r.name]));
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, status: "COMPLETED", deletedAt: null, ...dateFilter },
        select: { routineId: true, completedAt: true },
        orderBy: { completedAt: "asc" },
      });
      const byRoutine = new Map<string, Map<string, number>>();
      for (const r of runs) {
        if (!r.completedAt) continue;
        const day = r.completedAt.toISOString().slice(0, 10);
        if (!byRoutine.has(r.routineId)) byRoutine.set(r.routineId, new Map());
        const dayMap = byRoutine.get(r.routineId)!;
        dayMap.set(day, (dayMap.get(day) ?? 0) + 1);
      }
      return {
        series: Array.from(byRoutine.entries()).map(([rid, dayMap]) => ({
          name: routineMap.get(rid) ?? rid,
          data: Array.from(dayMap.entries()).map(([x, y]) => ({ x, y })).sort((a, b) => a.x.localeCompare(b.x)),
        })),
      };
    }
    case "runs_by_status_stacked": {
      const routineMap = new Map(routines.map((r) => [r.id, r.name]));
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, deletedAt: null, ...dateFilter, ...ddWhere },
        select: { routineId: true, status: true },
      });
      const categories = routines.map((r) => r.name);
      const statusSet = new Set<string>();
      const matrix = new Map<string, Map<string, number>>();
      for (const r of runs) {
        statusSet.add(r.status);
        const rName = routineMap.get(r.routineId) ?? r.routineId;
        if (!matrix.has(rName)) matrix.set(rName, new Map());
        const m = matrix.get(rName)!;
        m.set(r.status, (m.get(r.status) ?? 0) + 1);
      }
      const stacks = Array.from(statusSet).map((status) => ({
        key: status, label: status, values: categories.map((c) => matrix.get(c)?.get(status) ?? 0),
      }));
      return { categories, stacks } satisfies StackedBarData;
    }
    case "runs_heatmap": {
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, completedAt: { not: null }, deletedAt: null, ...dateFilter, ...ddWhere },
        select: { completedAt: true },
      });
      const grid = new Map<string, number>();
      let maxValue = 0;
      for (const r of runs) {
        if (!r.completedAt) continue;
        const d = r.completedAt;
        const key = `${d.getDay()}-${d.getHours()}`;
        const val = (grid.get(key) ?? 0) + 1;
        grid.set(key, val);
        if (val > maxValue) maxValue = val;
      }
      const cells: Array<{ day: number; hour: number; value: number }> = [];
      for (let day = 0; day < 7; day++) {
        for (let hour = 0; hour < 24; hour++) {
          cells.push({ day, hour, value: grid.get(`${day}-${hour}`) ?? 0 });
        }
      }
      return { cells, maxValue } satisfies HeatmapData;
    }
    case "runs_completed_leaderboard": {
      const runs = await prisma.routineRun.findMany({
        where: { routineId: { in: routineIds }, deletedAt: null, ...dateFilter, ...ddWhere },
        select: { id: true },
      });
      const runIds = runs.map((r) => r.id);
      if (runIds.length === 0) return { entries: [] };
      const runTasks = await prisma.routineRunTask.findMany({
        where: { runId: { in: runIds }, completedById: { not: null } },
        select: { runId: true, completedBy: { select: PERSON } },
      });
      const byUser = new Map<string, { userId: string; name: string; value: number }>();
      const seenRuns = new Map<string, Set<string>>();
      for (const rt of runTasks) {
        if (!rt.completedBy) continue;
        const uid = rt.completedBy.id;
        if (!seenRuns.has(uid)) seenRuns.set(uid, new Set());
        if (seenRuns.get(uid)!.has(rt.runId)) continue;
        seenRuns.get(uid)!.add(rt.runId);
        const existing = byUser.get(uid);
        if (existing) existing.value++;
        else byUser.set(uid, { userId: uid, name: rt.completedBy.name ?? "Somebody", value: 1 });
      }
      const sorted = Array.from(byUser.values()).sort((a, b) => b.value - a.value);
      let rank = 0;
      let lastVal = -1;
      const entries = sorted.map((e) => {
        if (e.value !== lastVal) { rank++; lastVal = e.value; }
        return { rank, ...e };
      });
      return { entries } satisfies LeaderboardData;
    }
    default:
      break;
  }

  // Data-collection field metrics (metric starts with "field:")
  if (config.metric.startsWith("field:")) {
    return queryFieldMetric(prisma, routineIds, config);
  }

  // Pivot table — also return line chart series format for LINE_CHART widgets
  if (config.metric === "pivot" && config.pivotColumns) {
    if (options.onTypedLabels && (await groupsByTypedText(prisma, routineIds, config))) options.onTypedLabels();
    const pivotResult = await queryPivotTable(prisma, routineIds, config);
    // Also generate line chart series from pivot data for LINE_CHART compatibility
    const dateDim = config.pivotGroupBy?.find((d) =>
      d.dimension === "submission_date" || d.dimension === "run_date" || d.dimension.startsWith("field_date:")
    );
    if (dateDim && config.pivotColumns.length > 0) {
      const series = config.pivotColumns.map((col) => ({
        name: col.field,
        data: pivotResult.rows
          .filter((row) => row[dateDim.dimension] && row[dateDim.dimension] !== "(no date)")
          .map((row) => ({
            x: String(row[dateDim.dimension]),
            y: typeof row[col.field] === "number" ? row[col.field] as number : 0,
          }))
          .sort((a, b) => a.x.localeCompare(b.x)),
      }));
      return { ...pivotResult, series, targetLine: config.targetLine };
    }
    return pivotResult;
  }

  // Calculation trend
  if (config.metric === "calculation_trend") {
    return queryCalculationTrend(prisma, routineIds, config);
  }

  return { value: 0, label: config.metric };
}

async function queryFieldMetric(
  prisma: PrismaClient,
  routineIds: string[],
  config: WidgetConfig,
): Promise<LineChartData> {
  const fieldName = config.metric.replace("field:", "");
  const runTasks = await prisma.routineRunTask.findMany({
    where: {
      ...(config.routineStepId ? { routineTaskId: config.routineStepId } : {}),
      run: completedRunsInRange(routineIds, config),
      completedAt: { not: null },
    },
    select: {
      completionData: true,
      completedAt: true,
      run: { select: { id: true } },
    },
    orderBy: { completedAt: "asc" },
  });

  // Merge run tasks by run ID so cross-step fields are available
  const mergedByRun = new Map<string, { cd: Record<string, unknown>; completedAt: Date }>();
  for (const rt of runTasks) {
    let cd = rt.completionData as Record<string, unknown> | string | null;
    if (typeof cd === "string") { try { cd = JSON.parse(cd) as Record<string, unknown>; } catch { cd = null; } }
    if (!cd || typeof cd !== "object") continue;
    const runId = rt.run.id;
    if (!mergedByRun.has(runId)) {
      mergedByRun.set(runId, { cd: {}, completedAt: rt.completedAt! });
    }
    const merged = mergedByRun.get(runId)!;
    Object.assign(merged.cd, cd);
    if (rt.completedAt! > merged.completedAt) merged.completedAt = rt.completedAt!;
  }

  // Determine x-axis: use field_date dimension if configured, otherwise completedAt
  const dateFieldName = dateFieldOf(config);

  const data: Array<{ x: string; y: number }> = [];
  for (const [, { cd, completedAt }] of mergedByRun) {
    if (!isInRange(config, cd, completedAt)) continue;
    const val = cd[fieldName];
    const numVal = typeof val === "number" ? val : typeof val === "string" ? parseFloat(val) : NaN;
    if (Number.isNaN(numVal)) continue;

    let xVal: string;
    if (dateFieldName && cd[dateFieldName]) {
      const dateStr = String(cd[dateFieldName]);
      const d = new Date(dateStr);
      xVal = !isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : completedAt.toISOString().slice(0, 10);
    } else {
      xVal = completedAt.toISOString().slice(0, 10);
    }
    data.push({ x: xVal, y: numVal });
  }

  data.sort((a, b) => a.x.localeCompare(b.x));

  return {
    series: [{ name: fieldName, data }],
    targetLine: config.targetLine,
  };
}

const RUN_DIMENSIONS = new Set(["submission_date", "run_date", "assignee"]);
const FIXED_LABEL_FIELDS = new Set(["select", "number", "date", "datetime"]);

/** Whether a pivot table groups by a collected field that people fill in freely, or whose kind is not known. */
async function groupsByTypedText(prisma: PrismaClient, routineIds: string[], config: WidgetConfig): Promise<boolean> {
  const names = (config.pivotGroupBy ?? [])
    .filter((dim) => !RUN_DIMENSIONS.has(dim.dimension))
    .map((dim) => dim.dimension.replace("field_date:", ""));
  if (names.length === 0) return false;
  const steps = await prisma.routineTask.findMany({ where: { routineId: { in: routineIds } }, select: { config: true } });
  const fields = steps.flatMap((step) => {
    const found = (step.config as { fields?: unknown } | null)?.fields;
    return Array.isArray(found) ? (found as Array<{ name?: string; type?: string }>) : [];
  });
  return names.some((name) => {
    const same = fields.filter((field) => field.name === name);
    return same.length === 0 || same.some((field) => !FIXED_LABEL_FIELDS.has(field.type ?? ""));
  });
}

async function queryPivotTable(
  prisma: PrismaClient,
  routineIds: string[],
  config: WidgetConfig,
): Promise<PivotTableData> {
  const runTasks = await prisma.routineRunTask.findMany({
    where: {
      ...(config.routineStepId ? { routineTaskId: config.routineStepId } : {}),
      run: completedRunsInRange(routineIds, config),
      completedAt: { not: null },
    },
    select: {
      completionData: true,
      completedAt: true,
      run: { select: { id: true, createdAt: true } },
      completedBy: { select: PERSON },
    },
    orderBy: { completedAt: "asc" },
  });

  const pivotCols = config.pivotColumns ?? [];
  const groupDims = config.pivotGroupBy ?? [{ dimension: "run_date", granularity: "day" }];

  // Merge all run tasks from the same run into one combined data object
  // This is critical because each step (SMS Balance, Delivery Rate, Date) is a separate run task
  type MergedRun = { cd: Record<string, unknown>; completedAt: Date; runCreatedAt: Date; completedBy: { id: string; name: string | null } | null };
  const mergedByRun = new Map<string, MergedRun>();

  for (const rt of runTasks) {
    let cd = rt.completionData as Record<string, unknown> | string | null;
    if (typeof cd === "string") { try { cd = JSON.parse(cd); } catch { cd = null; } }
    if (!cd || typeof cd !== "object") continue;

    const runId = rt.run.id;
    if (!mergedByRun.has(runId)) {
      mergedByRun.set(runId, { cd: {}, completedAt: rt.completedAt!, runCreatedAt: rt.run.createdAt, completedBy: rt.completedBy });
    }
    const merged = mergedByRun.get(runId)!;
    Object.assign(merged.cd, cd);
    if (rt.completedAt! > merged.completedAt) merged.completedAt = rt.completedAt!;
  }

  // Build grouping key per merged run
  type AggBucket = Record<string, number[]>;
  const buckets = new Map<string, { parts: string[]; values: AggBucket }>();
  const people = new Map<string, Set<string>>();

  for (const [, { cd, completedAt, runCreatedAt, completedBy }] of mergedByRun) {
    if (!isInRange(config, cd, completedAt)) continue;
    const rt = { completionData: cd, completedAt, run: { id: "", createdAt: runCreatedAt }, completedBy };

    const groupParts: string[] = [];
    for (const dim of groupDims) {
      if (dim.dimension === "submission_date") {
        const d = completedAt;
        if (dim.granularity === "month") groupParts.push(d.toISOString().slice(0, 7));
        else if (dim.granularity === "week") {
          const weekStart = new Date(d);
          weekStart.setDate(weekStart.getDate() - weekStart.getDay());
          groupParts.push(weekStart.toISOString().slice(0, 10));
        } else if (dim.granularity === "day") {
          groupParts.push(d.toISOString().slice(0, 10));
        } else {
          // No granularity = full datetime
          groupParts.push(d.toISOString().slice(0, 16));
        }
      } else if (dim.dimension === "run_date") {
        const d = runCreatedAt;
        if (dim.granularity === "month") groupParts.push(d.toISOString().slice(0, 7));
        else if (dim.granularity === "week") {
          const weekStart = new Date(d);
          weekStart.setDate(weekStart.getDate() - weekStart.getDay());
          groupParts.push(weekStart.toISOString().slice(0, 10));
        } else groupParts.push(d.toISOString().slice(0, 10));
      } else if (dim.dimension === "assignee") {
        const label = completedBy ? (completedBy.name ?? "Somebody") : "Unassigned";
        groupParts.push(label);
        if (completedBy) people.set(label, (people.get(label) ?? new Set()).add(completedBy.id));
      } else if (dim.dimension.startsWith("field_date:")) {
        // Date/datetime field from collected data — used as a time dimension
        const fieldName = dim.dimension.replace("field_date:", "");
        const rawVal = cd[fieldName];
        if (typeof rawVal === "string" && rawVal) {
          const d = new Date(rawVal);
          if (!isNaN(d.getTime())) {
            if (dim.granularity === "month") groupParts.push(d.toISOString().slice(0, 7));
            else if (dim.granularity === "week") {
              const weekStart = new Date(d);
              weekStart.setDate(weekStart.getDate() - weekStart.getDay());
              groupParts.push(weekStart.toISOString().slice(0, 10));
            } else if (dim.granularity === "day") {
              groupParts.push(d.toISOString().slice(0, 10));
            } else {
              groupParts.push(rawVal.slice(0, 16));
            }
          } else {
            groupParts.push(String(rawVal));
          }
        } else {
          groupParts.push("(no date)");
        }
      } else {
        // Category field (text, select, or unknown) from collected data
        const dimVal = cd[dim.dimension];
        groupParts.push(typeof dimVal === "string" ? dimVal : String(dimVal ?? ""));
      }
    }
    const groupKey = groupParts.join(" | ");

    if (!buckets.has(groupKey)) {
      const bucket: AggBucket = {};
      for (const col of pivotCols) bucket[col.field] = [];
      buckets.set(groupKey, { parts: groupParts, values: bucket });
    }
    const bucket = buckets.get(groupKey)!.values;
    for (const col of pivotCols) {
      const raw = cd[col.field];
      const num = typeof raw === "number" ? raw : typeof raw === "string" ? parseFloat(raw) : NaN;
      if (!Number.isNaN(num)) bucket[col.field]!.push(num);
    }
  }

  // Aggregate
  const rows: Array<Record<string, unknown>> = [];
  const totals: Record<string, number> = {};

  for (const [groupKey, { parts: groupParts, values: bucket }] of buckets) {
    const row: Record<string, unknown> = {};
    // Set group dimension values on the row using the dimension keys
    for (let i = 0; i < groupDims.length; i++) {
      row[groupDims[i]!.dimension] = groupParts[i] ?? groupKey;
    }
    if (groupDims.length === 0) row["_group"] = groupKey;
    for (const col of pivotCols) {
      const vals = bucket[col.field] ?? [];
      let agg = 0;
      if (vals.length > 0) {
        switch (col.aggregation) {
          case "sum": agg = vals.reduce((s, v) => s + v, 0); break;
          case "avg": agg = vals.reduce((s, v) => s + v, 0) / vals.length; break;
          case "min": agg = Math.min(...vals); break;
          case "max": agg = Math.max(...vals); break;
          case "count": agg = vals.length; break;
        }
      }
      agg = Math.round(agg * 100) / 100;
      row[col.field] = agg;
      totals[col.field] = (totals[col.field] ?? 0) + agg;
    }
    rows.push(row);
  }

  return {
    columns: pivotCols.map((c) => ({ key: c.field, label: c.field, aggregation: c.aggregation })),
    groupColumns: groupDims.map((d) => ({ key: d.dimension, label: d.dimension })),
    rows,
    totals,
    ...(people.size > 0
      ? { people: Object.fromEntries([...people].map(([label, ids]) => [label, [...ids]])) }
      : {}),
  };
}

async function queryCalculationTrend(
  prisma: PrismaClient,
  routineIds: string[],
  config: WidgetConfig,
): Promise<LineChartData> {
  const runTasks = await prisma.routineRunTask.findMany({
    where: {
      ...(config.routineStepId ? { routineTaskId: config.routineStepId } : {}),
      run: completedRunsInRange(routineIds, config),
      completedAt: { not: null },
    },
    select: {
      completionData: true,
      completedAt: true,
    },
    orderBy: { completedAt: "asc" },
  });

  const data = runTasks
    .map((rt) => {
      const cd = rt.completionData as Record<string, unknown> | null;
      const result = typeof cd?.["result"] === "number" ? cd["result"] : NaN;
      if (Number.isNaN(result)) return null;
      return { x: rt.completedAt!.toISOString().slice(0, 10), y: result as number };
    })
    .filter(Boolean) as Array<{ x: string; y: number }>;

  return {
    series: [{ name: "Calculation result", data }],
    targetLine: config.targetLine,
  };
}
