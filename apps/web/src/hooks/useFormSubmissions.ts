"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";

const formKeys = {
  all: ["form-submissions"] as const,
  list: (pageId: string, blockId: string) => ["form-submissions", "list", pageId, blockId] as const,
};

export function useSubmitForm(pageId: string, blockId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post(apiPath`/pages/${pageId}/blocks/${blockId}/submit`, { values: data }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formKeys.list(pageId, blockId) });
    },
  });
}

export function useDeleteSubmission(pageId: string, blockId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (submissionId: string) =>
      api.delete(apiPath`/pages/${pageId}/blocks/${blockId}/submissions/${submissionId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: formKeys.list(pageId, blockId) });
    },
  });
}

export function useFormSubmissions(pageId: string | undefined, blockId: string | undefined) {
  return useQuery({
    queryKey: formKeys.list(pageId ?? "", blockId ?? ""),
    queryFn: () => api.get(apiPath`/pages/${pageId}/blocks/${blockId}/submissions`),
    enabled: !!pageId && !!blockId,
  });
}
