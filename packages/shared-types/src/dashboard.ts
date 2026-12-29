import { z } from "zod";

// --- DTOs ---

export type DashboardTaskDTO = {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string;
  projectId: string;
  projectName: string;
  projectColor: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
};

export type DashboardInsightsDTO = {
  tasksCompletedThisWeek: number;
  tasksCompletedLastWeek: number;
  tasksCreatedThisWeek: number;
  activeRoutinesCount: number;
  /** Share of this week's runs that are completed, 0 to 1. The web shows it as a percentage. */
  routineCompletionRate: number;
};

export type DashboardWorkspaceDTO = {
  id: string;
  name: string;
  slug: string;
  plan: string;
  projectCount: number;
  memberCount: number;
  projects: { id: string; slug: string; name: string; color: string | null }[];
  /** Whether the person's role lets them add tasks there (spec 088). */
  mayCreateTasks: boolean;
};

export type DashboardRoutineDTO = {
  id: string;
  name: string;
  nextRunAt: string | null;
  frequency: string;
  hasActiveRun: boolean;
};

export type AtRiskProcessDTO = {
  instanceId: string;
  templateId: string;
  templateName: string;
  // Rendered master record name (when nameTemplate is set), else template name.
  instanceName: string;
  workspaceSlug: string;
  status: string;             // "ACTIVE" | "SLA_BREACHED" | etc.
  triggeredAt: string;
  slaDeadline: string | null;
  slaBreachedAt: string | null;
  elapsedPct: number;          // 0-200+, where 100 = at deadline
  /** Tier the UI uses to colour the row. Mirrors the status-page banner tiers. */
  urgency: "approaching" | "overdue" | "breached";
  // Currently active assignees so the dashboard can show "waiting on X".
  blockingAssignees: { userId: string; name: string | null; nodeLabel: string }[];
};

export type ProjectInsightDTO = {
  id: string;
  slug: string;
  name: string;
  color: string | null;
  workspaceSlug: string;
  totalTasks: number;
  openTasks: number;
  inProgressTasks: number;
  doneTasks: number;
  completionPercent: number;
  overdueCount: number;
  lastActivityAt: string | null;
  isStale: boolean;
  hasUnassigned: boolean;
  health: "on_track" | "overdue" | "stale" | "at_risk";
};

export type DashboardSummaryDTO = {
  tasks: {
    overdue: DashboardTaskDTO[];
    dueToday: DashboardTaskDTO[];
    upcoming: DashboardTaskDTO[];
    counts: { overdue: number; dueToday: number; upcoming: number };
  };
  insights: DashboardInsightsDTO;
  workspaces: DashboardWorkspaceDTO[];
  routines: DashboardRoutineDTO[];
  projectInsights: ProjectInsightDTO[];
  /** Process instances at >=80% SLA or already SLA_BREACHED. Empty array when none. */
  atRiskProcesses: AtRiskProcessDTO[];
};

// --- Schemas ---

export const TaskListFiltersSchema = z.object({
  group: z.enum(["overdue", "today", "upcoming", "all"]).default("all"),
  workspaceId: z.string().optional(),
  projectId: z.string().optional(),
  priority: z.enum(["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"]).optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type TaskListFilters = z.output<typeof TaskListFiltersSchema>;

export type TaskListResponseDTO = {
  tasks: DashboardTaskDTO[];
  meta: { page: number; limit: number; total: number };
};
