"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  GrantSubCalendarAccessInput,
  SubCalendarAccess,
  SubCalendarAccessWithSubject,
} from "@axon/shared-types";

const accessKeys = {
  list: (subCalendarId: string) => ["sub-calendar-access", subCalendarId] as const,
};

export function useSubCalendarAccess(subCalendarId: string | null) {
  return useQuery<SubCalendarAccessWithSubject[]>({
    queryKey: accessKeys.list(subCalendarId ?? ""),
    queryFn: () =>
      api.get<SubCalendarAccessWithSubject[]>(`/sub-calendars/${subCalendarId}/access`),
    enabled: !!subCalendarId,
    staleTime: 30_000,
  });
}

export function useGrantSubCalendarAccess(subCalendarId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: GrantSubCalendarAccessInput) =>
      api.post<SubCalendarAccess>(`/sub-calendars/${subCalendarId}/access`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: accessKeys.list(subCalendarId) });
    },
  });
}

export function useRevokeSubCalendarAccess(subCalendarId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accessId: string) =>
      api.delete<{ revoked: boolean }>(`/sub-calendars/${subCalendarId}/access/${accessId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: accessKeys.list(subCalendarId) });
    },
  });
}
