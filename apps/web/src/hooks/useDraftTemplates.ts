"use client";

/**
 * useDraftTemplates — list, save, instantiate, delete reusable draft templates
 * (feature 053, US6).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { DraftTemplateSummary } from "@axon/shared-types";

const keys = {
  list: (wsId: string, tplId: string) => ["draft-templates", wsId, tplId] as const,
  draft: (wsId: string, tplId: string) => ["draft", wsId, tplId] as const,
};

export function useDraftTemplates(workspaceId: string | undefined, templateId: string | undefined) {
  const enabled = !!workspaceId && !!templateId;
  const qc = useQueryClient();

  const listQuery = useQuery({
    queryKey: keys.list(workspaceId ?? "", templateId ?? ""),
    queryFn: () =>
      api.get<DraftTemplateSummary[]>(
        `/workspaces/${workspaceId}/templates/${templateId}/draft-templates`,
      ),
    enabled,
  });

  const saveMutation = useMutation({
    mutationFn: (input: { name: string; description?: string }) =>
      api.post<DraftTemplateSummary>(
        `/workspaces/${workspaceId}/templates/${templateId}/draft/save-as-template`,
        input,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.list(workspaceId ?? "", templateId ?? "") });
    },
  });

  const instantiateMutation = useMutation({
    mutationFn: (dtId: string) =>
      api.post<{ draftId: string; populatedFieldCount: number }>(
        `/workspaces/${workspaceId}/templates/${templateId}/draft-templates/${dtId}/instantiate`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.draft(workspaceId ?? "", templateId ?? "") });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (dtId: string) =>
      api.delete<{ deleted: true }>(`/workspaces/${workspaceId}/draft-templates/${dtId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.list(workspaceId ?? "", templateId ?? "") });
    },
  });

  return { listQuery, saveMutation, instantiateMutation, deleteMutation };
}
