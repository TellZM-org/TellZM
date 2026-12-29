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
  /** Why it takes no answers at the moment (spec 088). */
  stopped: { message: string; makerName: string } | null;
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

/** Makes a form public, or takes over a public one that stopped: it then takes answers in the name of this person. */
export function usePublishForm(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (viewId: string) => api.post<{ token: string; url: string }>(`/base-views/${viewId}/publish`, { acknowledged: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishedFormKeys.list(workspaceId ?? "") });
      void qc.invalidateQueries({ queryKey: ["base"] });
    },
  });
}

export function useUnpublishForm(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (viewId: string) =>
      api.post<{ ok: true; tokenRotated: true }>(`/base-views/${viewId}/unpublish`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishedFormKeys.list(workspaceId ?? "") });
      void qc.invalidateQueries({ queryKey: ["base"] });
    },
  });
}

export type FormPublishing = {
  publish: () => Promise<unknown>;
  unpublish: () => Promise<unknown>;
  /** Why this person may not make the form public or change a public one. */
  refusal: string | undefined;
};

/** What the settings of a view need to open and close its form: the ordinary save cannot make a form public. */
export function useFormPublishing(workspaceId: string | undefined, viewId: string | undefined, refusal?: string): FormPublishing {
  const publish = usePublishForm(workspaceId);
  const unpublish = useUnpublishForm(workspaceId);
  return { publish: () => publish.mutateAsync(viewId ?? ""), unpublish: () => unpublish.mutateAsync(viewId ?? ""), refusal };
}
