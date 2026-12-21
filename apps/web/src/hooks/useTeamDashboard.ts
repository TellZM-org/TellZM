"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";
import type { TeamDashboardDTO, TeamAnalyticsDTO } from "@axon/shared-types";

export function useTeamDashboard(teamId: string | undefined) {
  return useQuery({
    queryKey: qk.teamDashboard(teamId ?? ""),
    queryFn: () => api.get<TeamDashboardDTO>(`/teams/${teamId}/dashboard`),
    enabled: !!teamId,
  });
}

export function useTeamAnalytics(teamId: string | undefined, range = "30d") {
  return useQuery({
    queryKey: qk.teamAnalytics(teamId ?? "", range),
    queryFn: () => api.get<TeamAnalyticsDTO>(`/teams/${teamId}/analytics?range=${range}`),
    enabled: !!teamId,
  });
}

export function usePinTask(teamId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) => api.post(`/teams/${teamId}/pins`, { taskId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.teamDashboard(teamId) });
    },
  });
}

export function useUnpinTask(teamId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) => api.delete(`/teams/${teamId}/pins/${taskId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.teamDashboard(teamId) });
    },
  });
}
