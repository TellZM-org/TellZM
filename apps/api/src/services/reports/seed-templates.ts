import type { PrismaClient } from "@prisma/client";
import type { TemplateWidgetFixture } from "@axon/shared-types";

const SYSTEM_TEMPLATES: Array<{
  name: string;
  description: string;
  category: string;
  widgets: TemplateWidgetFixture[];
}> = [
  {
    name: "Workspace Overview",
    description: "A high-level snapshot of tasks, routines, and processes across the workspace.",
    category: "overview",
    widgets: [
      { title: "Tasks completed (30d)", widgetType: "NUMBER_TILE", config: { sourceKind: "projects", metric: "tasks_completed", timeRange: { preset: "30d" } }, gridX: 0, gridY: 0, gridW: 3, gridH: 2 },
      { title: "Overdue tasks", widgetType: "NUMBER_TILE", config: { sourceKind: "projects", metric: "tasks_overdue", timeRange: { preset: "all" } }, gridX: 3, gridY: 0, gridW: 3, gridH: 2 },
      { title: "Routine runs (30d)", widgetType: "NUMBER_TILE", config: { sourceKind: "routines", metric: "runs_completed", timeRange: { preset: "30d" } }, gridX: 6, gridY: 0, gridW: 3, gridH: 2 },
      { title: "Process queue depth", widgetType: "NUMBER_TILE", config: { sourceKind: "processes", metric: "queue_depth", timeRange: { preset: "all" } }, gridX: 9, gridY: 0, gridW: 3, gridH: 2 },
      { title: "Tasks by status", widgetType: "BAR_CHART", config: { sourceKind: "projects", metric: "tasks_by_status", timeRange: { preset: "30d" } }, gridX: 0, gridY: 2, gridW: 6, gridH: 4 },
      { title: "Routine completion trend", widgetType: "LINE_CHART", config: { sourceKind: "routines", metric: "completion_rate_trend", timeRange: { preset: "90d" } }, gridX: 6, gridY: 2, gridW: 6, gridH: 4 },
    ],
  },
  {
    name: "Project Health",
    description: "Track task completion, priorities, and overdue items across projects.",
    category: "project",
    widgets: [
      { title: "Completion rate", widgetType: "PROGRESS_BAR", config: { sourceKind: "projects", metric: "completion_rate", timeRange: { preset: "all" } }, gridX: 0, gridY: 0, gridW: 6, gridH: 2 },
      { title: "Tasks by project", widgetType: "BAR_CHART", config: { sourceKind: "projects", metric: "tasks_by_project", timeRange: { preset: "30d" } }, gridX: 0, gridY: 2, gridW: 6, gridH: 4 },
      { title: "Tasks by priority", widgetType: "PIE_CHART", config: { sourceKind: "projects", metric: "tasks_by_priority", timeRange: { preset: "30d" } }, gridX: 6, gridY: 0, gridW: 6, gridH: 4 },
      { title: "Tasks by assignee", widgetType: "BAR_CHART", config: { sourceKind: "projects", metric: "tasks_by_assignee", timeRange: { preset: "30d" } }, gridX: 6, gridY: 4, gridW: 6, gridH: 4 },
    ],
  },
  {
    name: "Routine Analytics",
    description: "Monitor routine run frequency, cycle time, and step-level performance.",
    category: "routine",
    widgets: [
      { title: "Runs completed (30d)", widgetType: "NUMBER_TILE", config: { sourceKind: "routines", metric: "runs_completed", timeRange: { preset: "30d" } }, gridX: 0, gridY: 0, gridW: 4, gridH: 2 },
      { title: "Runs pending", widgetType: "NUMBER_TILE", config: { sourceKind: "routines", metric: "runs_pending", timeRange: { preset: "all" } }, gridX: 4, gridY: 0, gridW: 4, gridH: 2 },
      { title: "Avg cycle time", widgetType: "NUMBER_TILE", config: { sourceKind: "routines", metric: "avg_cycle_time", timeRange: { preset: "30d" } }, gridX: 8, gridY: 0, gridW: 4, gridH: 2 },
      { title: "Completion rate trend", widgetType: "LINE_CHART", config: { sourceKind: "routines", metric: "completion_rate_trend", timeRange: { preset: "90d" } }, gridX: 0, gridY: 2, gridW: 12, gridH: 4 },
    ],
  },
  {
    name: "Process Quality",
    description: "Track error rates, SLA compliance, and rework across processes.",
    category: "process",
    widgets: [
      { title: "Error rate trend", widgetType: "LINE_CHART", config: { sourceKind: "processes", metric: "error_rate_trend", timeRange: { preset: "90d" } }, gridX: 0, gridY: 0, gridW: 6, gridH: 4 },
      { title: "SLA compliance", widgetType: "LINE_CHART", config: { sourceKind: "processes", metric: "sla_compliance", timeRange: { preset: "90d" } }, gridX: 6, gridY: 0, gridW: 6, gridH: 4 },
      { title: "Top failure categories", widgetType: "BAR_CHART", config: { sourceKind: "processes", metric: "top_failure_categories", timeRange: { preset: "30d" } }, gridX: 0, gridY: 4, gridW: 6, gridH: 4 },
      { title: "Rework rate", widgetType: "PROGRESS_BAR", config: { sourceKind: "processes", metric: "rework_rate", timeRange: { preset: "30d" } }, gridX: 6, gridY: 4, gridW: 6, gridH: 2 },
      { title: "Queue depth", widgetType: "NUMBER_TILE", config: { sourceKind: "processes", metric: "queue_depth", timeRange: { preset: "all" } }, gridX: 6, gridY: 6, gridW: 6, gridH: 2 },
    ],
  },
  {
    name: "Team Capacity",
    description: "Visualize workload distribution and completion rates per team member.",
    category: "team",
    widgets: [
      { title: "Tasks by assignee", widgetType: "BAR_CHART", config: { sourceKind: "projects", metric: "tasks_by_assignee", timeRange: { preset: "30d" } }, gridX: 0, gridY: 0, gridW: 6, gridH: 4 },
      { title: "Tasks by status", widgetType: "PIE_CHART", config: { sourceKind: "projects", metric: "tasks_by_status", timeRange: { preset: "30d" } }, gridX: 6, gridY: 0, gridW: 6, gridH: 4 },
      { title: "Overdue tasks", widgetType: "NUMBER_TILE", config: { sourceKind: "projects", metric: "tasks_overdue", timeRange: { preset: "all" } }, gridX: 0, gridY: 4, gridW: 4, gridH: 2 },
      { title: "Completion rate", widgetType: "PROGRESS_BAR", config: { sourceKind: "projects", metric: "completion_rate", timeRange: { preset: "all" } }, gridX: 4, gridY: 4, gridW: 8, gridH: 2 },
    ],
  },
];

export async function seedSystemTemplates(prisma: PrismaClient) {
  for (const tpl of SYSTEM_TEMPLATES) {
    const existing = await prisma.reportTemplate.findFirst({
      where: { isSystem: true, name: tpl.name },
    });
    if (existing) continue;

    await prisma.reportTemplate.create({
      data: {
        name: tpl.name,
        description: tpl.description,
        category: tpl.category,
        widgetConfigs: tpl.widgets as unknown as object,
        isSystem: true,
        workspaceId: null,
        createdById: null,
      },
    });
  }
}
