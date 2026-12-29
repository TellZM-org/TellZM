"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useCreateTask } from "../../hooks/useTasks";
import { useRights } from "../access/ViewOnly";

type SubtaskRecord = Record<string, unknown>;

type SubtaskSectionProps = {
  taskId: string;
  projectId: string;
  parentSectionId: string | null;
  subtasks: SubtaskRecord[];
  onOpenSubtask: (id: string) => void;
};

const STATUS_COLORS: Record<string, string> = {
  todo: "bg-text-muted",
  in_progress: "bg-warning",
  in_review: "bg-info",
  done: "bg-success",
};

export function SubtaskSection({
  taskId,
  projectId,
  parentSectionId,
  subtasks,
  onOpenSubtask,
}: SubtaskSectionProps) {
  // Adding a step needs no right to edit the task above it.
  const mayAdd = useRights().mayCreateTask.allowed;
  const [isExpanded, setIsExpanded] = useState(true);
  const [isAdding, setIsAdding] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const createTask = useCreateTask(projectId);

  const addSubtask = () => {
    if (!newTitle.trim()) return;
    createTask.mutate({
      title: newTitle.trim(),
      status: "todo",
      parentTaskId: taskId,
      sectionId: parentSectionId ?? undefined,
    });
    setNewTitle("");
    setIsAdding(false);
  };

  return (
    <div className="px-4 py-3 border-b border-border">
      <button onClick={() => setIsExpanded(!isExpanded)} className="flex items-center gap-1 mb-2">
        {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="text-sm font-medium text-text">Subtasks</span>
        <span className="text-xs text-text-muted">({subtasks.length})</span>
      </button>

      {isExpanded && (
        <div className="space-y-1">
          {subtasks.map((st) => {
            const id = st["id"] as string;
            const title = st["title"] as string;
            const status = (st["status"] as string) ?? "todo";
            const assignee = st["assignee"] as { name?: string } | null;

            return (
              <button
                key={id}
                onClick={() => onOpenSubtask(id)}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface-2 text-left group"
              >
                <div className={`w-2 h-2 rounded-full shrink-0 ${STATUS_COLORS[status] ?? "bg-text-muted"}`} />
                <span className="text-sm text-text truncate flex-1">{title}</span>
                {assignee && (
                  <div className="w-5 h-5 rounded-full bg-accent flex items-center justify-center text-white text-[9px] font-bold shrink-0">
                    {(assignee.name ?? "?")[0]?.toUpperCase()}
                  </div>
                )}
              </button>
            );
          })}

          {!mayAdd ? null : isAdding ? (
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") addSubtask(); if (e.key === "Escape") setIsAdding(false); }}
              onBlur={() => setIsAdding(false)}
              autoFocus
              placeholder="Subtask title..."
              className="w-full px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
            />
          ) : (
            <button onClick={() => setIsAdding(true)} className="flex items-center gap-1 text-xs text-text-muted hover:text-text mt-1">
              <Plus size={14} /> Add subtask
            </button>
          )}
        </div>
      )}
    </div>
  );
}
