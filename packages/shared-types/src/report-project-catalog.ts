import type { WidgetType } from "./reports.js";

const PROJECT_METRIC_LABELS = {
  tasks_completed: "Tasks completed",
  tasks_created: "Tasks created",
  tasks_overdue: "Overdue tasks",
  completion_rate: "Completion rate",
  tasks_by_status: "Tasks by status",
  tasks_by_priority: "Tasks by priority",
  tasks_by_assignee: "Tasks by assignee",
  tasks_by_project: "Tasks by project",
  completion_rate_by_project: "Completion rate by project",
  overdue_by_project: "Overdue by project",
  tasks_trend: "Tasks created over time",
  completed_trend: "Tasks completed over time",
  tasks_completed_leaderboard: "Tasks completed per person",
  burndown: "Remaining tasks over time",
  activity_heatmap: "Completed tasks by day and hour",
  tasks_by_status_stacked: "Tasks by status and project",
} as const;

export type ProjectMetric = keyof typeof PROJECT_METRIC_LABELS;

const COUNTS: ProjectMetric[] = ["tasks_completed", "tasks_created", "tasks_overdue", "completion_rate"];
const BREAKDOWNS: ProjectMetric[] = [
  "tasks_by_status",
  "tasks_by_priority",
  "tasks_by_assignee",
  "tasks_by_project",
  "completion_rate_by_project",
  "overdue_by_project",
];
const TRENDS: ProjectMetric[] = ["tasks_trend", "completed_trend"];

/**
 * The project metrics each kind of widget can draw, the usual choice first. The
 * report editor offers these; the API test computes every one of them.
 */
export const PROJECT_METRICS_BY_WIDGET: Record<WidgetType, ProjectMetric[]> = {
  NUMBER_TILE: COUNTS,
  CALCULATED: COUNTS,
  GOAL_TRACKER: ["completion_rate", "tasks_completed", "tasks_created"],
  PROGRESS_BAR: ["completion_rate"],
  BAR_CHART: BREAKDOWNS,
  PIE_CHART: ["tasks_by_status", "tasks_by_priority", "tasks_by_assignee", "tasks_by_project"],
  DATA_TABLE: BREAKDOWNS,
  PIVOT_TABLE: BREAKDOWNS,
  LINE_CHART: TRENDS,
  CALCULATION_TREND: TRENDS,
  STACKED_BAR: ["tasks_by_status_stacked"],
  HEATMAP: ["activity_heatmap"],
  BURNDOWN: ["burndown"],
  LEADERBOARD: ["tasks_completed_leaderboard"],
};

export function projectMetricLabel(metric: ProjectMetric): string {
  return PROJECT_METRIC_LABELS[metric];
}
