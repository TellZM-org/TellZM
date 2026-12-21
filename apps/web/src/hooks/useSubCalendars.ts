"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  CreateSubCalendarInput,
  SubCalendar,
  SubCalendarSummary,
  UpdateSubCalendarInput,
} from "@axon/shared-types";

export const subCalendarKeys = {
  list: (workspaceId: string) => ["sub-calendars", workspaceId] as const,
  one: (id: string) => ["sub-calendar", id] as const,
};

export function useSubCalendars(workspaceId: string) {
  return useQuery<SubCalendarSummary[]>({
    queryKey: subCalendarKeys.list(workspaceId),
    queryFn: () => api.get<SubCalendarSummary[]>(`/workspaces/${workspaceId}/sub-calendars`),
    enabled: Boolean(workspaceId),
    staleTime: 30_000,
  });
}

export function useCreateSubCalendar(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSubCalendarInput) =>
      api.post<SubCalendar>(`/workspaces/${workspaceId}/sub-calendars`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: subCalendarKeys.list(workspaceId) });
      void qc.invalidateQueries({ queryKey: ["calendar", workspaceId] });
    },
  });
}

export function useUpdateSubCalendar(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateSubCalendarInput }) =>
      api.patch<SubCalendar>(`/sub-calendars/${id}`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: subCalendarKeys.list(workspaceId) });
      void qc.invalidateQueries({ queryKey: ["calendar", workspaceId] });
    },
  });
}

export function useDeleteSubCalendar(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.delete<{ id: string; deletedAt: string }>(`/sub-calendars/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: subCalendarKeys.list(workspaceId) });
      void qc.invalidateQueries({ queryKey: ["calendar", workspaceId] });
    },
  });
}
