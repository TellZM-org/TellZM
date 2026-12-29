"use client";

import Link from "next/link";
import { Circle, CheckCircle2 } from "lucide-react";
import type { DashboardTaskDTO } from "@axon/shared-types";
import { taskPath } from "@axon/shared-types";
import { useMe } from "../../hooks/useWorkspace";
import { useWorkRights } from "../../hooks/useWorkRights";

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "#F87171",
  HIGH: "#FB923C",
  MEDIUM: "#FBBF24",
  LOW: "#60A5FA",
  NONE: "#888884",
};

function getRelativeDateLabel(dateStr: string): { label: string; isOverdue: boolean } {
  const now = new Date();
  const due = new Date(dateStr);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueStart = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  const diffMs = dueStart.getTime() - todayStart.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    const absDays = Math.abs(diffDays);
    return { label: absDays === 1 ? "1 day ago" : `${absDays} days ago`, isOverdue: true };
  }
  if (diffDays === 0) return { label: "today", isOverdue: false };
  if (diffDays === 1) return { label: "tomorrow", isOverdue: false };
  return { label: `in ${diffDays} days`, isOverdue: false };
}

type TaskRowProps = {
  task: DashboardTaskDTO;
  onComplete?: (taskId: string) => void;
};

export function TaskRow({ task, onComplete }: TaskRowProps) {
  // The list can hold tasks of several workspaces, with another role in each. All of them are assigned to the person.
  const { data: me } = useMe();
  const mayComplete = useWorkRights(onComplete ? task.workspaceId : undefined).mayEditTask({ assigneeId: me?.id }).allowed;
  const due = task.dueDate ? getRelativeDateLabel(task.dueDate) : null;
  const priorityColor = PRIORITY_COLORS[task.priority] ?? PRIORITY_COLORS.NONE;

  return (
    <div className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-surface-2 transition-colors group">
      {/* Checkbox */}
      {onComplete && mayComplete && (
        <button
          type="button"
          onClick={() => onComplete(task.id)}
          className="flex-shrink-0 text-text-muted hover:text-success transition-colors"
          aria-label="Complete task"
        >
          <Circle size={18} className="group-hover:hidden" />
          <CheckCircle2 size={18} className="hidden group-hover:block" />
        </button>
      )}

      {/* Title */}
      <Link
        href={taskPath(task.workspaceSlug, task.id)}
        className="flex-1 text-sm text-text hover:text-accent transition-colors truncate no-underline"
      >
        {task.title}
      </Link>

      {/* Project */}
      <div className="flex items-center gap-1.5 flex-shrink-0">
        <div
          className="w-2 h-2 rounded-sm"
          style={{ backgroundColor: task.projectColor ?? "var(--color-accent)" }}
        />
        <span className="text-xs text-text-muted truncate max-w-[120px]">
          {task.projectName}
        </span>
      </div>

      {/* Workspace badge */}
      <span className="text-[10px] bg-surface-2 px-1.5 py-0.5 rounded text-text-muted flex-shrink-0">
        {task.workspaceName}
      </span>

      {/* Priority dot */}
      <div
        className="w-2 h-2 rounded-full flex-shrink-0"
        style={{ backgroundColor: priorityColor }}
        title={task.priority}
      />

      {/* Due date */}
      {due && (
        <span
          className={`text-xs flex-shrink-0 ${due.isOverdue ? "text-danger" : "text-text-muted"}`}
        >
          {due.label}
        </span>
      )}
    </div>
  );
}
