"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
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
      api.patch(`/workspaces/${workspaceId}/roles/${data.roleId}`, data.patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: roleKeys.roles(workspaceId) });
    },
  });
}

export function useDeleteRole(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (roleId: string) =>
      api.delete(`/workspaces/${workspaceId}/roles/${roleId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: roleKeys.roles(workspaceId) });
    },
  });
}
