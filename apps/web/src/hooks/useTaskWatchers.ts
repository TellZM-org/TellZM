"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

/** A person watching a task, as GET /tasks/:taskId/watchers lists them (spec 080, T120). */
export type TaskWatcher = { userId: string; name: string | null; createdAt: string };

/** Who is being added to, or removed from, the watchers. The name is only for the optimistic row. */
export type WatcherChange = { userId: string; name: string | null };

export function useTaskWatchers(taskId: string | undefined) {
  return useQuery({
    queryKey: qk.taskWatchers(taskId ?? ""),
    queryFn: () => api.get<TaskWatcher[]>(`/tasks/${taskId}/watchers`),
    enabled: !!taskId,
  });
}

/**
 * Adds a watcher. The list shows the new watcher at once; if the server refuses, the list goes back to
 * what it was. The list is read again when the request settles, so the server's answer wins.
 */
export function useWatchTask(taskId: string) {
  const qc = useQueryClient();
  const key = qk.taskWatchers(taskId);
  return useMutation({
    mutationFn: (change: WatcherChange) => api.post<TaskWatcher>(`/tasks/${taskId}/watchers`, { userId: change.userId }),
    onMutate: async (change) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<TaskWatcher[]>(key);
      const added: TaskWatcher = { userId: change.userId, name: change.name, createdAt: new Date().toISOString() };
      qc.setQueryData<TaskWatcher[]>(key, (old = []) => [...old.filter((w) => w.userId !== change.userId), added]);
      return { previous };
    },
    onError: (_error, _change, context) => {
      if (context?.previous !== undefined) qc.setQueryData<TaskWatcher[]>(key, context.previous);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}

/** Removes a watcher. Optimistic, with the same rollback and re-read as useWatchTask. */
export function useUnwatchTask(taskId: string) {
  const qc = useQueryClient();
  const key = qk.taskWatchers(taskId);
  return useMutation({
    mutationFn: (userId: string) => api.delete(`/tasks/${taskId}/watchers/${userId}`),
    onMutate: async (userId) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<TaskWatcher[]>(key);
      qc.setQueryData<TaskWatcher[]>(key, (old = []) => old.filter((w) => w.userId !== userId));
      return { previous };
    },
    onError: (_error, _userId, context) => {
      if (context?.previous !== undefined) qc.setQueryData<TaskWatcher[]>(key, context.previous);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}
