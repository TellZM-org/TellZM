import type { PrismaClient } from "@prisma/client";
import { csvText, type WidgetConfig } from "@axon/shared-types";
import { executeReportQueries } from "./query-engine.js";

function toCsvRow(values: string[]): string {
  return values.map((v) => `"${csvText(v).replace(/"/g, '""')}"`).join(",");
}

function widgetDataToCsv(widgetType: string, data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const d = data as Record<string, unknown>;

  if (widgetType === "NUMBER_TILE" || widgetType === "PROGRESS_BAR") {
    const label = String(d["label"] ?? "Value");
    const value = String(d["value"] ?? 0);
    return toCsvRow([label]) + "\n" + toCsvRow([value]);
  }

  if (widgetType === "BAR_CHART" || widgetType === "PIE_CHART") {
    const series = (d["series"] ?? []) as Array<{ label: string; value: number }>;
    const rows = [toCsvRow(["Label", "Value"])];
    for (const s of series) rows.push(toCsvRow([s.label, String(s.value)]));
    return rows.join("\n");
  }

  if (widgetType === "LINE_CHART" || widgetType === "CALCULATION_TREND") {
    const series = (d["series"] ?? []) as Array<{ name: string; data: Array<{ x: string; y: number }> }>;
    if (series.length === 0) return "";
    const headers = ["Date", ...series.map((s) => s.name)];
    const allDates = new Set<string>();
    for (const s of series) for (const pt of s.data) allDates.add(pt.x);
    const dates = Array.from(allDates).sort();
    const rows = [toCsvRow(headers)];
    for (const date of dates) {
      const vals = [date, ...series.map((s) => {
        const pt = s.data.find((p) => p.x === date);
        return pt ? String(pt.y) : "";
      })];
      rows.push(toCsvRow(vals));
    }
    return rows.join("\n");
  }

  if (widgetType === "DATA_TABLE" || widgetType === "PIVOT_TABLE") {
    const columns = (d["columns"] ?? d["groupColumns"] ?? []) as Array<{ key: string; label: string }>;
    const allCols = [
      ...((d["groupColumns"] ?? []) as Array<{ key: string; label: string }>),
      ...((d["columns"] ?? []) as Array<{ key: string; label: string }>),
    ];
    const dataRows = (d["rows"] ?? []) as Array<Record<string, unknown>>;
    const headers = allCols.map((c) => c.label);
    const rows = [toCsvRow(headers)];
    for (const row of dataRows) {
      rows.push(toCsvRow(allCols.map((c) => String(row[c.key] ?? row["_group"] ?? ""))));
    }
    return rows.join("\n");
  }

  return "";
}

export async function exportCsvArchive(
  prisma: PrismaClient,
  reportId: string,
  userId: string,
): Promise<{ error: string; message: string } | { data: { files: Array<{ name: string; content: string }> } }> {
  const report = await prisma.report.findUnique({
    where: { id: reportId },
    include: { widgets: true },
  });
  if (!report) return { error: "NOT_FOUND", message: "Report not found" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: report.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };

  const widgetConfigs = report.widgets.map((w) => ({
    widgetId: w.id,
    config: w.config as unknown as WidgetConfig,
  }));

  const queryResult = await executeReportQueries(
    prisma,
    report.workspaceId,
    userId,
    widgetConfigs,
  );

  const files: Array<{ name: string; content: string }> = [];
  for (const widget of report.widgets) {
    const result = queryResult.widgets.find((r) => r.widgetId === widget.id);
    if (!result || result.status !== "ok") continue;
    const csv = widgetDataToCsv(widget.widgetType, result.data);
    if (csv) {
      const safeName = widget.title.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 50);
      files.push({ name: `${safeName}.csv`, content: csv });
    }
  }

  return { data: { files } };
}
