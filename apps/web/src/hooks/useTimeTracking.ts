"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";
import type {
  TaskTimeTrackingDTO,
  TimeEntryDTO,
  CreateTimeEntryInput,
} from "@axon/shared-types";

export function useTimeEntries(taskId: string | undefined) {
  return useQuery({
    queryKey: qk.timeEntries(taskId ?? ""),
    queryFn: () => api.get<TaskTimeTrackingDTO>(`/tasks/${taskId}/time-entries`),
    enabled: !!taskId,
  });
}

export function useCreateTimeEntry(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateTimeEntryInput) =>
      api.post<TimeEntryDTO>(`/tasks/${taskId}/time-entries`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.timeEntries(taskId) });
    },
  });
}

export function useDeleteTimeEntry(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (entryId: string) =>
      api.delete(`/time-entries/${entryId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.timeEntries(taskId) });
    },
  });
}
