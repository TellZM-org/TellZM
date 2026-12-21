"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TransferPreview, TransferResult, TransferRootType } from "@axon/shared-types";
import { api } from "../lib/api-client";

/** URL segment per target kind — the API exposes one route family per table. */
const PATH: Record<TransferRootType, string> = {
  whiteboard: "whiteboards",
  whiteboard_folder: "whiteboard-folders",
  diagram_folder: "diagram-folders",
};

export const transferKeys = {
  preview: (kind: TransferRootType, id: string) => ["ownership-transfer", "preview", kind, id] as const,
};

/**
 * What a transfer would move. Enabled only while the dialog is open — this is
 * a real query against the folder tree, not something to fire on every render.
 */
export function useTransferPreview(
  kind: TransferRootType,
  id: string | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: transferKeys.preview(kind, id ?? ""),
    queryFn: () => api.get<TransferPreview>(`/${PATH[kind]}/${id}/transfer-preview`),
    enabled: enabled && !!id,
    // The counts are a forecast: the server computes them outside the
    // transaction that will do the work. Refetching on focus would imply a
    // freshness they do not have.
    staleTime: Infinity,
  });
}

/**
 * Transfer ownership.
 *
 * Deliberately NOT optimistic. CLAUDE.md asks for optimistic updates on
 * mutations, and this is the case where following that literally would hurt:
 * the left-behind count depends on ownership the client does not know, so an
 * optimistic guess would flash a wrong number for the one fact the user most
 * needs to trust. One honest wait beats two behaviours for one button.
 */
export function useTransferOwnership(kind: TransferRootType) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, recipientId }: { id: string; recipientId: string }) =>
      api.post<TransferResult>(`/${PATH[kind]}/${id}/transfer`, { recipientId }),
    onSuccess: () => {
      // Ownership is shown in the library list, so the list is stale the moment
      // this returns.
      void qc.invalidateQueries({ queryKey: ["whiteboards"] });
      void qc.invalidateQueries({ queryKey: ["ownership-transfer"] });
    },
  });
}
