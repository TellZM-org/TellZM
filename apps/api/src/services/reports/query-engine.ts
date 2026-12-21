import type { PrismaClient } from "@prisma/client";
import type { WidgetConfig, ReportDataResponse, WidgetDataResult, LineChartData, CalculatedData } from "@axon/shared-types";
import { queryProjectMetric } from "./data-sources/projects.source.js";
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
): Promise<unknown> {
  switch (config.sourceKind) {
    case "projects":
      return queryProjectMetric(prisma, workspaceId, userId, config);
    case "routines":
      return queryRoutineMetric(prisma, workspaceId, userId, config);
    case "processes":
      return queryProcessMetric(prisma, workspaceId, userId, config);
    case "data_tables":
      return queryDataTableMetric(prisma, workspaceId, userId, config);
    default:
      throw new Error(`Unknown source kind: ${config.sourceKind}`);
  }
}

async function queryCrossSource(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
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
      const result = await queryMetric(prisma, workspaceId, userId, subConfig);
      const r = result as { series?: Array<{ name: string; data: Array<{ x: string; y: number }> }> };
      return r.series ?? [];
    }),
  );
  return { series: seriesResults.flat() };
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

export async function executeReportQueries(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  widgetConfigs: WidgetQueryInput[],
): Promise<ReportDataResponse> {
  const calculated: WidgetQueryInput[] = [];
  const regular: WidgetQueryInput[] = [];
  for (const wc of widgetConfigs) {
    if (wc.config.formula) calculated.push(wc);
    else regular.push(wc);
  }

  const results = await Promise.allSettled(
    regular.map(async ({ widgetId, config }): Promise<WidgetDataResult> => {
      try {
        let data: unknown;
        if (config.crossSourceConfigs?.length) {
          data = await queryCrossSource(prisma, workspaceId, userId, config);
        } else {
          data = await queryMetric(prisma, workspaceId, userId, config);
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
    allResults.push({ widgetId, status: data.error ? "error" : "ok", data, error: data.error });
  }

  return { widgets: allResults };
}
