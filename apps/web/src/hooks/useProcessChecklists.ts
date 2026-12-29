"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";

export type ChecklistTemplateRow = {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  archivedAt: string | null;
  createdAt: string;
  _count: { items: number; runs: number };
  createdById: string;
  createdBy: { id: string; name: string | null; email: string };
};

export type ChecklistItem = {
  id: string;
  parentId: string | null;
  position: number;
  title: string;
  description: string | null;
  assigneeId: string | null;
  durationHours: number | null;
  assignee: { id: string; name: string | null; email: string } | null;
  outgoingDeps: { dependsOnId: string }[];
};

export type ChecklistTemplateFull = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  isActive: boolean;
  archivedAt: string | null;
  createdById: string;
  items: ChecklistItem[];
};

export type ItemInput = {
  clientId: string;
  parentClientId?: string | null;
  position?: number;
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  durationHours?: number | null;
  dependsOn?: string[];
};

export type ChecklistRunItem = {
  id: string;
  itemId: string;
  status: "blocked" | "ready" | "in_progress" | "completed" | "skipped";
  assigneeId: string | null;
  dueAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  completedById: string | null;
  notifiedAt: string | null;
  item: ChecklistItem & { parentId: string | null };
  assignee: { id: string; name: string | null; email: string } | null;
};

export type ChecklistRun = {
  id: string;
  templateId: string;
  workspaceId: string;
  status: "ACTIVE" | "COMPLETED" | "CANCELLED";
  startedAt: string;
  completedAt: string | null;
  sourceFormProcessInstanceId: string | null;
  sourceNodeRef: string | null;
  startedById: string;
  template: { id: string; name: string };
  items: ChecklistRunItem[];
};

export const checklistKeys = {
  list: (wsId: string) => ["checklist-templates", wsId] as const,
  template: (id: string) => ["checklist-template", id] as const,
  runs: (wsId: string) => ["checklist-runs", wsId] as const,
  run: (id: string) => ["checklist-run", id] as const,
};

export function useChecklistTemplates(workspaceId: string | undefined, includeArchived = false) {
  return useQuery({
    queryKey: [...checklistKeys.list(workspaceId ?? ""), { includeArchived }],
    queryFn: () =>
      api.get<ChecklistTemplateRow[]>(
        `/workspaces/${workspaceId}/process-checklists${includeArchived ? "?includeArchived=true" : ""}`,
      ),
    enabled: !!workspaceId,
  });
}

export function useChecklistTemplate(templateId: string | undefined) {
  return useQuery({
    queryKey: checklistKeys.template(templateId ?? ""),
    queryFn: () => api.get<ChecklistTemplateFull>(`/process-checklists/${templateId}`),
    enabled: !!templateId,
  });
}

export function useCreateChecklistTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; description?: string | null; items: ItemInput[] }) =>
      api.post<{ id: string }>(`/workspaces/${workspaceId}/process-checklists`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: checklistKeys.list(workspaceId) });
    },
  });
}

export function useUpdateChecklistTemplate(templateId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      name?: string;
      description?: string | null;
      isActive?: boolean;
      archive?: boolean;
      items?: ItemInput[];
    }) => api.patch<{ id: string }>(`/process-checklists/${templateId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: checklistKeys.template(templateId) });
      void qc.invalidateQueries({ queryKey: ["checklist-templates"] });
    },
  });
}

export function useDeleteChecklistTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (templateId: string) => api.delete<void>(`/process-checklists/${templateId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: checklistKeys.list(workspaceId) });
    },
  });
}

export function useStartChecklistRun() {
  return useMutation({
    mutationFn: (templateId: string) =>
      api.post<{ runId: string; itemsReady: number }>(`/process-checklists/${templateId}/runs`, {}),
  });
}

export function useChecklistRun(runId: string | undefined) {
  return useQuery({
    queryKey: checklistKeys.run(runId ?? ""),
    queryFn: () => api.get<ChecklistRun>(`/process-checklist-runs/${runId}`),
    enabled: !!runId,
    refetchInterval: 15000,
  });
}

export type ChecklistRunListRow = {
  id: string;
  templateId: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  template: { id: string; name: string };
  startedBy: { id: string; name: string | null; email: string };
  progress: { done: number; total: number };
};

/** The runs of one checklist, newest first. */
export function useChecklistRuns(workspaceId: string | undefined, templateId: string) {
  return useQuery({
    queryKey: [...checklistKeys.runs(workspaceId ?? ""), templateId],
    queryFn: () =>
      api.get<ChecklistRunListRow[]>(apiPath`/workspaces/${workspaceId!}/process-checklist-runs?templateId=${templateId}`),
    enabled: !!workspaceId,
  });
}

export function useSetChecklistItemStatus(runId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { runItemId: string; status: "in_progress" | "completed" | "skipped" }) =>
      api.patch<{ runId: string; cascadedReady: string[]; runCompleted: boolean }>(
        `/process-checklist-run-items/${data.runItemId}/status`,
        { status: data.status },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: checklistKeys.run(runId) });
    },
  });
}
