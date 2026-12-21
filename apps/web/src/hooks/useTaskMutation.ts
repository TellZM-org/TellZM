"use client";

import { useMutation } from "@tanstack/react-query";
import { useTaskStore } from "../stores/tasks.store";
import { api } from "../lib/api-client";

type MoveTaskInput = {
  taskId: string;
  sectionId?: string | null;
  projectId?: string;
  sortOrder: number;
};

export function useMoveTask() {
  const moveTask = useTaskStore((s) => s.moveTask);
  const rollbackMove = useTaskStore((s) => s.rollbackMove);

  return useMutation({
    mutationFn: async (input: MoveTaskInput) => {
      return api.post<Record<string, unknown>>(`/tasks/${input.taskId}/move`, {
        sectionId: input.sectionId,
        projectId: input.projectId,
        sortOrder: input.sortOrder,
      });
    },
    onMutate: (input) => {
      moveTask(input.taskId, input.sectionId ?? null, input.sortOrder);
    },
    onError: (_error, input) => {
      rollbackMove(input.taskId);
    },
  });
}
