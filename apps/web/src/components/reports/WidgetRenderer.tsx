"use client";

import type { JSX } from "react";
import { Loader2, AlertTriangle, CircleSlash, EyeOff, Settings } from "lucide-react";
import type { ReportSnapshotTileStatus, WidgetDataResult } from "@axon/shared-types";
import dynamic from "next/dynamic";

// Lazy-load all widget components with ssr:false to prevent Recharts SSR crashes.
// Each uses a named export so we extract via .then(m => ({ default: m.X })).
const NumberTile = dynamic(() => import("./widgets/NumberTile").then((m) => ({ default: m.NumberTile })), { ssr: false });
const BarChartWidget = dynamic(() => import("./widgets/BarChartWidget").then((m) => ({ default: m.BarChartWidget })), { ssr: false });
const LineChartWidget = dynamic(() => import("./widgets/LineChartWidget").then((m) => ({ default: m.LineChartWidget })), { ssr: false });
const PieChartWidget = dynamic(() => import("./widgets/PieChartWidget").then((m) => ({ default: m.PieChartWidget })), { ssr: false });
const DataTableWidget = dynamic(() => import("./widgets/DataTableWidget").then((m) => ({ default: m.DataTableWidget })), { ssr: false });
const ProgressBarWidget = dynamic(() => import("./widgets/ProgressBarWidget").then((m) => ({ default: m.ProgressBarWidget })), { ssr: false });
const PivotTableWidget = dynamic(() => import("./widgets/PivotTableWidget").then((m) => ({ default: m.PivotTableWidget })), { ssr: false });
const CalculationTrendWidget = dynamic(() => import("./widgets/CalculationTrendWidget").then((m) => ({ default: m.CalculationTrendWidget })), { ssr: false });
const StackedBarWidget = dynamic(() => import("./widgets/StackedBarWidget").then((m) => ({ default: m.StackedBarWidget })), { ssr: false });
const HeatmapWidget = dynamic(() => import("./widgets/HeatmapWidget").then((m) => ({ default: m.HeatmapWidget })), { ssr: false });
const BurndownWidget = dynamic(() => import("./widgets/BurndownWidget").then((m) => ({ default: m.BurndownWidget })), { ssr: false });
const GoalTrackerWidget = dynamic(() => import("./widgets/GoalTrackerWidget").then((m) => ({ default: m.GoalTrackerWidget })), { ssr: false });
const LeaderboardWidget = dynamic(() => import("./widgets/LeaderboardWidget").then((m) => ({ default: m.LeaderboardWidget })), { ssr: false });
const CalculatedWidget = dynamic(() => import("./widgets/CalculatedWidget").then((m) => ({ default: m.CalculatedWidget })), { ssr: false });

type Props = {
  widgetId: string;
  widgetType: string;
  title: string;
  isConfigured: boolean;
  dataResult: WidgetDataResult | undefined;
  isLoading: boolean;
  onConfigure: () => void;
  /** The goal of a goal tracker, from the widget's settings. */
  goal?: number;
  /** Set on a past day (spec 084) when there is no figure to draw. */
  savedState?: Exclude<ReportSnapshotTileStatus, "ok">;
};

const SAVED_STATE_TEXT: Record<Exclude<ReportSnapshotTileStatus, "ok">, string> = {
  hidden: "Hidden: this figure includes a project you do not have access to.",
  not_saved: "Not saved: lists of single records, charts grouped by typed text and very large tables have no history.",
  error: "This figure could not be calculated on this day.",
};

