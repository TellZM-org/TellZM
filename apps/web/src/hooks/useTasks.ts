"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api-client";
import type { NextTo } from "../lib/dnd/dropPlace";

type Task = {
  id: string;
  title: string;
  status: string;
  priority: string;
  sectionId: string | null;
  subSectionId: string | null;
  projectId: string;
  workspaceId: string;
  assigneeId: string | null;
  dueDate: string | null;
  sortOrder: number;
  description: unknown;
  assignee: {
    id: string;
    name: string | null;
    email: string;
    avatarUrl: string | null;
  } | null;
  _count?: { subtasks: number; checklistItems: number };
};

export function useProjectTasks(
  projectId: string | undefined,
  opts?: { includeSubtasks?: boolean; includeChecklists?: boolean },
) {
  const includeSubtasks = opts?.includeSubtasks ?? false;
  const includeChecklists = opts?.includeChecklists ?? false;
  return useQuery({
    queryKey: [
      "tasks",
      projectId,
      includeSubtasks ? "all" : "roots",
      includeChecklists ? "with-checklists" : "no-checklists",
    ],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (includeSubtasks) qs.set("includeSubtasks", "true");
      if (includeChecklists) qs.set("includeChecklists", "true");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return api.get<Task[]>(`/projects/${projectId}/tasks${suffix}`);
    },
    enabled: !!projectId,
  });
}

export function useTask(taskId: string | undefined) {
  return useQuery({
    queryKey: ["task", taskId],
    queryFn: () => api.get<Task>(`/tasks/${taskId}`),
    enabled: !!taskId,
    // Don't retry on 404 — a 404 means the task is gone (deleted or no longer
    // accessible); retrying just delays the UI from recovering.
    retry: (failureCount, err) => {
      if (err instanceof ApiError && err.status === 404) return false;
      return failureCount < 2;
    },
  });
}

export function useCreateTask(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      title: string;
      sectionId?: string | null;
      parentTaskId?: string;
      status?: string;
      priority?: string;
      /** Explicit fractional sortOrder — when present the server keeps it
       *  instead of computing an append position. Used by positional
       *  inserters that put the new task between two existing rows. */
      sortOrder?: number;
    }) => api.post<Task>("/tasks", { ...data, projectId }),
    onSuccess: (_task, variables) => {
      void qc.invalidateQueries({ queryKey: ["tasks", projectId] });
      if (variables.parentTaskId) {
        void qc.invalidateQueries({ queryKey: ["task", variables.parentTaskId] });
      }
    },
  });
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskId,
      data,
    }: {
      taskId: string;
      data: {
        title?: string;
        description?: unknown;
        status?: string;
        priority?: string;
        assigneeId?: string | null;
        dueDate?: string | null;
        startDate?: string | null;
        sectionId?: string | null;
        subSectionId?: string | null;
        estimateMinutes?: number | null;
        teamId?: string | null;
      };
    }) => api.patch<Task>(`/tasks/${taskId}`, data),
    onMutate: async ({ taskId, data }) => {
      // Optimistic update — patch every tasks-list cache that holds this
      // task so the views re-render with the new values immediately. The
      // network round-trip happens in parallel; onError reverts.
      const queries = qc.getQueriesData<Array<Record<string, unknown>>>({ queryKey: ["tasks"] });
      const previous: Array<[unknown, unknown]> = [];
      for (const [key, list] of queries) {
        if (!Array.isArray(list)) continue;
        previous.push([key, list]);
        qc.setQueryData(
          key as readonly unknown[],
          list.map((t) => (t["id"] === taskId ? { ...t, ...data } : t)),
        );
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, prev] of ctx?.previous ?? []) {
        qc.setQueryData(key as readonly unknown[], prev);
      }
    },
    onSettled: (task) => {
      const pid = task?.projectId;
      if (pid) {
        void qc.invalidateQueries({ queryKey: ["tasks", pid] });
        void qc.invalidateQueries({ queryKey: ["task", task!.id] });
      } else {
        void qc.invalidateQueries({ queryKey: ["tasks"] });
      }
    },
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) =>
      api.delete<{ deleted: boolean }>(`/tasks/${taskId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}

export function useMoveTaskMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskId,
      ...data
    }: {
      taskId: string;
      sectionId?: string | null;
      subSectionId?: string | null;
      /** Null: into an empty column. */
      nextTo: NextTo | null;
    }) => api.post<Task>(`/tasks/${taskId}/move`, { ...data, nextTo: data.nextTo ?? undefined, sortOrder: 0 }),
    onMutate: async ({ taskId, sectionId, subSectionId, nextTo }) => {
      // Apply the move to every cached tasks list immediately so the
      // kanban/board/list re-renders snap to the new column/milestone
      // without waiting for the server round trip.
      const queries = qc.getQueriesData<Array<Record<string, unknown>>>({ queryKey: ["tasks"] });
      const previous: Array<[unknown, unknown]> = [];
      for (const [key, list] of queries) {
        if (!Array.isArray(list)) continue;
        const task = list.find((t) => t["id"] === taskId);
        if (!task) continue;
        previous.push([key, list]);
        const others = list.filter((t) => t !== task);
        const at = others.findIndex((t) => t["id"] === nextTo?.taskId);
        // The same number as its neighbour, and its place in the list decides: sorting leaves it there.
        const moved = {
          ...task,
          ...(sectionId !== undefined ? { sectionId } : {}),
          ...(subSectionId !== undefined ? { subSectionId } : {}),
          ...(at >= 0 ? { sortOrder: others[at]?.["sortOrder"] } : {}),
        };
        others.splice(at < 0 ? others.length : nextTo?.side === "before" ? at : at + 1, 0, moved);
        qc.setQueryData(key as readonly unknown[], others);
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, prev] of ctx?.previous ?? []) {
        qc.setQueryData(key as readonly unknown[], prev);
      }
    },
    onSettled: (task) => {
      const pid = task?.projectId;
      if (pid) void qc.invalidateQueries({ queryKey: ["tasks", pid] });
      else void qc.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}
