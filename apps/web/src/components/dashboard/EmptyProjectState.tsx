"use client";

import { FolderPlus, Plus } from "lucide-react";

type EmptyProjectStateProps = {
  onCreateProject: () => void;
  workspaceName?: string;
  showCreate?: boolean;
};

export function EmptyProjectState({ onCreateProject, workspaceName, showCreate = true }: EmptyProjectStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <FolderPlus size={48} className="text-text-muted/40 mb-4" />
      <h2 className="text-lg font-medium text-text mb-1">
        {workspaceName
          ? `Start your first project in ${workspaceName}`
          : "Start your first project"}
      </h2>
      <p className="text-sm text-text-muted mb-6 max-w-md">
        Create a project to organize tasks, track progress, and collaborate with your team.
      </p>
      {showCreate ? (
        <button
          type="button"
          onClick={onCreateProject}
          className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
        >
          <Plus size={16} />
          Create Project
        </button>
      ) : null}
    </div>
  );
}
