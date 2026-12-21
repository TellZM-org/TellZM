"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

const fpKeys = {
  instance: (id: string) => ["form-process", "instance", id] as const,
  instances: (wsId: string) => ["form-process", "instances", wsId] as const,
  template: (id: string) => ["form-process", "template", id] as const,
  templates: (wsId: string) => ["form-process", "templates", wsId] as const,
};

export function useFormProcessTemplate(templateId: string | undefined) {
  return useQuery({
    queryKey: fpKeys.template(templateId ?? ""),
    queryFn: () => api.get(`/form-process-templates/${templateId}`),
    enabled: !!templateId,
  });
}

export function useFormProcessTemplates(workspaceId: string | undefined) {
  return useQuery({
    queryKey: fpKeys.templates(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/form-process-templates`),
    enabled: !!workspaceId,
  });
}

/** Trigger a new instance of a published form-process template.
 *  Posts the trigger form's values; the engine creates the master record,
 *  activates the trigger node, and (via feature 052 hook) creates a
 *  ProcessReviewDocument. */
export function useTriggerFormProcess(templateId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api.post<{ instanceId: string; masterRecordId: string; activeNodes: string[] }>(
        `/form-process-templates/${templateId}/trigger`,
        { values },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: fpKeys.template(templateId ?? "") });
      void qc.invalidateQueries({ queryKey: ["form-process", "instances"] });
    },
  });
}

/** Live dry-run validation. Editor calls this on every change (debounced).
 *  Uses the existing PATCH /from-spec endpoint with dryRun: true — same code
 *  path validateSpec runs from MCP, so the validation surface is identical. */
export function useValidateFormProcessTemplateSpec(templateId: string | undefined) {
  return useMutation({
    mutationFn: (spec: Record<string, unknown>) =>
      api.patch(`/form-process-templates/${templateId}/from-spec`, { spec, dryRun: true }),
  });
}

/** Persist editor changes back to the template. */
export function useUpdateFormProcessTemplate(templateId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (spec: Record<string, unknown>) =>
      api.patch(`/form-process-templates/${templateId}/from-spec`, { spec, dryRun: false }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: fpKeys.template(templateId ?? "") });
    },
  });
}

export function usePublishFormProcessTemplate(templateId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/form-process-templates/${templateId}/publish`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: fpKeys.template(templateId ?? "") });
      void qc.invalidateQueries({ queryKey: ["form-process", "templates"] });
    },
  });
}

export function useSetFormProcessTemplateStatus(templateId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (status: "DRAFT" | "PUBLISHED" | "ARCHIVED") =>
      api.patch<{ status: string }>(`/form-process-templates/${templateId}/status`, { status }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: fpKeys.template(templateId ?? "") });
      void qc.invalidateQueries({ queryKey: ["form-process", "templates"] });
    },
  });
}

/**
 * Bootstrap a new FormProcess template with a single trigger node. Used by the
 * unified "+ New process" flow on the library page.
 */
export function useCreateFormProcessTemplate(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      name: string;
      triggerFormId: string;
      masterTableId: string;
      ownerUserId: string;
    }) => {
      const spec = {
        name: input.name,
        triggerFormRef: "trigger",
        masterTableId: input.masterTableId,
        nodes: [
          {
            ref: "trigger",
            formId: input.triggerFormId,
            label: input.name,
            ownerResolver: { type: "user", userId: input.ownerUserId },
            isTerminal: true,
          },
        ],
        edges: [],
      };
      return api.post<{ templateId: string; warnings: string[] }>(
        `/workspaces/${workspaceId}/form-process-templates/from-spec`,
        { spec, dryRun: false },
      );
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: fpKeys.templates(workspaceId ?? "") });
    },
  });
}

export function useCloneFormProcessTemplate(templateId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name?: string; nameAr?: string } = {}) =>
      api.post<{ id: string; name: string; status: string }>(
        `/form-process-templates/${templateId}/clone`,
        input,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["form-process", "templates"] });
    },
  });
}

export function useFormProcessInstance(instanceId: string | undefined) {
  return useQuery({
    queryKey: fpKeys.instance(instanceId ?? ""),
    queryFn: () => api.get(`/form-process-instances/${instanceId}`),
    enabled: !!instanceId,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
}

export function useAddProcessComment(instanceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { content: unknown; nodeRef?: string; parentCommentId?: string }) =>
      api.post(`/form-process-instances/${instanceId}/comments`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: fpKeys.instance(instanceId) }); },
  });
}