export function WidgetRenderer({
  widgetId,
  widgetType,
  title,
  isConfigured,
  dataResult,
  isLoading,
  onConfigure,
  goal,
  savedState,
}: Props) {
  const isUnsaved = widgetId.startsWith("widget_");
  if (savedState) {
    const Icon = savedState === "hidden" ? EyeOff : savedState === "error" ? AlertTriangle : CircleSlash;
    return (
      <div className="h-full flex flex-col overflow-hidden">
        <div className="px-3 pt-2 pb-1 text-xs font-medium text-text-muted truncate">{title}</div>
        <div className="flex-1 flex flex-col items-center justify-center text-text-muted gap-2 p-4">
          <Icon size={20} aria-hidden />
          <p className="text-xs text-center max-w-[240px]">{SAVED_STATE_TEXT[savedState]}</p>
        </div>
      </div>
    );
  }
  if (!isConfigured) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-text-muted gap-2 p-4">
        <Settings size={24} className="opacity-40" />
        <p className="text-xs">Configure this widget</p>
        <button
          onClick={onConfigure}
          className="px-3 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover"
        >
          Configure
        </button>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!dataResult || dataResult.status === "error") {
    if (isUnsaved) {
      return (
        <div className="h-full flex flex-col items-center justify-center text-text-muted gap-2 p-4">
          <p className="text-xs text-center max-w-[200px]">Save the report to see its data</p>
        </div>
      );
    }
    const errorMsg = dataResult?.error ?? "Failed to load data";
    const isSourceDeleted = errorMsg.includes("no longer available") || errorMsg.includes("not found");
    return (
      <div className="h-full flex flex-col items-center justify-center text-text-muted gap-2 p-4">
        <AlertTriangle size={20} className={isSourceDeleted ? "text-warning" : "text-danger"} />
        <p className="text-xs text-center max-w-[200px]">
          {isSourceDeleted ? "Data source no longer available" : errorMsg}
        </p>
        {isSourceDeleted && (
          <button
            onClick={onConfigure}
            className="px-3 py-1 text-xs border border-border rounded hover:text-text"
          >
            Reconfigure
          </button>
        )}
      </div>
    );
  }

  const data = (dataResult.data ?? {}) as Record<string, unknown>;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-3 pt-2 pb-1 text-xs font-medium text-text-muted truncate">{title}</div>
      <div className="flex-1 min-h-0 px-2 pb-2">
        {renderByType(widgetType, data, goal)}
      </div>
    </div>
  );
}

/** A breakdown (a name and a number per line) as the rows of a table. */
function BreakdownTable({ series }: { series: Array<Record<string, unknown>> }) {
  return (
    <DataTableWidget
      columns={[
        { key: "label", label: "Name" },
        { key: "value", label: "Value" },
      ]}
      rows={series}
    />
  );
}

function breakdownOf(data: Record<string, unknown>): Array<Record<string, unknown>> | null {
  const series = data["series"];
  if (!Array.isArray(series)) return null;
  const lines = series as Array<Record<string, unknown>>;
  return lines.every((line) => "label" in line && "value" in line) ? lines : null;
}

