"use client";

import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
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

function patchItem(qc: QueryClient, taskId: string, itemId: string, change: (item: ChecklistItem) => Partial<ChecklistItem>): void {
  qc.setQueryData<Record<string, unknown>>(["task", taskId], (task) => {
    const items = task?.["checklistItems"] as ChecklistItem[] | undefined;
    return items ? { ...task, checklistItems: items.map((item) => (item.id === itemId ? { ...item, ...change(item) } : item)) } : task;
  });
}

export function useToggleChecklistItem(taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, isCompleted }: { itemId: string; isCompleted: boolean }) =>
      api.patch<ChecklistItem>(`/tasks/${taskId}/checklist/${itemId}`, { isCompleted }),
    onMutate: async ({ itemId, isCompleted }) => {
      await qc.cancelQueries({ queryKey: ["task", taskId] });
      patchItem(qc, taskId, itemId, () => ({ isCompleted }));
    },
    // Only this item goes back: others can be on their way at the same time.
    onError: (_err, { itemId, isCompleted }) => patchItem(qc, taskId, itemId, (item) => (item.isCompleted === isCompleted ? { isCompleted: !isCompleted } : {})),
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
      patchItem(qc, taskId, itemId, () => ({ mandatory }));
    },
    // Only this item goes back: others can be on their way at the same time.
    onError: (_err, { itemId, mandatory }) => patchItem(qc, taskId, itemId, (item) => (item.mandatory === mandatory ? { mandatory: !mandatory } : {})),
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
