"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

/**
 * 062 FR-012 — every live public form in a workspace.
 *
 * Not a reporting convenience. The feature's security model is "possession of
 * the link is the only credential", which is acceptable only because someone
 * can see and revoke every live form from one place.
 */
export type PublishedFormDTO = {
  viewId: string;
  viewName: string;
  spaceId: string | null;
  spaceName: string | null;
  publishedAt: string | null;
  submissionCount: number;
  url: string;
};

export const publishedFormKeys = {
  list: (workspaceId: string) => ["publishedForms", workspaceId] as const,
};

export function usePublishedForms(workspaceId: string | undefined) {
  return useQuery({
    queryKey: publishedFormKeys.list(workspaceId ?? ""),
    queryFn: () => api.get<PublishedFormDTO[]>(`/workspaces/${workspaceId}/published-forms`),
    enabled: !!workspaceId,
  });
}

export function useUnpublishForm(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (viewId: string) =>
      api.post<{ ok: true; tokenRotated: true }>(`/base-views/${viewId}/unpublish`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishedFormKeys.list(workspaceId ?? "") });
    },
  });
}
