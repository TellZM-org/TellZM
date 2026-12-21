"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

// A task's activity log, read in full with the actor and, for a change a workflow made, the
// workflow (spec 080, T082). It is read only when the Activity tab is open: `enabled` says so, and
// the caller shows the short list from the task fetch until this one lands.

export type TaskActivityEntry = {
  id: string;
  type: string;
  before: unknown;
  after: unknown;
  actorId: string | null;
  actor?: { id: string; name: string | null; email: string; avatarUrl: string | null } | null;
  /** Set when a workflow made the change. `name` is null when that workflow has since been deleted. */
  workflow?: { id: string; name: string | null } | null;
  createdAt: string;
};

export function useTaskActivity(taskId: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.taskActivity(taskId),
    queryFn: () => api.get<TaskActivityEntry[]>(`/tasks/${taskId}/activity`),
    enabled: enabled && taskId !== "",
  });
}
