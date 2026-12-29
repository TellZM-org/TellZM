"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  App,
  AppCopy,
  AppDeleteResult,
  AppDeletionPreview,
  AppSummary,
  CreateAppInput,
  UpdateAppInput,
} from "@axon/shared-types";

export const appsKeys = {
  list: (workspaceId: string) => ["apps", workspaceId] as const,
  one: (appId: string) => ["app", appId] as const,
};

export function useApps(workspaceId: string) {
  return useQuery<AppSummary[]>({
    queryKey: appsKeys.list(workspaceId),
    queryFn: () => api.get<AppSummary[]>(`/workspaces/${workspaceId}/apps`),
    enabled: Boolean(workspaceId),
    staleTime: 30_000,
  });
}

export function useCreateApp(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAppInput) =>
      api.post<App>(`/workspaces/${workspaceId}/apps`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.list(workspaceId) });
    },
  });
}

export function useUpdateApp(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateAppInput }) =>
      api.patch<App>(`/apps/${id}`, input),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: appsKeys.list(workspaceId) });
      void qc.invalidateQueries({ queryKey: appsKeys.one(vars.id) });
    },
  });
}

export type DeleteCascade = "none" | "created-by-app" | "all";

/** What deleting the app would delete with it, and what stays. Rights change, so it is asked anew each time. */
export function useAppDeletionPreview(appId: string, cascade: DeleteCascade, enabled: boolean) {
  return useQuery<AppDeletionPreview>({
    queryKey: ["app-deletion-preview", appId, cascade],
    queryFn: () => api.get<AppDeletionPreview>(`/apps/${appId}/deletion-preview?cascadePrimitives=${cascade}`),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });
}

export function useDeleteApp(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, cascadePrimitives }: { id: string; cascadePrimitives?: DeleteCascade }) =>
      api.delete<AppDeleteResult>(
        `/apps/${id}?cascadePrimitives=${cascadePrimitives ?? "none"}`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.list(workspaceId) });
    },
  });
}

export function useDuplicateApp(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name?: string }) =>
      api.post<AppCopy>(`/apps/${id}/duplicate`, { name }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.list(workspaceId) });
    },
  });
}
