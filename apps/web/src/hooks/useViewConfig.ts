"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";
import type { ViewColumnsDTO, BoardDefaultsDTO, SaveColumnsInput, SaveBoardDefaultsInput } from "@axon/shared-types";

export function useViewColumns(viewId: string | undefined) {
  return useQuery({
    queryKey: qk.viewColumns(viewId ?? ""),
    queryFn: () => api.get<ViewColumnsDTO>(`/views/${viewId}/columns`),
    enabled: !!viewId,
  });
}

export function useSaveColumns(viewId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: SaveColumnsInput) => api.put<void>(`/views/${viewId}/columns`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.viewColumns(viewId) }); },
  });
}

export function useSaveDefaultColumns(viewId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: SaveColumnsInput) => api.put<void>(`/views/${viewId}/columns/default`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.viewColumns(viewId) }); },
  });
}

export function useBoardDefaults(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.boardDefaults(workspaceId ?? ""),
    queryFn: () => api.get<BoardDefaultsDTO>(`/workspaces/${workspaceId}/board-defaults`),
    enabled: !!workspaceId,
  });
}

export function useSaveBoardDefaults(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: SaveBoardDefaultsInput) => api.put<void>(`/workspaces/${workspaceId}/board-defaults`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.boardDefaults(workspaceId) }); },
  });
}
