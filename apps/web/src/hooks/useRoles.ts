"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { confirmAccessLoss, withConfirmation } from "../lib/access-loss";
import type { CreateRoleInput, UpdateRoleInput, RoleDTO } from "@axon/shared-types";

export const roleKeys = {
  roles: (workspaceId: string) => ["roles", workspaceId] as const,
  role: (workspaceId: string, roleId: string) =>
    ["roles", workspaceId, roleId] as const,
};

// ─── Queries ───────────────────────────────────────────────

export function useRoles(workspaceId: string | undefined) {
  return useQuery({
    queryKey: roleKeys.roles(workspaceId ?? ""),
    queryFn: () => api.get<RoleDTO[]>(`/workspaces/${workspaceId}/roles`),
    enabled: !!workspaceId,
  });
}

export function useRole(
  workspaceId: string | undefined,
  roleId: string | undefined,
) {
  return useQuery({
    queryKey: roleKeys.role(workspaceId ?? "", roleId ?? ""),
    queryFn: () => api.get<RoleDTO>(`/workspaces/${workspaceId}/roles/${roleId}`),
    enabled: !!workspaceId && !!roleId,
  });
}

// ─── Mutations ─────────────────────────────────────────────

export function useCreateRole(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateRoleInput) =>
      api.post(`/workspaces/${workspaceId}/roles`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: roleKeys.roles(workspaceId) });
    },
  });
}

export function useUpdateRole(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      roleId: string;
      patch: UpdateRoleInput;
    }) =>
      confirmAccessLoss((confirmation) =>
        api.patch(`/workspaces/${workspaceId}/roles/${data.roleId}`, { ...data.patch, ...confirmation }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: roleKeys.roles(workspaceId) });
    },
  });
}

export function useDeleteRole(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (roleId: string) =>
      confirmAccessLoss((confirmation) =>
        api.delete(withConfirmation(`/workspaces/${workspaceId}/roles/${roleId}`, confirmation)),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: roleKeys.roles(workspaceId) });
    },
  });
}

export function useAssignMemberRole(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ memberId, roleId, confirmSeatCharge }: { memberId: string; roleId: string | null; confirmSeatCharge?: true }) =>
      confirmAccessLoss((confirmation) =>
        api.patch(`/workspaces/${workspaceId}/members/${memberId}/role`, {
          roleId,
          ...(confirmSeatCharge ? { confirmSeatCharge } : {}),
          ...confirmation,
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["members", workspaceId] });
    },
  });
}

export function useAssignTeamRole(workspaceId: string, teamId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (roleId: string | null) =>
      confirmAccessLoss((confirmation) =>
        api.patch(`/workspaces/${workspaceId}/teams/${teamId}/role`, { roleId, ...confirmation }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["team", teamId] });
    },
  });
}
