"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

export type CustomField = {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown> | null;
  sortOrder: number;
  isRequired: boolean;
};

export function useCustomFields(projectId: string | undefined) {
  return useQuery({
    queryKey: qk.customFields(projectId ?? ""),
    queryFn: () => api.get<CustomField[]>(`/projects/${projectId}/custom-fields`),
    enabled: !!projectId,
  });
}

export function useCreateCustomField(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; type: string; config?: Record<string, unknown>; isRequired?: boolean }) =>
      api.post<CustomField>(`/projects/${projectId}/custom-fields`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.customFields(projectId) }); },
  });
}

export function useUpdateCustomField(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ fieldId, data }: { fieldId: string; data: { name?: string; config?: Record<string, unknown>; isRequired?: boolean } }) =>
      api.patch<CustomField>(`/custom-fields/${fieldId}`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.customFields(projectId) }); },
  });
}

export function useDeleteCustomField(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fieldId: string) => api.delete(`/custom-fields/${fieldId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: qk.customFields(projectId) }); },
  });
}

export function useUpdateFieldValue(fieldId: string) {
  return useMutation({
    mutationFn: (data: { values: { taskId: string; value: unknown }[] }) =>
      api.patch(`/custom-fields/${fieldId}/values`, data),
  });
}
