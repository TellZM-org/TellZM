import { z } from "zod";
import { updateOf } from "./update-of.js";

// ─── Widget types ────────────────────────────────────────────

export const WIDGET_TYPES = [
  "NUMBER_TILE",
  "BAR_CHART",
  "LINE_CHART",
  "PIE_CHART",
  "DATA_TABLE",
  "PROGRESS_BAR",
  "PIVOT_TABLE",
  "CALCULATION_TREND",
  "STACKED_BAR",
  "HEATMAP",
  "BURNDOWN",
  "GOAL_TRACKER",
  "LEADERBOARD",
  "CALCULATED",
] as const;

export type WidgetType = (typeof WIDGET_TYPES)[number];

// ─── Widget config (stored as JSON on ReportWidget) ──────────

export const WidgetConfigSchema = z.object({
  sourceKind: z.enum(["projects", "routines", "processes", "data_tables"]),
  sourceIds: z.array(z.string()).optional(),
  metric: z.string(),
  /** When sourceKind=data_tables: the BaseTable id to query. */
  dataTableId: z.string().optional(),
  /** When sourceKind=data_tables: BaseField id to group by (records_by_field). */
  dataTableGroupFieldId: z.string().optional(),
  /** When sourceKind=data_tables: BaseField id whose values are aggregated (value_aggregate). */
  dataTableValueFieldId: z.string().optional(),
  /** Aggregation for value_aggregate. */
  dataTableValueAggregation: z
    .enum(["sum", "avg", "min", "max", "count"])
    .optional(),
  /** When sourceKind=data_tables: optional BaseField id (date/datetime) for time series; default = createdAt. */
  dataTableDateFieldId: z.string().optional(),
  timeRange: z.object({
    preset: z.enum(["7d", "30d", "90d", "365d", "all"]).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
  }).default({}),
  groupBy: z.string().optional(),
  groupGranularity: z.enum(["day", "week", "month"]).optional(),
  filters: z.record(z.string(), z.array(z.string())).optional(),
  pivotColumns: z.array(z.object({
    field: z.string(),
    aggregation: z.enum(["sum", "avg", "min", "max", "count"]),
  })).optional(),
  pivotGroupBy: z.array(z.object({
    dimension: z.string(),
    granularity: z.enum(["day", "week", "month"]).optional(),
  })).optional(),
  targetLine: z.number().optional(),
  routineStepId: z.string().optional(),
  targetValue: z.number().optional(),
  targetDate: z.string().optional(),
  formula: z.string().optional(),
  crossSourceConfigs: z.array(z.object({
    sourceKind: z.enum(["projects", "routines", "processes", "data_tables"]),
    metric: z.string(),
    sourceIds: z.array(z.string()).optional(),
    dataTableId: z.string().optional(),
  })).optional(),
  customFieldName: z.string().optional(),
  customFieldAggregation: z.enum(["sum", "avg", "min", "max", "count"]).optional(),
  groupByCustomField: z.string().optional(),
  showSparkline: z.boolean().optional(),
  showComparison: z.boolean().optional(),
  drillDown: z.object({ field: z.string(), value: z.string() }).optional(),
});

export type WidgetConfig = z.infer<typeof WidgetConfigSchema>;

// ─── Widget data shapes (returned by query engine) ───────────

export type NumberTileData = {
  value: number;
  label: string;
  trend?: { direction: "up" | "down" | "flat"; pct: number };
};

export type ChartSeries = {
  label: string;
  value: number;
  color?: string;
  /** The person behind the label, when the label is a person's name. */
  userId?: string;
};

export type BarChartData = { series: ChartSeries[] };
export type PieChartData = { series: ChartSeries[] };

export type TimeSeriesPoint = { x: string; y: number };
export type LineChartData = {
  series: Array<{ name: string; data: TimeSeriesPoint[] }>;
  targetLine?: number;
};
export type CalculationTrendData = LineChartData;

