"use client";

/**
 * useDraftRevisions — list, diff, restore, and note revisions of a draft
 * (feature 053, US5).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  DraftRevisionDiff,
  DraftRevisionSummary,
} from "@axon/shared-types";

const keys = {
  list: (draftId: string) => ["draft-revisions", draftId] as const,
  diff: (draftId: string, version: number, vs: number | "current") =>
    ["draft-revision-diff", draftId, version, vs] as const,
};

export function useDraftRevisions(draftId: string | undefined) {
  const enabled = !!draftId;
  const qc = useQueryClient();

  const listQuery = useQuery({
    queryKey: keys.list(draftId ?? ""),
    queryFn: () => api.get<DraftRevisionSummary[]>(`/drafts/${draftId}/revisions`),
    enabled,
  });

  const restoreMutation = useMutation({
    mutationFn: (version: number) =>
      api.post<{ restoredFromVersion: number; newDraftSavedAt: string }>(
        `/drafts/${draftId}/revisions/${version}/restore`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.list(draftId ?? "") });
      // The draft itself is updated; let parent surface invalidate its own draft query.
    },
  });

  const setNoteMutation = useMutation({
    mutationFn: ({ version, note }: { version: number; note: string | null }) =>
      api.patch<{ version: number; note: string | null }>(
        `/drafts/${draftId}/revisions/${version}/note`,
        { note },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.list(draftId ?? "") });
    },
  });

  return { listQuery, restoreMutation, setNoteMutation };
}

export function useDraftRevisionDiff(
  draftId: string | undefined,
  version: number | null,
  vs: number | "current" = "current",
) {
  const enabled = !!draftId && version !== null;
  return useQuery({
    queryKey: keys.diff(draftId ?? "", version ?? 0, vs),
    queryFn: () =>
      api.get<DraftRevisionDiff>(
        `/drafts/${draftId}/revisions/${version}/diff?vs=${vs}`,
      ),
    enabled,
  });
}
