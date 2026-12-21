"use client";

import { Calendar, CheckSquare } from "lucide-react";

type TaskRecord = Record<string, unknown>;

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "bg-priority-urgent",
  HIGH: "bg-priority-high",
  MEDIUM: "bg-priority-medium",
  LOW: "bg-priority-low",
  NONE: "bg-priority-none",
};

type TaskCardGhostProps = {
  task: TaskRecord;
};

export function TaskCardGhost({ task }: TaskCardGhostProps) {
  const priority = (task["priority"] as string) ?? "NONE";
  const title = (task["title"] as string) ?? "";
  const dueDate = task["dueDate"] as string | null;
  const assignee = task["assignee"] as { name?: string } | null;

  return (
    <div
      className="bg-surface-2 border border-accent rounded-lg p-3 shadow-xl w-72"
      style={{ transform: "rotate(2deg)" }}
    >
      <div className="flex items-start gap-2">
        <div className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${PRIORITY_COLORS[priority] ?? "bg-priority-none"}`} />
        <p className="text-sm text-text line-clamp-2 flex-1">{title}</p>
      </div>
      <div className="flex items-center justify-between mt-2 text-xs text-text-muted">
        <div className="flex items-center gap-3">
          {dueDate && (
            <span className="flex items-center gap-1">
              <Calendar size={12} />
              {new Date(dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
            </span>
          )}
        </div>
        {assignee && (
          <div className="w-6 h-6 rounded-full bg-accent flex items-center justify-center text-white text-[10px] font-bold">
            {(assignee.name ?? "?")[0]?.toUpperCase()}
          </div>
        )}
      </div>
    </div>
  );
}
