"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  DataTableApiDTO,
  DataTableApiSummary,
  DataTableApiUsage,
  DataTableApiInsights,
  DataTableApiInsightsWindow,
  DataTableApiKeySummary,
  CreateDataTableApiInput,
  UpdateDataTableApiInput,
  IssueKeyInputType,
} from "@axon/shared-types";
import { api } from "../lib/api-client";

export const dataTableApiKeys = {
  detail: (id: string) => ["dataTableApis", "detail", id] as const,
  byTable: (tableId: string) => ["dataTableApis", "table", tableId] as const,
  byWorkspace: (workspaceId: string) => ["dataTableApis", "workspace", workspaceId] as const,
  usage: (id: string) => ["dataTableApis", "usage", id] as const,
  insights: (id: string, window: string) => ["dataTableApis", "insights", id, window] as const,
  activeKeys: (id: string) => ["dataTableApis", "keys", id] as const,
};

export function useDataTableApi(id: string | undefined) {
  return useQuery({
    queryKey: dataTableApiKeys.detail(id ?? ""),
    queryFn: () => api.get<DataTableApiDTO>(`/data-table-apis/${id}`),
    enabled: !!id,
  });
}

/**
 * Feature 069 US3 — discovery: every endpoint exposing `tableId`, from any
 * creator (FR-008). The API refuses non-accessors with 403; callers should
 * only mount this once the caller is known to have table access.
 */
export function useDataTableApisForTable(tableId: string | undefined) {
  return useQuery({
    queryKey: dataTableApiKeys.byTable(tableId ?? ""),
    queryFn: () => api.get<DataTableApiSummary[]>(`/base-tables/${tableId}/apis`),
    enabled: !!tableId,
  });
}

export function useCreateDataTableApi(tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateDataTableApiInput) =>
      api.post<DataTableApiDTO>(`/base-tables/${tableId}/apis`, data),
    onSuccess: (created) => {
      qc.setQueryData(dataTableApiKeys.detail(created.id), created);
      void qc.invalidateQueries({ queryKey: dataTableApiKeys.byTable(tableId) });
    },
  });
}

/**
 * Feature 069 US4 — admin-wide listing across a workspace (FR-011). The API
 * refuses non-admins with 403; callers should only mount this for a caller
 * already known to be a workspace admin.
 */
export function useWorkspaceDataTableApis(workspaceId: string | undefined) {
  return useQuery({
    queryKey: dataTableApiKeys.byWorkspace(workspaceId ?? ""),
    queryFn: () => api.get<DataTableApiSummary[]>(`/workspaces/${workspaceId}/data-table-apis`),
    enabled: !!workspaceId,
  });
}

/**
 * Edit an endpoint's config/status/accessMode (owner or workspace admin —
 * VR-6). `tableId` is only needed to invalidate the per-table discovery list
 * alongside the detail cache.
 */
export function useUpdateDataTableApi(tableId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateDataTableApiInput }) =>
      api.patch<DataTableApiDTO>(`/data-table-apis/${id}`, data),
    onSuccess: (updated) => {
      qc.setQueryData(dataTableApiKeys.detail(updated.id), updated);
      if (tableId) void qc.invalidateQueries({ queryKey: dataTableApiKeys.byTable(tableId) });
      void qc.invalidateQueries({ queryKey: dataTableApiKeys.byWorkspace(updated.workspaceId) });
    },
  });
}

/** Manually purge an endpoint's cached read responses (owner or admin). */
export function usePurgeDataTableApiCache() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<DataTableApiDTO>(`/data-table-apis/${id}/cache/purge`),
    onSuccess: (updated) => {
      qc.setQueryData(dataTableApiKeys.detail(updated.id), updated);
    },
  });
}

/** An owner or admin becomes the person the endpoint writes for, after its maker lost the right (spec 088). */
export function useTakeOverDataTableApi() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<DataTableApiDTO>(`/data-table-apis/${id}/take-over`),
    onSuccess: (updated) => {
      qc.setQueryData(dataTableApiKeys.detail(updated.id), updated);
      void qc.invalidateQueries({ queryKey: dataTableApiKeys.byTable(updated.tableId) });
      void qc.invalidateQueries({ queryKey: dataTableApiKeys.byWorkspace(updated.workspaceId) });
    },
  });
}

/** Soft-delete an endpoint (owner or workspace admin). */
export function useDeleteDataTableApi(tableId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<{ id: string; deletedAt: string }>(`/data-table-apis/${id}`),
    onSuccess: (_result, id) => {
      qc.removeQueries({ queryKey: dataTableApiKeys.detail(id) });
      if (tableId) void qc.invalidateQueries({ queryKey: dataTableApiKeys.byTable(tableId) });
    },
  });
}

/**
 * Feature 070 — list every *active* key for an endpoint (owner or workspace
 * admin, VR-5). Metadata only, no secrets. Only meaningful for
 * `accessMode === "authenticated"` endpoints; callers should gate `enabled`
 * on that.
 */
export function useDataTableApiKeys(apiId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: dataTableApiKeys.activeKeys(apiId ?? ""),
    queryFn: () => api.get<DataTableApiKeySummary[]>(`/data-table-apis/${apiId}/keys`),
    enabled: !!apiId && enabled,
  });
}

/**
 * Feature 070 — issue an ADDITIONAL named key for the endpoint (owner or
 * workspace admin, VR-5). Unlike the old single-key rotate, this is purely
 * additive: existing active keys keep working. The response's `secret` is
 * the plaintext credential — shown to the caller exactly once here and never
 * retrievable again.
 */
export function useIssueApiKey(apiId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: IssueKeyInputType) =>
      api.post<{ keyId: string; keyPrefix: string; secret: string; name: string | null }>(
        `/data-table-apis/${apiId}/keys`,
        data,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: dataTableApiKeys.activeKeys(apiId) });
    },
  });
}

/**
 * Feature 069 US5 — basic usage (FR-012): request count, last accessed, and
 * a bounded slice of the detailed access log. Visible to any table-accessor
 * (the API gates it the same way as `useDataTableApi`, not owner/admin-only).
 */
export function useDataTableApiUsage(id: string | undefined) {
  return useQuery({
    queryKey: dataTableApiKeys.usage(id ?? ""),
    queryFn: () => api.get<DataTableApiUsage>(`/data-table-apis/${id}/usage`),
    enabled: !!id,
  });
}

/** Owner/admin — aggregated access-log insights for an endpoint. */
export function useDataTableApiInsights(
  id: string | undefined,
  window: DataTableApiInsightsWindow = "24h",
) {
  return useQuery({
    queryKey: dataTableApiKeys.insights(id ?? "", window),
    queryFn: () =>
      api.get<DataTableApiInsights>(`/data-table-apis/${id}/insights?window=${window}`),
    enabled: !!id,
  });
}

/** Revoke a specific key — subsequent use fails immediately. */
export function useRevokeApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ apiId, keyId }: { apiId: string; keyId: string }) =>
      api.delete<{ keyId: string; revokedAt: string }>(`/data-table-apis/${apiId}/keys/${keyId}`),
    onSuccess: (_result, { apiId }) => {
      void qc.invalidateQueries({ queryKey: dataTableApiKeys.activeKeys(apiId) });
    },
  });
}
