"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

export type ProcessTemplate = {
  id: string;
  workspaceId: string;
  projectId: string;
  cadence: "AD_HOC" | "DAILY" | "WEEKLY" | "MONTHLY" | "EVENT_TRIGGERED" | "FIXED_TURNAROUND";
  cadenceFreeText: string | null;
  ownerTeamId: string;
  responsibleUserId: string;
  slaHours: number;
  archivedAt: string | null;
  assignedToCompanyId: string | null;
  createdAt: string;
  updatedAt: string;
  project: { id: string; name: string; slug: string };
  ownerTeam: { id: string; name: string; color: string | null };
  responsibleUser: { id: string; name: string | null; email: string; avatarUrl: string | null };
  /** Whether this person may change, archive or unmark it (the server's rule); absent = the server decides. */
  mayChange?: boolean;
};

export type ProcessTemplateRow = ProcessTemplate & {
  healthPct: number;
  errorRate30d: number;
  activeInstanceCount: number;
  overdueInstanceCount: number;
  totalTasks: number;
};

type ListFilters = {
  archived?: boolean;
  teamId?: string;
  cadence?: string;
  sort?: "name" | "updatedAt" | "createdAt";
  order?: "asc" | "desc";
};

export function useProcessTemplates(workspaceId: string | undefined, filters: ListFilters = {}) {
  return useQuery({
    queryKey: [...qk.processTemplates(workspaceId ?? ""), filters],
    queryFn: () => {
      const params = new URLSearchParams();
      if (filters.archived) params.set("archived", "true");
      if (filters.teamId) params.set("teamId", filters.teamId);
      if (filters.cadence) params.set("cadence", filters.cadence);
      if (filters.sort) params.set("sort", filters.sort);
      if (filters.order) params.set("order", filters.order);
      const qs = params.toString();
      return api.get<ProcessTemplateRow[]>(
        `/workspaces/${workspaceId}/process-templates${qs ? `?${qs}` : ""}`,
      );
    },
    enabled: !!workspaceId,
  });
}

export function useProcessTemplate(id: string | undefined) {
  return useQuery({
    queryKey: qk.processTemplate(id ?? ""),
    queryFn: () => api.get<ProcessTemplate>(`/process-templates/${id}`),
    enabled: !!id,
  });
}

export function useCreateProcessTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      projectId: string;
      cadence: ProcessTemplate["cadence"];
      cadenceFreeText?: string;
      ownerTeamId: string;
      responsibleUserId: string;
      slaHours: number;
    }) =>
      api.post<ProcessTemplate>(`/workspaces/${workspaceId}/process-templates`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.processTemplates(workspaceId) });
    },
  });
}

export function useUpdateProcessTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      data,
    }: {
      id: string;
      data: Partial<{
        cadence: ProcessTemplate["cadence"];
        cadenceFreeText: string | null;
        ownerTeamId: string;
        responsibleUserId: string;
        slaHours: number;
        archivedAt: string | null;
        assignedToCompanyId: string | null;
      }>;
    }) => api.patch<ProcessTemplate>(`/process-templates/${id}`, data),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: qk.processTemplates(workspaceId) });
      void qc.invalidateQueries({ queryKey: qk.processTemplate(data.id) });
    },
  });
}

