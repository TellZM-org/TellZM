"use client";

import { useState, use } from "react";
import { Tag, Trash2, Plus, Loader2 } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useIsGuest, useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import { api } from "../../../../../src/lib/api-client";
import { qk } from "../../../../../src/lib/queryKeys";

type TagItem = {
  id: string;
  name: string;
  color: string;
};

const DEFAULT_COLORS = [
  "#F87171",
  "#FB923C",
  "#FBBF24",
  "#34D399",
  "#60A5FA",
  "#A78BFA",
  "#F472B6",
  "#888884",
];

export default function TagsSettingsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const queryClient = useQueryClient();
  const { data: workspaces, isLoading: wsLoading } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";
  const isGuest = useIsGuest(workspace?.id);

  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState(DEFAULT_COLORS[0] ?? "#F87171");

  const { data: tags, isLoading: tagsLoading } = useQuery({
    queryKey: qk.tags(workspaceId),
    queryFn: () => api.get<TagItem[]>(`/workspaces/${workspaceId}/tags`),
    enabled: !!workspaceId,
  });

  const createMutation = useMutation({
    mutationFn: (data: { name: string; color: string }) =>
      api.post<TagItem>(`/workspaces/${workspaceId}/tags`, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.tags(workspaceId) });
      setNewName("");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (tagId: string) => api.delete<{ deleted: boolean }>(`/tags/${tagId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.tags(workspaceId) });
    },
  });

  const handleCreate = () => {
    if (!newName.trim() || !workspaceId) return;
    createMutation.mutate({ name: newName.trim(), color: newColor });
  };

  const handleDelete = (tagId: string) => {
    deleteMutation.mutate(tagId);
  };

  const isLoading = wsLoading || tagsLoading;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-8 text-center text-sm text-text-muted">
        Workspace not found.
      </div>
    );
  }

  const tagList = tags ?? [];

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <div className="mb-6">
        <h1 className="flex items-center gap-2 text-xl font-semibold text-text">
          <Tag className="h-5 w-5" />
          Tags
        </h1>
        <p className="mt-1 text-sm text-text-muted">
          Manage workspace tags used across all projects.
        </p>
      </div>

      {/* Tag list */}
      <div className="mb-8 rounded-lg border border-border bg-surface">
        {tagList.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-text-muted">
            No tags yet.{!isGuest && " Create one below."}
          </div>
        )}

        {tagList.map((tag, index) => (
          <div
            key={tag.id}
            className={`flex items-center gap-3 px-4 py-3 ${
              index < tagList.length - 1 ? "border-b border-border" : ""
            }`}
          >
            <span
              className="h-3 w-3 rounded-full shrink-0"
              style={{ backgroundColor: tag.color }}
            />
            <span className="flex-1 text-sm text-text">{tag.name}</span>
            {!isGuest && (
              <button
                onClick={() => handleDelete(tag.id)}
                disabled={deleteMutation.isPending}
                className="rounded p-1 text-text-muted hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-50"
                title="Delete tag"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        ))}
      </div>

      {/* Create tag form */}
      {!isGuest && (
        <div className="rounded-lg border border-border bg-surface p-4">
          <h2 className="mb-3 text-sm font-medium text-text">Create new tag</h2>

          {createMutation.isError && (
            <p className="mb-2 text-xs text-[var(--color-danger)]">
              {createMutation.error?.message ?? "Failed to create tag"}
            </p>
          )}

          <div className="flex items-end gap-3">
            <div className="flex-1">
              <label className="mb-1 block text-xs text-text-muted">Name</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Tag name..."
                className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-text outline-none focus:border-accent placeholder:text-text-muted"
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreate();
                }}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-text-muted">Color</label>
              <div className="flex gap-1.5">
                {DEFAULT_COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setNewColor(c)}
                    className={`h-7 w-7 rounded-md border-2 transition-colors ${
                      newColor === c ? "border-text" : "border-transparent"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>

            <button
              onClick={handleCreate}
              disabled={!newName.trim() || createMutation.isPending}
              className="flex items-center gap-1.5 rounded-md bg-accent px-4 py-2 text-sm font-medium text-text hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {createMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              Create
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
