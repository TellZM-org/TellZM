"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { taskPath } from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { isTaskUnavailable, useTask } from "../../hooks/useTasks";
import { TaskDetail } from "./TaskDetail";
import { TaskUnavailable } from "./TaskUnavailable";

/**
 * Where every link to a task leads (`taskPath`). Somebody who can open the project gets the board with the task;
 * somebody who has the task only by an assignment gets the task alone.
 */
export function TaskPage({ workspaceSlug, taskId }: { workspaceSlug: string; taskId: string }) {
  const router = useRouter();
  const companySlug = useCompanySlug();
  const { data: task, error } = useTask(taskId);
  const prefix = `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}`;
  const board =
    task !== undefined && task.access !== "assignment"
      ? `${prefix}/projects/${task.projectId}/board?taskId=${encodeURIComponent(task.id)}`
      : null;

  useEffect(() => {
    if (board !== null) router.replace(board);
  }, [board, router]);

  // First, because a task that closes while it is open keeps its last data.
  if (isTaskUnavailable(error)) return <TaskUnavailable backHref={`${prefix}/work`} />;
  if (task === undefined && error) {
    return (
      <p role="alert" className="p-6 text-sm text-text-muted">
        The task could not be loaded. Try again in a moment.
      </p>
    );
  }
  if (task === undefined || board !== null) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="animate-spin text-text-muted" size={24} aria-label="Loading the task" />
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl bg-surface md:my-6 md:rounded-lg md:border md:border-border">
        <p className="px-4 py-3 text-xs text-text-muted border-b border-border">
          <span className="font-medium text-text">{task.project?.name}</span>
          {" · You see only this task and what is below it, because it is assigned to you. The rest of the project is closed to you."}
        </p>
        <TaskDetail
          key={task.id}
          task={task}
          onOpenTask={(id) => router.push(taskPath(workspaceSlug, id, companySlug))}
          onClose={() => router.push(`${prefix}/work`)}
        />
      </div>
    </div>
  );
}
