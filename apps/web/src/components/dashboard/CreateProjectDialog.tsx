"use client";

import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X, Loader2 } from "lucide-react";
import { api } from "../../lib/api-client";
import { qk } from "../../lib/queryKeys";

type Workspace = {
  id: string;
  name: string;
  slug: string;
};

type CreateProjectDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  defaultWorkspaceId?: string;
};

export function CreateProjectDialog({
  isOpen,
  onClose,
  workspaces,
  defaultWorkspaceId,
}: CreateProjectDialogProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [workspaceId, setWorkspaceId] = useState(defaultWorkspaceId ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (isOpen) {
      setName("");
      setWorkspaceId(defaultWorkspaceId ?? workspaces[0]?.id ?? "");
      setError("");
    }
  }, [isOpen, defaultWorkspaceId, workspaces]);

  if (!isOpen) return null;

  const handleSubmit = async () => {
    if (!name.trim() || !workspaceId) return;
    setLoading(true);
    setError("");
    try {
      const result = await api.post<{ id: string }>(`/workspaces/${workspaceId}/projects`, {
        name: name.trim(),
      });
      void queryClient.invalidateQueries({ queryKey: qk.dashboard() });
      void queryClient.invalidateQueries({ queryKey: qk.projects(workspaceId) });
      onClose();
      // Navigate to the new project
      const ws = workspaces.find((w) => w.id === workspaceId);
      if (ws && result.id) {
        window.location.href = `/${ws.slug}/projects/${result.id}/board`;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create project");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-text">New Project</h2>
          <button onClick={onClose} className="p-1 text-text-muted hover:text-text transition-colors">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4">
          {workspaces.length > 1 && (
            <div>
              <label className="block text-xs text-text-muted mb-1">Workspace</label>
              <select
                value={workspaceId}
                onChange={(e) => setWorkspaceId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
              >
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>{ws.name}</option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs text-text-muted mb-1">Project Name</label>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSubmit();
                if (e.key === "Escape") onClose();
              }}
              placeholder="e.g., Website Redesign"
              className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50"
            />
          </div>

          {error && <p className="text-xs text-danger">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={onClose}
              className="px-3 py-1.5 text-sm text-text-muted hover:text-text transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={() => void handleSubmit()}
              disabled={!name.trim() || !workspaceId || loading}
              className="flex items-center gap-1.5 px-4 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
            >
              {loading && <Loader2 size={14} className="animate-spin" />}
              Create Project
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