export type DataTableData = {
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
};

export type ProgressBarData = {
  value: number;
  max: number;
  label: string;
};

export type PivotTableData = {
  columns: Array<{ key: string; label: string; aggregation: string }>;
  groupColumns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
  totals?: Record<string, number>;
  /** Grouped by assignee: the people behind each text in the `assignee` column. */
  people?: Record<string, string[]>;
};

export type StackedBarData = {
  categories: string[];
  stacks: Array<{ key: string; label: string; color?: string; values: number[] }>;
};

export type HeatmapData = {
  cells: Array<{ day: number; hour: number; value: number }>;
  maxValue: number;
};

export type BurndownData = {
  series: Array<{ name: string; data: Array<{ x: string; y: number }> }>;
  totalTasks: number;
  completedTasks: number;
};

export type GoalTrackerData = {
  current: number;
  target: number;
  percentage: number;
  burnUp: Array<{ x: string; y: number }>;
  projectedDate?: string;
  velocity: number;
  label: string;
};

export type LeaderboardData = {
  entries: Array<{ rank: number; userId: string; name: string; value: number }>;
};

export type NumberTileEnhanced = {
  value: number;
  label: string;
  sparkline: number[];
  previousValue: number | null;
  delta: number | null;
  deltaPercent: number | null;
  direction: "up" | "down" | "flat" | "new";
};

export type CalculatedData = {
  value: number | null;
  label: string;
  error?: string;
};

// ─── Batched query response ──────────────────────────────────

export type WidgetDataResult = {
  widgetId: string;
  status: "ok" | "error";
  data?: unknown;
  error?: string;
};

export type ReportDataResponse = {
  widgets: WidgetDataResult[];
};

// ─── CRUD schemas ────────────────────────────────────────────

export const CreateReportSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
});
export type CreateReportInput = z.infer<typeof CreateReportSchema>;

export const UpdateReportSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
});
export type UpdateReportInput = z.infer<typeof UpdateReportSchema>;

export const CreateWidgetSchema = z.object({
  title: z.string().min(1).max(200),
  widgetType: z.enum(WIDGET_TYPES),
  config: WidgetConfigSchema,
  gridX: z.number().int().min(0).max(11),
  gridY: z.number().int().min(0),
  gridW: z.number().int().min(1).max(12),
  gridH: z.number().int().min(1).max(20),
});
export type CreateWidgetInput = z.infer<typeof CreateWidgetSchema>;

export const UpdateWidgetSchema = updateOf(CreateWidgetSchema);
export type UpdateWidgetInput = z.infer<typeof UpdateWidgetSchema>;

export const BatchLayoutSchema = z.object({
  items: z.array(z.object({
    widgetId: z.string(),
    gridX: z.number().int().min(0),
    gridY: z.number().int().min(0),
    gridW: z.number().int().min(1).max(12),
    gridH: z.number().int().min(1).max(20),
  })),
});
export type BatchLayoutInput = z.infer<typeof BatchLayoutSchema>;

export const ReportDataRequestSchema = z.object({
  widgetConfigs: z.array(z.object({
    widgetId: z.string(),
    config: WidgetConfigSchema,
  })),
});
export type ReportDataRequestInput = z.infer<typeof ReportDataRequestSchema>;

export const CreateTemplateSchema = z.object({
  sourceReportId: z.string(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  category: z.string().max(50).optional(),
});
export type CreateTemplateInput = z.infer<typeof CreateTemplateSchema>;

export const InstantiateReportTemplateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
});
export type InstantiateReportTemplateInput = z.infer<typeof InstantiateReportTemplateSchema>;

// ─── Template widget fixture type ────────────────────────────

export type TemplateWidgetFixture = {
  title: string;
  widgetType: WidgetType;
  config: WidgetConfig;
  gridX: number;
  gridY: number;
  gridW: number;
  gridH: number;
};
