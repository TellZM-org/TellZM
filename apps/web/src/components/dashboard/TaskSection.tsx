"use client";

import Link from "next/link";
import { TaskRow } from "./TaskRow";
import type { DashboardTaskDTO } from "@axon/shared-types";

const VARIANT_STYLES: Record<string, { badge: string; border: string }> = {
  danger: {
    badge: "bg-danger/20 text-danger",
    border: "border-l-danger",
  },
  warning: {
    badge: "bg-warning/20 text-warning",
    border: "border-l-warning",
  },
  default: {
    badge: "bg-surface-2 text-text-muted",
    border: "border-l-accent",
  },
};

type TaskSectionProps = {
  title: string;
  tasks: DashboardTaskDTO[];
  totalCount: number;
  variant: "danger" | "warning" | "default";
  onCompleteTask?: (taskId: string) => void;
  groupParam: string;
  workspaceId?: string;
};

export function TaskSection({
  title,
  tasks,
  totalCount,
  variant,
  onCompleteTask,
  groupParam,
  workspaceId,
}: TaskSectionProps) {
  const styles = VARIANT_STYLES[variant] ?? VARIANT_STYLES["default"]!;

  return (
    <div className={`rounded-lg border border-border bg-surface border-l-2 ${styles.border}`}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium text-text">{title}</h3>
          <span className={`text-xs px-1.5 py-0.5 rounded-full ${styles.badge}`}>
            {totalCount}
          </span>
        </div>
        {totalCount > tasks.length && (
          <Link
            href={`/tasks?group=${groupParam}${workspaceId ? `&workspaceId=${workspaceId}` : ""}`}
            className="text-xs text-accent hover:text-accent-hover transition-colors no-underline"
          >
            View all ({totalCount})
          </Link>
        )}
      </div>

      {/* Task list */}
      <div className="py-1">
        {tasks.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-text-muted">
            No tasks here
          </div>
        ) : (
          tasks.map((task) => (
            <TaskRow key={task.id} task={task} onComplete={onCompleteTask} />
          ))
        )}
      </div>
    </div>
  );
}
