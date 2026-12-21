"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

export type TemplateLink = { label: string; url: string };

export type DecisionTree = {
  branches: Array<{
    id: string;
    label: string;
    itemIds: string[];
  }>;
};

export type ProcessGuidance = {
  recipe?: unknown | null;
  quickNotes?: unknown | null;
  templateLinks?: TemplateLink[];
  decisionTree?: DecisionTree | null;
};

type GuidanceResponse = {
  taskId: string;
  guidance: ProcessGuidance | null;
};

export function useTaskGuidance(taskId: string | undefined) {
  return useQuery({
    queryKey: ["taskGuidance", taskId ?? ""],
    queryFn: () => api.get<GuidanceResponse>(`/tasks/${taskId}/guidance`),
    enabled: !!taskId,
  });
}

export function useUpdateTaskGuidance(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (guidance: ProcessGuidance) =>
      api.put<GuidanceResponse>(`/tasks/${taskId}/guidance`, guidance),
    // Optimistic update: write the new guidance into the cache immediately
    // so the editor doesn't flicker between debounced saves.
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: ["taskGuidance", taskId] });
      const prev = qc.getQueryData<GuidanceResponse>(["taskGuidance", taskId]);
      qc.setQueryData<GuidanceResponse>(["taskGuidance", taskId], {
        taskId,
        guidance: next,
      });
      return { prev };
    },
    onError: (_err, _next, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(["taskGuidance", taskId], ctx.prev);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["taskGuidance", taskId] });
    },
  });
}
