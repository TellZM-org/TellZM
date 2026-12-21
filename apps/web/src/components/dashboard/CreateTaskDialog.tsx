"use client";

import { useState, useCallback, useEffect } from "react";
import { X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import { qk } from "../../lib/queryKeys";

type WorkspaceOption = {
  id: string;
  name: string;
  slug: string;
  projects: Array<{ id: string; name: string; color: string | null }>;
};

type CreateTaskDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaces: WorkspaceOption[];
};

const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] as const;

export function CreateTaskDialog({ isOpen, onClose, workspaces }: CreateTaskDialogProps) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<string>("MEDIUM");
  const [dueDate, setDueDate] = useState("");
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");

  const selectedWorkspace = workspaces.find((w) => w.id === selectedWorkspaceId);
  const projects = selectedWorkspace?.projects ?? [];

  // Set defaults when dialog opens
  useEffect(() => {
    if (isOpen && workspaces.length > 0) {
      const ws = workspaces[0]!;
      setSelectedWorkspaceId(ws.id);
      setSelectedProjectId(ws.projects[0]?.id ?? "");
      setTitle("");
      setPriority("MEDIUM");
      setDueDate("");
      setError("");
    }
  }, [isOpen, workspaces]);

  // Reset project when workspace changes
  const handleWorkspaceChange = useCallback(
    (wsId: string) => {
      setSelectedWorkspaceId(wsId);
      const ws = workspaces.find((w) => w.id === wsId);
      setSelectedProjectId(ws?.projects[0]?.id ?? "");
    },
    [workspaces],
  );

  const handleSubmit = useCallback(async () => {
    if (!title.trim() || !selectedProjectId) return;

    setIsSubmitting(true);
    setError("");

    try {
      await api.post("/tasks", {
        title: title.trim(),
        priority,
        dueDate: dueDate || undefined,
        projectId: selectedProjectId,
      });

      await queryClient.invalidateQueries({ queryKey: qk.dashboard() });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create task");
    } finally {
      setIsSubmitting(false);
    }
  }, [title, priority, dueDate, selectedProjectId, queryClient, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Overlay */}
      <div
        className="absolute inset-0 bg-black/50"
        onClick={onClose}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
        role="button"
        tabIndex={-1}
        aria-label="Close dialog"
      />

      {/* Dialog */}
      <div className="relative w-full max-w-md bg-surface border border-border rounded-lg shadow-xl z-10">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="text-sm font-medium text-text">New Task</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-text-muted hover:text-text transition-colors"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4">
          {/* Title */}
          <div>
            <label htmlFor="task-title" className="block text-xs font-medium text-text-muted mb-1">
              Title
            </label>
            <input
              id="task-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Task title..."
              className="w-full px-3 py-2 rounded-md bg-bg border border-border text-sm text-text placeholder:text-text-muted/50 focus:outline-none focus:border-accent transition-colors"
              autoFocus
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void handleSubmit(); } }}
            />
          </div>

          {/* Workspace */}
          <div>
            <label htmlFor="task-workspace" className="block text-xs font-medium text-text-muted mb-1">
              Workspace
            </label>
            <select
              id="task-workspace"
              value={selectedWorkspaceId}
              onChange={(e) => handleWorkspaceChange(e.target.value)}
              className="w-full px-3 py-2 rounded-md bg-bg border border-border text-sm text-text focus:outline-none focus:border-accent transition-colors"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </select>
          </div>

          {/* Project */}
          <div>
            <label htmlFor="task-project" className="block text-xs font-medium text-text-muted mb-1">
              Project
            </label>
            <select
              id="task-project"
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="w-full px-3 py-2 rounded-md bg-bg border border-border text-sm text-text focus:outline-none focus:border-accent transition-colors"
            >
              {projects.length === 0 && (
                <option value="">No projects</option>
              )}
              {projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.name}
                </option>
              ))}
            </select>
          </div>

          {/* Priority & Due Date row */}
          <div className="flex gap-3">
            <div className="flex-1">
              <label htmlFor="task-priority" className="block text-xs font-medium text-text-muted mb-1">
                Priority
              </label>
              <select
                id="task-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-bg border border-border text-sm text-text focus:outline-none focus:border-accent transition-colors"
              >
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p.charAt(0) + p.slice(1).toLowerCase()}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1">
              <label htmlFor="task-due" className="block text-xs font-medium text-text-muted mb-1">
                Due Date
              </label>
              <input
                id="task-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-bg border border-border text-sm text-text focus:outline-none focus:border-accent transition-colors"
              />
            </div>
          </div>

          {/* Error */}
          {error && (
            <p className="text-xs text-danger">{error}</p>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md text-sm text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={isSubmitting || !title.trim() || !selectedProjectId}
            className="px-3 py-1.5 rounded-md text-sm font-medium bg-accent text-white hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? "Creating..." : "Create Task"}
          </button>
        </div>
      </div>
    </div>
  );
}
