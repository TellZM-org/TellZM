"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

type ReportDTO = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  isStarter: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string | null; email: string; avatarUrl: string | null };
  _count: { widgets: number };
  widgets?: Array<{
    id: string;
    title: string;
    widgetType: string;
    config: Record<string, unknown>;
    gridX: number;
    gridY: number;
    gridW: number;
    gridH: number;
  }>;
};

export type { ReportDTO };

export function useReports(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["reports", workspaceId ?? ""],
    queryFn: () => api.get<ReportDTO[]>(`/workspaces/${workspaceId}/reports`),
    enabled: !!workspaceId,
  });
}

export function useReport(reportId: string | undefined) {
  return useQuery({
    queryKey: ["report", reportId ?? ""],
    queryFn: () => api.get<ReportDTO>(`/reports/${reportId}`),
    enabled: !!reportId,
  });
}

export function useCreateReport(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; description?: string }) =>
      api.post<ReportDTO>(`/workspaces/${workspaceId}/reports`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["reports", workspaceId] }); },
  });
}

export function useUpdateReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ reportId, data }: { reportId: string; data: { name?: string; description?: string | null } }) =>
      api.patch<ReportDTO>(`/reports/${reportId}`, data),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ["reports"] });
      void qc.invalidateQueries({ queryKey: ["report", data.id] });
    },
  });
}

export function useDeleteReport(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reportId: string) => api.delete(`/reports/${reportId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["reports", workspaceId] }); },
  });
}

export function useDuplicateReport(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reportId: string) => api.post<{ reportId: string }>(`/reports/${reportId}/duplicate`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["reports", workspaceId] }); },
  });
}

export function useAddWidget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ reportId, data }: { reportId: string; data: Record<string, unknown> }) =>
      api.post(`/reports/${reportId}/widgets`, data),
    onSuccess: (_d, vars) => { void qc.invalidateQueries({ queryKey: ["report", vars.reportId] }); },
  });
}

export function useUpdateWidget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ reportId, widgetId, data }: { reportId: string; widgetId: string; data: Record<string, unknown> }) =>
      api.patch(`/reports/${reportId}/widgets/${widgetId}`, data),
    onSuccess: (_d, vars) => { void qc.invalidateQueries({ queryKey: ["report", vars.reportId] }); },
  });
}

export function useDeleteWidget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ reportId, widgetId }: { reportId: string; widgetId: string }) =>
      api.delete(`/reports/${reportId}/widgets/${widgetId}`),
    onSuccess: (_d, vars) => { void qc.invalidateQueries({ queryKey: ["report", vars.reportId] }); },
  });
}

export function useBatchUpdateLayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ reportId, items }: { reportId: string; items: Array<{ widgetId: string; gridX: number; gridY: number; gridW: number; gridH: number }> }) =>
      api.put(`/reports/${reportId}/widgets/layout`, { items }),
    onSuccess: (_d, vars) => { void qc.invalidateQueries({ queryKey: ["report", vars.reportId] }); },
  });
}
