"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { confirmAccessLoss, withConfirmation } from "../lib/access-loss";
import { qk } from "../lib/queryKeys";

type TeamMember = {
  id: string;
  userId: string;
  role: "LEAD" | "MEMBER";
  user: {
    id: string;
    name: string | null;
    email: string;
    avatarUrl: string | null;
  };
};

type Team = {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  roleId: string | null;
  roleName: string | null;
  memberCount: number;
  lead: { id: string; name: string | null; email: string } | null;
  members: TeamMember[];
};

type TeamListDTO = {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  memberCount: number;
  lead: { id: string; name: string | null; email: string } | null;
};

export function useTeams(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.teams(workspaceId ?? ""),
    queryFn: () => api.get<TeamListDTO[]>(`/workspaces/${workspaceId}/teams`),
    enabled: !!workspaceId,
  });
}

export function useTeam(teamId: string | undefined) {
  return useQuery({
    queryKey: qk.team(teamId ?? ""),
    queryFn: () => api.get<Team>(`/teams/${teamId}`),
    enabled: !!teamId,
  });
}

export function useCreateTeam(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; description?: string; color?: string }) =>
      api.post<Team>(`/workspaces/${workspaceId}/teams`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.teams(workspaceId) });
    },
  });
}

export function useUpdateTeam(teamId: string, workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name?: string; description?: string; color?: string; leadId?: string }) =>
      api.patch<Team>(`/teams/${teamId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.team(teamId) });
      void qc.invalidateQueries({ queryKey: qk.teams(workspaceId) });
    },
  });
}

export function useDeleteTeam(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (teamId: string) =>
      confirmAccessLoss((confirmation) => api.delete(withConfirmation(`/teams/${teamId}`, confirmation))),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.teams(workspaceId) });
    },
  });
}

export function useAddTeamMember(teamId: string, workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { userId: string; role?: "LEAD" | "MEMBER" }) =>
      api.post(`/teams/${teamId}/members`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.team(teamId) });
      void qc.invalidateQueries({ queryKey: qk.teams(workspaceId) });
    },
  });
}

export function useRemoveTeamMember(teamId: string, workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) =>
      confirmAccessLoss((confirmation) =>
        api.delete(withConfirmation(`/teams/${teamId}/members/${userId}`, confirmation)),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.team(teamId) });
      void qc.invalidateQueries({ queryKey: qk.teams(workspaceId) });
    },
  });
}
