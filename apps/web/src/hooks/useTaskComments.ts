"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

// A task's comments, and the writes that change them. A comment is part of the task's activity
// (the Activity tab lists "commented", "comment edited", "comment deleted"), so every successful
// write refreshes the comments and the activity log together.

export type TaskCommentRecord = {
  id: string;
  body: unknown;
  isEdited: boolean;
  createdAt: string;
  author: { id: string; name: string | null; avatarUrl: string | null };
};

/** The answer to a written comment: `notTold` are the people it mentions who cannot open the task (spec 086). */
export type WrittenComment = { notTold?: { id: string; name: string | null }[] };

export function useTaskComments(taskId: string) {
  return useQuery({
    queryKey: qk.taskComments(taskId),
    queryFn: () => api.get<TaskCommentRecord[]>(`/tasks/${taskId}/comments`),
    enabled: taskId !== "",
  });
}

/** Creates, edits and deletes a task's comments. Each success invalidates the comments and the activity. */
export function useTaskCommentMutations(taskId: string) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.taskComments(taskId) });
    void qc.invalidateQueries({ queryKey: qk.taskActivity(taskId) });
  };

  const create = useMutation({
    mutationFn: (body: string | Record<string, unknown>) => api.post<WrittenComment>(`/tasks/${taskId}/comments`, { body }),
    onSuccess: refresh,
  });

  const edit = useMutation({
    mutationFn: ({
      commentId,
      body,
    }: {
      commentId: string;
      body: string | Record<string, unknown>;
    }) => api.patch<WrittenComment>(`/tasks/${taskId}/comments/${commentId}`, { body }),
    onSuccess: refresh,
  });

  const remove = useMutation({
    mutationFn: (commentId: string) => api.delete(`/tasks/${taskId}/comments/${commentId}`),
    onSuccess: refresh,
  });

  return { create, edit, remove };
}
