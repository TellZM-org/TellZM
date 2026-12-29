"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { FormPublicStateDTO } from "@axon/shared-types";
import { api } from "../lib/api-client";
import { useMyCapabilities } from "./useCapabilities";
import { apiPath } from "../lib/api-path";

const formKeys = {
  all: ["forms"] as const,
  list: (wsId: string) => ["forms", "list", wsId] as const,
  detail: (formId: string) => ["forms", "detail", formId] as const,
  submissions: (formId: string) => ["forms", "submissions", formId] as const,
  linked: (entityType: string, entityId: string) => ["forms", "linked", entityType, entityId] as const,
  publicState: (formId: string) => ["forms", "public", formId] as const,
};

// ─── List forms in workspace ─────────────────────────────────
export function useForms(workspaceId: string | undefined) {
  return useQuery({
    queryKey: formKeys.list(workspaceId ?? ""),
    queryFn: () => api.get(apiPath`/workspaces/${workspaceId}/forms`),
    enabled: !!workspaceId,
  });
}

// ─── Get single form ─────────────────────────────────────────
export function useForm(formId: string | undefined) {
  return useQuery({
    queryKey: formKeys.detail(formId ?? ""),
    queryFn: () => api.get(apiPath`/forms/${formId}`),
    enabled: !!formId,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

// ─── Create form ─────────────────────────────────────────────
export function useCreateForm(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post(apiPath`/workspaces/${workspaceId}/forms`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: formKeys.list(workspaceId) }); },
  });
}

// ─── Update form ─────────────────────────────────────────────
export function useUpdateForm(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) => api.patch(apiPath`/forms/${formId}`, data),
    // Awaited: the save is done when the screen has the saved form.
    onSuccess: async () => {
      void qc.invalidateQueries({ queryKey: formKeys.all, predicate: (q) => !q.queryKey.includes(formId) });
      await qc.invalidateQueries({ queryKey: formKeys.detail(formId) });
    },
  });
}

// ─── Delete form ─────────────────────────────────────────────
export function useDeleteForm(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (formId: string) => api.delete(apiPath`/forms/${formId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: formKeys.list(workspaceId) }); },
  });
}

// ─── Link / Unlink ───────────────────────────────────────────
export function useLinkForm(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { entityType: string; entityId: string }) =>
      api.post(apiPath`/forms/${formId}/links`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: formKeys.detail(formId) }); },
  });
}

export function useUnlinkForm(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { entityType: string; entityId: string }) =>
      api.delete(apiPath`/forms/${formId}/links`, { data }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: formKeys.detail(formId) }); },
  });
}

// ─── Submit form ─────────────────────────────────────────────
export function useSubmitStandaloneForm(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { values: Record<string, unknown>; source?: { type: string; entityId: string; entityName: string } }) =>
      api.post(apiPath`/forms/${formId}/submit`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: formKeys.submissions(formId) }); },
  });
}

// ─── Form submissions ───────────────────────────────────────
export function useFormSubmissionsStandalone(formId: string | undefined) {
  return useQuery({
    queryKey: formKeys.submissions(formId ?? ""),
    queryFn: () => api.get(apiPath`/forms/${formId}/submissions`),
    enabled: !!formId,
  });
}

export function useDeleteFormSubmission(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (submissionId: string) =>
      api.delete(apiPath`/forms/${formId}/submissions/${submissionId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: formKeys.submissions(formId) }); },
  });
}

// ─── Forms linked to an entity ───────────────────────────────
export function useLinkedForms(entityType: string | undefined, entityId: string | undefined) {
  return useQuery({
    queryKey: formKeys.linked(entityType ?? "", entityId ?? ""),
    queryFn: () => api.get(apiPath`/entity-forms/${entityType}/${entityId}`),
    enabled: !!entityType && !!entityId,
  });
}

// ─── Public (anonymous) submission state (073) ───────────────

export function useFormPublicState(formId: string | undefined) {
  return useQuery({
    queryKey: formKeys.publicState(formId ?? ""),
    queryFn: () => api.get<FormPublicStateDTO>(apiPath`/forms/${formId}/public`),
    enabled: !!formId,
  });
}

/** Why this person cannot fill in this form now, or undefined when they can (spec 088). */
export function useFillRefusal(form: { workspaceId?: string; status?: string } | undefined): string | undefined {
  const { isSuccess, hasCapability } = useMyCapabilities(form?.workspaceId);
  if (form === undefined) return undefined;
  if (form.status !== "published") return "This form is not published, so it takes no answers.";
  return isSuccess && !hasCapability("submit_forms") ? "Your role does not include filling in forms." : undefined;
}

export function useEnableFormPublic(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<FormPublicStateDTO>(apiPath`/forms/${formId}/public/enable`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formKeys.publicState(formId) });
      void qc.invalidateQueries({ queryKey: formKeys.detail(formId) });
    },
  });
}

export function useDisableFormPublic(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<FormPublicStateDTO>(apiPath`/forms/${formId}/public/disable`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formKeys.publicState(formId) });
      void qc.invalidateQueries({ queryKey: formKeys.detail(formId) });
    },
  });
}

export function useRotateFormPublic(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<FormPublicStateDTO>(apiPath`/forms/${formId}/public/rotate`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formKeys.publicState(formId) });
      void qc.invalidateQueries({ queryKey: formKeys.detail(formId) });
    },
  });
}

// ─── Form lifecycle status (draft ⇄ published) ───────────────

export function usePublishForm(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(apiPath`/forms/${formId}/publish`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formKeys.detail(formId) });
      void qc.invalidateQueries({ queryKey: formKeys.all });
    },
  });
}

export function useUnpublishForm(formId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(apiPath`/forms/${formId}/draft`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formKeys.detail(formId) });
      void qc.invalidateQueries({ queryKey: formKeys.all });
    },
  });
}
