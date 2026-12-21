"use client";

import { Plus, FolderPlus } from "lucide-react";

type QuickActionsProps = {
  onNewTask: () => void;
  onNewProject: () => void;
  showNewProject?: boolean;
};

export function QuickActions({ onNewTask, onNewProject, showNewProject = true }: QuickActionsProps) {
  return (
    <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
      <button
        type="button"
        onClick={onNewTask}
        className="flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium bg-accent text-white hover:bg-accent-hover transition-colors"
      >
        <Plus size={16} />
        New Task
      </button>
      {showNewProject ? (
        <button
          type="button"
          onClick={onNewProject}
          className="flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium bg-surface-2 text-text border border-border hover:bg-border transition-colors"
        >
          <FolderPlus size={16} />
          New Project
        </button>
      ) : null}
    </div>
  );
}