function renderByType(widgetType: string, data: Record<string, unknown>, goal?: number) {
  try {
    switch (widgetType) {
      case "NUMBER_TILE":
        return <NumberTile value={Number(data["value"] ?? 0)} label={String(data["label"] ?? "")} trend={data["trend"] as { direction: "up" | "down" | "flat"; pct: number } | undefined} sparkline={Array.isArray(data["sparkline"]) ? data["sparkline"] as number[] : undefined} deltaPercent={data["deltaPercent"] as number | undefined} direction={data["direction"] as "up" | "down" | "flat" | "new" | undefined} />;
      case "BAR_CHART": {
        const barSeries = Array.isArray(data["series"]) ? data["series"] as Array<Record<string, unknown>> : [];
        const matchesBar = barSeries.length === 0 || ("label" in (barSeries[0] ?? {}) && "value" in (barSeries[0] ?? {}));
        if (!matchesBar) {
          const fb = renderByDataShape(data);
          if (fb) return fb;
        }
        return <BarChartWidget series={barSeries as Array<{ label: string; value: number }>} />;
      }
      case "LINE_CHART": {
        const lineSeries = Array.isArray(data["series"]) ? data["series"] as Array<Record<string, unknown>> : null;
        const matchesLine = lineSeries && (lineSeries.length === 0 || ("name" in (lineSeries[0] ?? {}) && "data" in (lineSeries[0] ?? {})));
        if (!matchesLine) {
          // Data isn't a line series — try to render whatever we got (e.g. number tile with sparkline).
          const fb = renderByDataShape(data);
          if (fb) return fb;
        }
        return <LineChartWidget series={(lineSeries ?? []) as Array<{ name: string; data: Array<{ x: string; y: number }> }>} targetLine={data["targetLine"] as number | undefined} />;
      }
      case "PIE_CHART": {
        const pieSeries = Array.isArray(data["series"]) ? data["series"] as Array<Record<string, unknown>> : [];
        const matchesPie = pieSeries.length === 0 || ("label" in (pieSeries[0] ?? {}) && "value" in (pieSeries[0] ?? {}));
        if (!matchesPie) {
          const fb = renderByDataShape(data);
          if (fb) return fb;
        }
        return <PieChartWidget series={pieSeries as Array<{ label: string; value: number }>} />;
      }
      case "DATA_TABLE": {
        if (Array.isArray(data["columns"]) && Array.isArray(data["rows"])) {
          return <DataTableWidget columns={data["columns"] as Array<{ key: string; label: string }>} rows={data["rows"] as Array<Record<string, unknown>>} />;
        }
        const lines = breakdownOf(data);
        return lines ? <BreakdownTable series={lines} /> : renderByDataShape(data);
      }
      case "PROGRESS_BAR":
        return <ProgressBarWidget value={Number(data["value"] ?? 0)} max={Number(data["max"] ?? 100)} label={String(data["label"] ?? "")} />;
      case "PIVOT_TABLE": {
        const lines = breakdownOf(data);
        if (lines) return <BreakdownTable series={lines} />;
        return <PivotTableWidget columns={Array.isArray(data["columns"]) ? data["columns"] as Array<{ key: string; label: string; aggregation: string }> : []} groupColumns={Array.isArray(data["groupColumns"]) ? data["groupColumns"] as Array<{ key: string; label: string }> : []} rows={Array.isArray(data["rows"]) ? data["rows"] as Array<Record<string, unknown>> : []} totals={data["totals"] as Record<string, number> | undefined} />;
      }
      case "CALCULATION_TREND":
        return <CalculationTrendWidget series={Array.isArray(data["series"]) ? data["series"] as Array<{ name: string; data: Array<{ x: string; y: number }> }> : []} targetLine={data["targetLine"] as number | undefined} />;
      case "STACKED_BAR":
        return <StackedBarWidget categories={Array.isArray(data["categories"]) ? data["categories"] as string[] : []} stacks={Array.isArray(data["stacks"]) ? data["stacks"] as Array<{ key: string; label: string; color?: string; values: number[] }> : []} />;
      case "HEATMAP":
        return <HeatmapWidget cells={Array.isArray(data["cells"]) ? data["cells"] as Array<{ day: number; hour: number; value: number }> : []} maxValue={Number(data["maxValue"] ?? 1)} />;
      case "BURNDOWN":
        return <BurndownWidget series={Array.isArray(data["series"]) ? data["series"] as Array<{ name: string; data: Array<{ x: string; y: number }> }> : []} totalTasks={Number(data["totalTasks"] ?? 0)} completedTasks={Number(data["completedTasks"] ?? 0)} />;
      case "GOAL_TRACKER": {
        const current = Number(data["current"] ?? data["value"] ?? 0);
        const target = Number(data["target"] ?? goal ?? 100);
        const percentage = Number(data["percentage"] ?? (target > 0 ? (current / target) * 100 : 0));
        return <GoalTrackerWidget current={current} target={target} percentage={percentage} burnUp={Array.isArray(data["burnUp"]) ? data["burnUp"] as Array<{ x: string; y: number }> : []} velocity={Number(data["velocity"] ?? 0)} label={String(data["label"] ?? "")} projectedDate={data["projectedDate"] as string | undefined} />;
      }
      case "LEADERBOARD":
        return <LeaderboardWidget entries={Array.isArray(data["entries"]) ? data["entries"] as Array<{ rank: number; userId: string; name: string; value: number }> : []} />;
      case "CALCULATED":
        return <CalculatedWidget value={data["value"] as number | null} label={String(data["label"] ?? "")} error={data["error"] as string | undefined} />;
      default:
        return renderByDataShape(data) ?? <div className="text-xs text-text-muted">Unknown widget type: {widgetType}</div>;
    }
  } catch (err) {
    return <div className="text-xs text-danger p-2">Widget render error: {String(err)}</div>;
  }
}

function renderByDataShape(data: Record<string, unknown>): JSX.Element | null {
  if (typeof data["value"] === "number" && typeof data["label"] === "string") {
    return <NumberTile value={data["value"] as number} label={data["label"] as string} sparkline={Array.isArray(data["sparkline"]) ? data["sparkline"] as number[] : undefined} deltaPercent={data["deltaPercent"] as number | undefined} direction={data["direction"] as "up" | "down" | "flat" | "new" | undefined} />;
  }
  if (Array.isArray(data["series"])) {
    const series = data["series"] as Array<Record<string, unknown>>;
    if (series.length > 0 && "label" in series[0]! && "value" in series[0]!) {
      return <BarChartWidget series={series as Array<{ label: string; value: number }>} />;
    }
    if (series.length > 0 && "name" in series[0]! && "data" in series[0]!) {
      return <LineChartWidget series={series as Array<{ name: string; data: Array<{ x: string; y: number }> }>} targetLine={data["targetLine"] as number | undefined} />;
    }
  }
  if (Array.isArray(data["entries"])) {
    return <LeaderboardWidget entries={data["entries"] as Array<{ rank: number; userId: string; name: string; value: number }>} />;
  }
  return null;
}
