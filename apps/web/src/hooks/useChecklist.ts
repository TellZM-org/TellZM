"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

type ChecklistItem = {
  id: string;
  title: string;
  isCompleted: boolean;
  isRecurring: boolean;
  sortOrder: number;
  mandatory?: boolean;
  flagCount?: number;
};

// Most checklist data lives inside the parent task query (`["task", id]`).
// These mutations optimistically patch that cache so the UI updates instantly.

export function useToggleChecklistItem(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, isCompleted }: { itemId: string; isCompleted: boolean }) =>
      api.patch<ChecklistItem>(`/tasks/${taskId}/checklist/${itemId}`, { isCompleted }),
    onMutate: async ({ itemId, isCompleted }) => {
      await qc.cancelQueries({ queryKey: ["task", taskId] });
      const prev = qc.getQueryData<Record<string, unknown>>(["task", taskId]);
      if (prev) {
        const items = (prev["checklistItems"] as ChecklistItem[] | undefined) ?? [];
        qc.setQueryData(["task", taskId], {
          ...prev,
          checklistItems: items.map((i) =>
            i.id === itemId ? { ...i, isCompleted } : i,
          ),
        });
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(["task", taskId], ctx.prev);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["task", taskId] });
    },
  });
}

export function useToggleChecklistItemMandatory(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, mandatory }: { itemId: string; mandatory: boolean }) =>
      api.patch<ChecklistItem>(`/tasks/${taskId}/checklist/${itemId}`, { mandatory }),
    onMutate: async ({ itemId, mandatory }) => {
      await qc.cancelQueries({ queryKey: ["task", taskId] });
      const prev = qc.getQueryData<Record<string, unknown>>(["task", taskId]);
      if (prev) {
        const items = (prev["checklistItems"] as ChecklistItem[] | undefined) ?? [];
        qc.setQueryData(["task", taskId], {
          ...prev,
          checklistItems: items.map((i) =>
            i.id === itemId ? { ...i, mandatory } : i,
          ),
        });
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(["task", taskId], ctx.prev);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["task", taskId] });
    },
  });
}

export function useFlagChecklistItem(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, reason }: { itemId: string; reason?: string }) =>
      api.post<{ itemId: string; totalFlagCount: number }>(
        `/tasks/${taskId}/checklist/${itemId}/flag`,
        reason ? { reason } : undefined,
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["task", taskId] });
    },
  });
}

export function useUnflagChecklistItem(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId }: { itemId: string }) =>
      api.delete<{ itemId: string; totalFlagCount: number }>(
        `/tasks/${taskId}/checklist/${itemId}/flag`,
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["task", taskId] });
    },
  });
}
