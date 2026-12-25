"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ASSIGNEE_CANNOT_SEE, type TaskAccessVia } from "@axon/shared-types";
import { api, ApiError } from "../lib/api-client";
import { isClosedAnswer } from "../lib/closed-answer";
import { useToast } from "../components/ui/Toast";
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

export type TaskLinkEntry =
  | { id: string; linkType: string; closed?: undefined; source?: { id: string; title: string }; target?: { id: string; title: string } }
  | { id: string; linkType: string; closed: true };

/** One task with everything its screen shows. */
export type TaskDetailData = Task & {
  /** "assignment": the project is closed to the person, who sees this task and those below it. */
  access?: TaskAccessVia;
  project?: {
    id: string;
    name: string;
    processTemplateId: string | null;
    fields?: Array<{ id: string; name: string; type: string; config: Record<string, unknown> | null; sortOrder: number; isRequired: boolean }>;
    statuses?: Array<{ value: string; label: string }>;
  };
  subtasks?: Record<string, unknown>[];
  checklistItems?: { id: string; title: string; isCompleted: boolean; isRecurring: boolean; sortOrder: number; mandatory?: boolean }[];
  activityLog?: { id: string; type: string; before: unknown; after: unknown; actorId: string | null; createdAt: string }[];
  links?: TaskLinkEntry[];
  linkedFrom?: TaskLinkEntry[];
  attachments?: { id: string; name: string; url: string; mimeType: string; sizeBytes: number }[];
};

/** The server's answer that the task is gone, or closed to this person. Asking again does not help. */
export function isTaskUnavailable(error: unknown): boolean {
  return isClosedAnswer(error);
}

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
    queryFn: () => api.get<TaskDetailData>(`/tasks/${taskId}`),
    enabled: !!taskId,
    retry: (failureCount, err) => !isTaskUnavailable(err) && failureCount < 2,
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
  const { toast } = useToast();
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
    onError: (err, _vars, ctx) => {
      // The screen takes the choice back: say why.
      if (err instanceof ApiError && err.code === ASSIGNEE_CANNOT_SEE) toast("error", err.message);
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
