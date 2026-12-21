"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateFormulaInput,
  FormulaApiKeySummary,
  FormulaDTO,
  FormulaSummary,
  FormulaVersionSummary,
  IssueFormulaKeyInput,
  PreviewFormulaInput,
  PreviewFormulaResult,
  RunFormulaInput,
  UpdateFormulaInput,
} from "@axon/shared-types";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";

export const formulaKeys = {
  preview: ["formulas", "preview"] as const,
  detail: (id: string) => ["formulas", "detail", id] as const,
  byWorkspace: (workspaceId: string) => ["formulas", "workspace", workspaceId] as const,
  versions: (id: string) => ["formulas", "versions", id] as const,
  run: (id: string, variablesKey: string) => ["formulas", "run", id, variablesKey] as const,
  activeKeys: (id: string) => ["formulas", "keys", id] as const,
};

/** Run an unsaved template in the Playground (POST /formulas/preview). */
export function usePreviewFormula() {
  return useMutation({
    mutationFn: (data: PreviewFormulaInput) =>
      api.post<PreviewFormulaResult>("/formulas/preview", data),
  });
}

export function useFormulas(workspaceId: string | undefined) {
  return useQuery({
    queryKey: formulaKeys.byWorkspace(workspaceId ?? ""),
    queryFn: () => api.get<FormulaSummary[]>(apiPath`/workspaces/${workspaceId}/formulas`),
    enabled: !!workspaceId,
  });
}

export function useFormula(id: string | undefined) {
  return useQuery({
    queryKey: formulaKeys.detail(id ?? ""),
    queryFn: () => api.get<FormulaDTO>(apiPath`/formulas/${id}`),
    enabled: !!id,
  });
}

export function useCreateFormula(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateFormulaInput) =>
      api.post<FormulaDTO>(apiPath`/workspaces/${workspaceId}/formulas`, data),
    onSuccess: (created) => {
      qc.setQueryData(formulaKeys.detail(created.id), created);
      void qc.invalidateQueries({ queryKey: formulaKeys.byWorkspace(workspaceId) });
    },
  });
}

export function useUpdateFormula(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateFormulaInput }) =>
      api.patch<FormulaDTO>(apiPath`/formulas/${id}`, data),
    onSuccess: (updated) => {
      qc.setQueryData(formulaKeys.detail(updated.id), updated);
      if (workspaceId) {
        void qc.invalidateQueries({ queryKey: formulaKeys.byWorkspace(workspaceId) });
      }
      void qc.invalidateQueries({ queryKey: formulaKeys.versions(updated.id) });
    },
  });
}

export function useDeleteFormula(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.delete<{ id: string; deletedAt: string }>(apiPath`/formulas/${id}`),
    onSuccess: (_result, id) => {
      qc.removeQueries({ queryKey: formulaKeys.detail(id) });
      if (workspaceId) {
        void qc.invalidateQueries({ queryKey: formulaKeys.byWorkspace(workspaceId) });
      }
    },
  });
}

export function usePublishFormula(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<FormulaDTO>(apiPath`/formulas/${id}/publish`),
    onSuccess: (updated) => {
      qc.setQueryData(formulaKeys.detail(updated.id), updated);
      if (workspaceId) {
        void qc.invalidateQueries({ queryKey: formulaKeys.byWorkspace(workspaceId) });
      }
    },
  });
}

export function useRunFormula(formulaId: string | undefined) {
  return useMutation({
    mutationFn: (data: RunFormulaInput) =>
      api.post<PreviewFormulaResult>(apiPath`/formulas/${formulaId}/run`, data),
  });
}

export function useFormulaVersions(formulaId: string | undefined) {
  return useQuery({
    queryKey: formulaKeys.versions(formulaId ?? ""),
    queryFn: () => api.get<FormulaVersionSummary[]>(apiPath`/formulas/${formulaId}/versions`),
    enabled: !!formulaId,
  });
}

/** Record public exposure acknowledgement (pure formulas only). */
export function useAcknowledgePublicFormula(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<FormulaDTO>(apiPath`/formulas/${id}/acknowledge-public`),
    onSuccess: (updated) => {
      qc.setQueryData(formulaKeys.detail(updated.id), updated);
      if (workspaceId) {
        void qc.invalidateQueries({ queryKey: formulaKeys.byWorkspace(workspaceId) });
      }
    },
  });
}

/**
 * List every *active* key for a formula (edit_formulas). Metadata only, no
 * secrets. Only meaningful for authenticated or data-reading formulas.
 */
export function useFormulaKeys(formulaId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: formulaKeys.activeKeys(formulaId ?? ""),
    queryFn: () => api.get<FormulaApiKeySummary[]>(apiPath`/formulas/${formulaId}/keys`),
    enabled: !!formulaId && enabled,
  });
}

/**
 * Issue an ADDITIONAL named key for the formula (edit_formulas). The
 * response's `secret` is the plaintext credential — shown exactly once.
 */
export function useIssueFormulaKey(formulaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: IssueFormulaKeyInput) =>
      api.post<{ keyId: string; keyPrefix: string; secret: string; name: string | null }>(
        apiPath`/formulas/${formulaId}/keys`,
        data,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formulaKeys.activeKeys(formulaId) });
    },
  });
}

/** Revoke a specific formula API key — subsequent use fails immediately. */
export function useRevokeFormulaKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ formulaId, keyId }: { formulaId: string; keyId: string }) =>
      api.delete<{ keyId: string; revokedAt: string }>(
        apiPath`/formulas/${formulaId}/keys/${keyId}`,
      ),
    onSuccess: (_result, { formulaId }) => {
      void qc.invalidateQueries({ queryKey: formulaKeys.activeKeys(formulaId) });
    },
  });
}

/** Manually purge a formula's cached API responses (owner or admin). */
export function usePurgeFormulaCache(workspaceId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<FormulaDTO>(apiPath`/formulas/${id}/cache/purge`),
    onSuccess: (updated) => {
      qc.setQueryData(formulaKeys.detail(updated.id), updated);
      if (workspaceId) {
        void qc.invalidateQueries({ queryKey: formulaKeys.byWorkspace(workspaceId) });
      }
    },
  });
}
