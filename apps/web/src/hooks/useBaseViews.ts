"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { BaseView, BaseViewConfig, BaseViewType, SourceRef } from "@axon/shared-types";
import { api } from "../lib/api-client";

const keys = {
  listForWorkspace: (workspaceId: string, sourceKind?: string, sourceId?: string) =>
    ["base", "views", workspaceId, sourceKind ?? "", sourceId ?? ""] as const,
  view: (viewId: string) => ["base", "view", viewId] as const,
};

export function useBaseViews(
  workspaceId: string | undefined,
  filter: { sourceKind?: string; sourceId?: string } = {},
) {
  return useQuery({
    queryKey: keys.listForWorkspace(workspaceId ?? "", filter.sourceKind, filter.sourceId),
    queryFn: () => {
      const params = new URLSearchParams();
      if (filter.sourceKind) params.set("sourceKind", filter.sourceKind);
      if (filter.sourceId) params.set("sourceId", filter.sourceId);
      const qs = params.toString() ? `?${params}` : "";
      return api.get<BaseView[]>(`/workspaces/${workspaceId}/base-views${qs}`);
    },
    enabled: !!workspaceId,
  });
}

export function useBaseView(viewId: string | undefined) {
  return useQuery({
    queryKey: keys.view(viewId ?? ""),
    queryFn: () => api.get<BaseView>(`/base-views/${viewId}`),
    enabled: !!viewId,
  });
}

export function useCreateBaseView(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      source: SourceRef;
      name: string;
      type: BaseViewType;
      config: BaseViewConfig;
    }) => api.post<BaseView>(`/workspaces/${workspaceId}/base-views`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "views", workspaceId] });
    },
  });
}

export function useUpdateBaseView(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      viewId: string;
      patch: { name?: string; config?: BaseViewConfig; privacy?: "private" | "workspace" };
    }) => api.patch<BaseView>(`/base-views/${data.viewId}`, data.patch),
    onSuccess: (view) => {
      qc.setQueryData(keys.view(view.id), view);
      void qc.invalidateQueries({ queryKey: ["base", "views", workspaceId] });
    },
  });
}

export function useDuplicateBaseView(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (viewId: string) =>
      api.post<BaseView>(`/base-views/${viewId}/duplicate`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "views", workspaceId] });
    },
  });
}

export function useDeleteBaseView(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (viewId: string) => api.delete<void>(`/base-views/${viewId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "views", workspaceId] });
    },
  });
}
