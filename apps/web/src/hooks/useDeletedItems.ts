"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { DeletedItemsResponse } from "@axon/shared-types";
import { api } from "../lib/api-client";

type Filters = {
  type?: string;
  search?: string;
  limit?: number;
  offset?: number;
};

export function useMyDeletedItems(filters: Filters = {}) {
  const qs = new URLSearchParams();
  if (filters.type) qs.set("type", filters.type);
  if (filters.search) qs.set("search", filters.search);
  if (filters.limit) qs.set("limit", String(filters.limit));
  if (filters.offset) qs.set("offset", String(filters.offset));
  const query = qs.toString();

  return useQuery({
    queryKey: ["myDeletedItems", filters],
    queryFn: () => api.get<DeletedItemsResponse>(`/deleted-items${query ? `?${query}` : ""}`),
  });
}

export function useWorkspaceDeletedItems(workspaceId: string | undefined, filters: Filters = {}) {
  const qs = new URLSearchParams();
  if (filters.type) qs.set("type", filters.type);
  if (filters.search) qs.set("search", filters.search);
  if (filters.limit) qs.set("limit", String(filters.limit));
  if (filters.offset) qs.set("offset", String(filters.offset));
  const query = qs.toString();

  return useQuery({
    queryKey: ["workspaceDeletedItems", workspaceId ?? "", filters],
    queryFn: () =>
      api.get<DeletedItemsResponse>(`/workspaces/${workspaceId}/deleted-items${query ? `?${query}` : ""}`),
    enabled: !!workspaceId,
  });
}

export function useRestoreItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, entityType }: { id: string; entityType: string }) =>
      api.post<{ restored: boolean; entityType: string; id: string }>(
        `/deleted-items/${id}/restore`,
        { entityType },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["myDeletedItems"] });
      void qc.invalidateQueries({ queryKey: ["workspaceDeletedItems"] });
      // Also invalidate the entity-specific queries so restored items reappear
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      void qc.invalidateQueries({ queryKey: ["reports"] });
      void qc.invalidateQueries({ queryKey: ["routines"] });
      void qc.invalidateQueries({ queryKey: ["pages"] });
    },
  });
}
