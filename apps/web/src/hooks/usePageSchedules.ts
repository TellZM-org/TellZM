"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

const scheduleKeys = {
  all: ["page-schedules"] as const,
  list: (workspaceId: string) => ["page-schedules", "list", workspaceId] as const,
};

export function usePageSchedules(workspaceId: string | undefined) {
  return useQuery({
    queryKey: scheduleKeys.list(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/page-schedules`),
    enabled: !!workspaceId,
  });
}

export function useCreateSchedule(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post(`/workspaces/${workspaceId}/page-schedules`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: scheduleKeys.list(workspaceId) });
    },
  });
}

export function useUpdateSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown> & { id: string }) =>
      api.patch(`/page-schedules/${data.id}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: scheduleKeys.all });
    },
  });
}

export function useDeleteSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/page-schedules/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: scheduleKeys.all });
    },
  });
}

export function useTriggerSchedule() {
  return useMutation({
    mutationFn: (id: string) => api.post(`/page-schedules/${id}/trigger`),
  });
}
