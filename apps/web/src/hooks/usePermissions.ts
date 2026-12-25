"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { confirmAccessLoss, withConfirmation } from "../lib/access-loss";
import { qk } from "../lib/queryKeys";

type Permission = {
  id: string;
  subjectType: "TEAM" | "USER";
  subjectId: string;
  subjectName: string;
  resourceType: string;
  resourceId: string | null;
  level: string;
  /** About a project that is closed to the reader. */
  closed?: true;
};

type EffectivePermission = {
  resourceType: string;
  resourceId: string | null;
  level: string;
  source: "DIRECT" | "TEAM" | "ROLE";
  sourceId: string | null;
  sourceName: string | null;
};

type AuditEntry = {
  id: string;
  action: "GRANT" | "REVOKE" | "UPDATE";
  actorId: string;
  actorName: string;
  subjectType: "TEAM" | "USER";
  subjectId: string;
  subjectName: string;
  resourceType: string;
  resourceId: string | null;
  oldLevel: string | null;
  newLevel: string | null;
  createdAt: string;
};

export function usePermissions(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.permissions(workspaceId ?? ""),
    queryFn: () => api.get<Permission[]>(`/workspaces/${workspaceId}/permissions`),
    enabled: !!workspaceId,
  });
}

export function useGrantPermission(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      subjectType: "TEAM" | "USER";
      subjectId: string;
      resourceType: string;
      resourceId?: string | null;
      level: string;
    }) =>
      confirmAccessLoss((confirmation) =>
        api.post<Permission>(`/workspaces/${workspaceId}/permissions`, { ...data, ...confirmation }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.permissions(workspaceId) });
      void qc.invalidateQueries({ queryKey: qk.permissionAudit(workspaceId) });
    },
  });
}

export function useRevokePermission(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (permissionId: string) =>
      confirmAccessLoss((confirmation) =>
        api.delete(withConfirmation(`/workspaces/${workspaceId}/permissions/${permissionId}`, confirmation)),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.permissions(workspaceId) });
      void qc.invalidateQueries({ queryKey: qk.permissionAudit(workspaceId) });
    },
  });
}

export function useEffectivePermissions(
  workspaceId: string | undefined,
  userId: string | undefined,
) {
  return useQuery({
    queryKey: qk.effectivePermissions(workspaceId ?? "", userId ?? ""),
    queryFn: () =>
      api.get<EffectivePermission[]>(
        `/workspaces/${workspaceId}/permissions/effective/${userId}`,
      ),
    enabled: !!workspaceId && !!userId,
  });
}

export function usePermissionAudit(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.permissionAudit(workspaceId ?? ""),
    queryFn: () =>
      api.get<AuditEntry[]>(`/workspaces/${workspaceId}/permissions/audit`),
    enabled: !!workspaceId,
  });
}
