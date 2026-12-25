import type { PrismaClient } from "@prisma/client";
import type { WidgetConfig, ReportDataResponse, WidgetDataResult, LineChartData, CalculatedData } from "@axon/shared-types";
import { queryProjectMetric, type MetricOptions } from "./data-sources/projects.source.js";
import { queryRoutineMetric } from "./data-sources/routines.source.js";
import { queryProcessMetric } from "./data-sources/processes.source.js";
import { queryDataTableMetric } from "./data-sources/data-tables.source.js";

type WidgetQueryInput = {
  widgetId: string;
  config: WidgetConfig;
};

async function queryMetric(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
  options: MetricOptions = {},
): Promise<unknown> {
  switch (config.sourceKind) {
    case "projects":
      return queryProjectMetric(prisma, workspaceId, userId, config, options);
    case "routines":
      return queryRoutineMetric(prisma, workspaceId, userId, config, options);
    case "processes":
      return queryProcessMetric(prisma, workspaceId, userId, config, options);
    case "data_tables":
      return queryDataTableMetric(prisma, workspaceId, userId, config, options);
    default:
      throw new Error(`Unknown source kind: ${config.sourceKind}`);
  }
}

async function queryCrossSource(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
  options: MetricOptions = {},
): Promise<LineChartData> {
  const configs = config.crossSourceConfigs ?? [];
  const seriesResults = await Promise.all(
    configs.slice(0, 2).map(async (cs) => {
      const subConfig: WidgetConfig = {
        ...config,
        sourceKind: cs.sourceKind,
        metric: cs.metric,
        sourceIds: cs.sourceIds,
        dataTableId: cs.dataTableId ?? config.dataTableId,
        crossSourceConfigs: undefined,
      };
      const result = await queryMetric(prisma, workspaceId, userId, subConfig, options);
      const r = result as { series?: Array<{ name: string; data: Array<{ x: string; y: number }> }> };
      return r.series ?? [];
    }),
  );
  return { series: seriesResults.flat() };
}

/** The tiles a formula refers to, written as `$<tile id>`. */
export function tilesOfFormula(formula: string): string[] {
  return [...formula.matchAll(/\$([a-zA-Z0-9_-]+)/g)].map((match) => match[1]!);
}

function evaluateFormula(
  formula: string,
  resolvedWidgets: Map<string, WidgetDataResult>,
): CalculatedData {
  let expr = formula;
  const refPattern = /\$([a-zA-Z0-9_-]+)/g;
  let match;
  while ((match = refPattern.exec(formula)) !== null) {
    const widgetId = match[1]!;
    const widget = resolvedWidgets.get(widgetId);
    if (!widget || widget.status === "error") {
      return { value: null, label: formula, error: `Depends on failed widget ${widgetId}` };
    }
    const data = widget.data as { value?: number } | undefined;
    const val = typeof data?.value === "number" ? data.value : NaN;
    if (isNaN(val)) {
      return { value: null, label: formula, error: `Widget ${widgetId} has no numeric value` };
    }
    expr = expr.replace(match[0], String(val));
  }
  if (!/^[0-9.\s+\-*/()]+$/.test(expr)) {
    return { value: null, label: formula, error: "Invalid formula characters" };
  }
  try {
    const result = new Function(`return (${expr})`)() as number;
    if (!isFinite(result)) {
      return { value: null, label: formula, error: "Division by zero" };
    }
    return { value: Math.round(result * 100) / 100, label: formula };
  } catch {
    return { value: null, label: formula, error: "Evaluation error" };
  }
}

export type SnapshotQueries = { response: ReportDataResponse; projects: Map<string, string[]>; typedLabels: Set<string> };

export async function executeReportQueries(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  widgetConfigs: WidgetQueryInput[],
): Promise<ReportDataResponse> {
  return (await runReportQueries(prisma, workspaceId, userId, widgetConfigs, {})).response;
}

/**
 * The same queries for a snapshot: also says which projects each figure includes, and leaves out the small line of
 * number tiles. A tile whose figures belong to no project has no entry. `typedLabels` names the tiles whose labels are
 * text that people typed.
 */
export async function executeSnapshotQueries(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  widgetConfigs: WidgetQueryInput[],
): Promise<SnapshotQueries> {
  return runReportQueries(prisma, workspaceId, userId, widgetConfigs, { withoutTrendLine: true });
}

async function runReportQueries(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  widgetConfigs: WidgetQueryInput[],
  options: { withoutTrendLine?: boolean },
): Promise<SnapshotQueries> {
  const projects = new Map<string, Set<string>>();
  const typedLabels = new Set<string>();
  const addProjects = (widgetId: string, ids: Iterable<string>) => {
    const known = projects.get(widgetId) ?? new Set<string>();
    for (const id of ids) known.add(id);
    projects.set(widgetId, known);
  };

  const calculated: WidgetQueryInput[] = [];
  const regular: WidgetQueryInput[] = [];
  for (const wc of widgetConfigs) {
    if (wc.config.formula) calculated.push(wc);
    else regular.push(wc);
  }

  const results = await Promise.allSettled(
    regular.map(async ({ widgetId, config }): Promise<WidgetDataResult> => {
      const metricOptions: MetricOptions = {
        ...options,
        onProjects: (ids) => addProjects(widgetId, ids),
        onTypedLabels: () => typedLabels.add(widgetId),
      };
      try {
        let data: unknown;
        if (config.crossSourceConfigs?.length) {
          data = await queryCrossSource(prisma, workspaceId, userId, config, metricOptions);
        } else {
          data = await queryMetric(prisma, workspaceId, userId, config, metricOptions);
        }
        return { widgetId, status: "ok", data };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        return { widgetId, status: "error", error: message };
      }
    }),
  );

  const resolvedMap = new Map<string, WidgetDataResult>();
  const allResults: WidgetDataResult[] = results.map((r) => {
    const wd = r.status === "fulfilled"
      ? r.value
      : { widgetId: "unknown", status: "error" as const, error: "Query execution failed" };
    resolvedMap.set(wd.widgetId, wd);
    return wd;
  });

  for (const { widgetId, config } of calculated) {
    const data = evaluateFormula(config.formula!, resolvedMap);
    // A formula includes the projects of every tile it refers to; an empty list says that there are none.
    addProjects(widgetId, tilesOfFormula(config.formula!).flatMap((id) => [...(projects.get(id) ?? [])]));
    allResults.push({ widgetId, status: data.error ? "error" : "ok", data, error: data.error });
  }

  return {
    response: { widgets: allResults },
    projects: new Map([...projects].map(([widgetId, ids]) => [widgetId, [...ids].sort()])),
    typedLabels,
  };
}