export function useDeleteProcessTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<{ deleted: boolean }>(`/process-templates/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.processTemplates(workspaceId) });
    },
  });
}

export type OwnerHistoryEntry = {
  id: string;
  field: "TEAM" | "RESPONSIBLE";
  oldTeam: { id: string; name: string; color: string | null } | null;
  newTeam: { id: string; name: string; color: string | null } | null;
  oldUser: { id: string; name: string | null; email: string; avatarUrl: string | null } | null;
  newUser: { id: string; name: string | null; email: string; avatarUrl: string | null } | null;
  changedBy: { id: string; name: string | null; email: string; avatarUrl: string | null };
  changedAt: string;
};

export function useOwnerHistory(processTemplateId: string | undefined) {
  return useQuery({
    queryKey: ["processTemplateOwnerHistory", processTemplateId ?? ""],
    queryFn: () =>
      api.get<OwnerHistoryEntry[]>(`/process-templates/${processTemplateId}/owner-history`),
    enabled: !!processTemplateId,
  });
}

export type ProcessChangelogEntry = {
  id: string;
  processTemplateId: string;
  versionFrom: number;
  versionTo: number;
  fieldsChanged: string[];
  diffSummary: string;
  createdAt: string;
  changedBy: { id: string; name: string | null; email: string; avatarUrl: string | null };
};

export function useProcessChangelog(processTemplateId: string | undefined) {
  return useQuery({
    queryKey: ["processChangelog", processTemplateId ?? ""],
    queryFn: () =>
      api.get<ProcessChangelogEntry[]>(`/process-templates/${processTemplateId}/changelog`),
    enabled: !!processTemplateId,
  });
}

export type ResponsibilityMatrix = {
  teams: Array<{ id: string; name: string; color: string | null }>;
  processes: Array<{
    id: string;
    name: string;
    slug: string;
    ownerTeamId: string;
    responsibleUser: { id: string; name: string | null; email: string };
    cells: Record<string, { taskCount: number }>;
  }>;
};

export type ErrorReasonCategory =
  | "MISSING_STEP"
  | "UNCLEAR_GUIDANCE"
  | "WRONG_TEMPLATE"
  | "DEPENDENCY_FAILED"
  | "EXTERNAL_DELAY";

export type ProcessDashboardData = {
  template: { id: string; slaHours: number };
  current: {
    queueDepth: number;
    overdueCount: number;
    errorRate: number;
    reworkRate: number;
    slaCompliancePct: number;
    avgCycleTimeSec: number;
    healthPct: number;
  };
  trend: Array<{
    date: string;
    instancesCreated: number;
    instancesCompleted: number;
    errorsLogged: number;
    reworkCount: number;
    avgCycleTimeSec: number | null;
    slaCompliancePct: number | null;
  }>;
  topFailureCategories: Array<{
    category: ErrorReasonCategory;
    count: number;
    percentage: number;
  }>;
  flaggedChecklistItems: Array<{ itemId: string; text: string; flagCount: number }>;
};

export function useProcessDashboard(processTemplateId: string | undefined, days = 30) {
  return useQuery({
    queryKey: ["processDashboard", processTemplateId ?? "", days],
    queryFn: () =>
      api.get<ProcessDashboardData>(`/process-templates/${processTemplateId}/dashboard?days=${days}`),
    enabled: !!processTemplateId,
  });
}

export type ProcessQueueItem = {
  projectId: string;
  name: string;
  slug: string;
  createdAt: string;
  processCompletedAt: string | null;
  slaDeadline: string;
  isOverdue: boolean;
  completionPct: number;
  isTemplateOwn: boolean;
};

export function useProcessQueue(
  processTemplateId: string | undefined,
  status: "active" | "overdue" | "all" = "active",
) {
  return useQuery({
    queryKey: ["processQueue", processTemplateId ?? "", status],
    queryFn: () =>
      api.get<ProcessQueueItem[]>(`/process-templates/${processTemplateId}/queue?status=${status}`),
    enabled: !!processTemplateId,
  });
}

export type ReopenTaskResult = {
  taskId: string;
  reopenedAt: string;
  status: string;
  errorLogId: string | null;
  processTemplateId: string | null;
  workspaceId: string;
};

export function useReopenTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskId,
      reasonCategory,
      reasonNote,
    }: {
      taskId: string;
      reasonCategory?: ErrorReasonCategory;
      reasonNote?: string;
    }) =>
      api.post<ReopenTaskResult>(
        `/tasks/${taskId}/reopen`,
        reasonCategory ? { reasonCategory, reasonNote } : undefined,
      ),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ["task", data.taskId] });
      if (data.processTemplateId) {
        void qc.invalidateQueries({ queryKey: ["processDashboard", data.processTemplateId] });
        void qc.invalidateQueries({ queryKey: ["processQueue", data.processTemplateId] });
      }
    },
  });
}

export function useResponsibilityMatrix(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["responsibilityMatrix", workspaceId ?? ""],
    queryFn: () =>
      api.get<ResponsibilityMatrix>(`/workspaces/${workspaceId}/responsibility-matrix`),
    enabled: !!workspaceId,
  });
}

export function useCloneProcessTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name?: string }) =>
      api.post<{ projectId: string; name: string; slug: string }>(
        `/process-templates/${id}/clone`,
        name ? { name } : undefined,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.processTemplates(workspaceId) });
      void qc.invalidateQueries({ queryKey: qk.projects(workspaceId) });
    },
  });
}
