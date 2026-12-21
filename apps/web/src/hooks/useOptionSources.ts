"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

const osKeys = {
  all: ["option-sources"] as const,
  list: (wsId: string) => ["option-sources", "list", wsId] as const,
  detail: (id: string) => ["option-sources", "detail", id] as const,
  resolved: (id: string, filters?: Record<string, unknown>) => ["option-sources", "resolved", id, filters ?? {}] as const,
};

export function useOptionSources(workspaceId: string | undefined) {
  return useQuery({
    queryKey: osKeys.list(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/option-sources`),
    enabled: !!workspaceId,
  });
}

export function useOptionSource(sourceId: string | undefined) {
  return useQuery({
    queryKey: osKeys.detail(sourceId ?? ""),
    queryFn: () => api.get(`/option-sources/${sourceId}`),
    enabled: !!sourceId,
  });
}

export function useCreateOptionSource(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post(`/workspaces/${workspaceId}/option-sources`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: osKeys.list(workspaceId) }); },
  });
}

export function useUpdateOptionSource(sourceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.patch(`/option-sources/${sourceId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: osKeys.detail(sourceId) });
      void qc.invalidateQueries({ queryKey: osKeys.all });
    },
  });
}

export function useDeleteOptionSource(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sourceId: string) => api.delete(`/option-sources/${sourceId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: osKeys.list(workspaceId) }); },
  });
}

export function useResolvedOptions(sourceId: string | undefined, filters?: Record<string, unknown>) {
  const params = new URLSearchParams();
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined && v !== null) params.set(`filter.${k}`, String(v));
    }
  }
  const qs = params.toString();
  return useQuery({
    queryKey: osKeys.resolved(sourceId ?? "", filters),
    queryFn: () => api.get(`/option-sources/${sourceId}/resolve${qs ? `?${qs}` : ""}`),
    enabled: !!sourceId,
  });
}
