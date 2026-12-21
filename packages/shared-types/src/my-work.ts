import { z } from "zod";

// MyWorkItem discriminated union
export type MyWorkTaskItem = {
  type: "task";
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  projectName: string;
  projectSlug: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  assigneeId: string | null;
};

export type MyWorkProjectItem = {
  type: "project";
  id: string;
  name: string;
  status: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  slug: string;
  taskCount: number;
  completedCount: number;
};

export type MyWorkRoutineItem = {
  type: "routine";
  id: string;
  name: string;
  frequency: string;
  nextRunDate: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
};

export type MyWorkGtdItem = {
  type: "gtd";
  id: string;
  title: string;
  status: string | null;
  priority: string | null;
  dueDate: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
};

export type MyWorkFormProcessInstanceItem = {
  type: "form-process-instance";
  id: string;
  masterName: string;
  templateName: string;
  /** Subset of InstanceStatus used in the feed; COMPLETED/CANCELLED never appear. */
  status: "ACTIVE" | "BLOCKED_NO_TRANSITION" | "BLOCKED_UNRESOLVED_OWNER" | "SLA_BREACHED";
  /** The node labels (template.label) the user is currently the assignee for. */
  activeNodeLabels: string[];
  slaDeadline: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
};

export type MyWorkItem =
  | MyWorkTaskItem
  | MyWorkProjectItem
  | MyWorkRoutineItem
  | MyWorkGtdItem
  | MyWorkFormProcessInstanceItem;

export type MyWorkFilters = {
  type?: "tasks" | "projects" | "routines" | "gtd" | "formProcessInstances" | "all";
  workspaceId?: string;
  status?: string;
  priority?: string;
  dueDateFrom?: string;
  dueDateTo?: string;
  sort?: "dueDate" | "updatedAt" | "createdAt";
  limit?: number;
  offset?: number;
};

export type MyWorkResponse = {
  items: MyWorkItem[];
  total: number;
  filters: {
    workspaces: Array<{ id: string; name: string; isPersonal: boolean }>;
    statuses: string[];
    priorities: string[];
  };
};

export type MyDashboardResponse = {
  upcomingTasks: Array<{
    date: string;
    tasks: MyWorkTaskItem[];
  }>;
  upcomingInstances: Array<{
    date: string;
    instances: MyWorkFormProcessInstanceItem[];
  }>;
  recentActivity: Array<{
    action: string;
    entityType: string;
    entityName: string;
    workspaceName: string;
    timestamp: string;
  }>;
  quickStats: {
    totalTasks: number;
    overdueTasks: number;
    completedToday: number;
  };
};

export type PersonalWorkspaceDTO = {
  id: string;
  name: string;
  slug: string;
  isPersonal: true;
  projectCount: number;
  routineCount: number;
  tableCount: number;
};
