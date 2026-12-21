"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

type CrossEntityLink = {
  id: string;
  recordId: string;
  fieldId: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
};

type LinkWithEntity = {
  link: CrossEntityLink;
  entity: { id: string; name: string; type: string };
};

type LinkWithRecord = {
  link: CrossEntityLink;
  record: { id: string; displayName: string; tableName: string; tableId: string; fieldId: string };
};

export function useCrossEntityLinksByRecord(recordId: string | undefined, fieldId: string | undefined) {
  return useQuery({
    queryKey: ["crossEntityLinks", "record", recordId, fieldId],
    queryFn: () =>
      api.get<LinkWithEntity[]>(`/cross-entity-links?recordId=${recordId}&fieldId=${fieldId}`),
    enabled: !!recordId && !!fieldId,
  });
}

export function useCrossEntityLinksByEntity(entityType: string | undefined, entityId: string | undefined, workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["crossEntityLinks", "entity", entityType, entityId],
    queryFn: () =>
      api.get<LinkWithRecord[]>(`/cross-entity-links?entityType=${entityType}&entityId=${entityId}&workspaceId=${workspaceId}`),
    enabled: !!entityType && !!entityId && !!workspaceId,
  });
}

export function useCreateCrossEntityLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { recordId: string; fieldId: string; entityType: string; entityId: string; metadata?: Record<string, unknown> }) =>
      api.post<CrossEntityLink>("/cross-entity-links", data),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: ["crossEntityLinks", "record", vars.recordId] });
      void qc.invalidateQueries({ queryKey: ["crossEntityLinks", "entity", vars.entityType, vars.entityId] });
    },
  });
}

export function useDeleteCrossEntityLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (linkId: string) => api.delete(`/cross-entity-links/${linkId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crossEntityLinks"] });
    },
  });
}
