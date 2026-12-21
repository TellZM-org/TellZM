"use client";

import { useState } from "react";
import {
  Tag,
  Plus,
  Trash2,
  GripVertical,
  Loader2,
  X,
  Check,
  Zap,
} from "lucide-react";
import {
  useBuckets,
  useCreateBucket,
  useUpdateBucket,
  useDeleteBucket,
} from "../../hooks/useBuckets";
import { BucketMappingRules } from "./BucketMappingRules";

const PRESET_COLORS = [
  "#7C6FF7", // accent
  "#34D399", // success
  "#FBBF24", // warning
  "#F87171", // danger
  "#60A5FA", // info
  "#FB923C", // orange
  "#A78BFA", // violet
  "#F472B6", // pink
];

const MAX_BUCKETS = 20;

type ManagerTab = "buckets" | "rules";

export function BucketManager() {
  const { data: buckets, isLoading } = useBuckets();
  const createMutation = useCreateBucket();
  const updateMutation = useUpdateBucket();
  const deleteMutation = useDeleteBucket();

  const [activeTab, setActiveTab] = useState<ManagerTab>("buckets");
  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState(PRESET_COLORS[0] ?? "#7C6FF7");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const bucketList = buckets ?? [];
  const atLimit = bucketList.length >= MAX_BUCKETS;

  const handleCreate = () => {
    if (!newName.trim()) return;
    createMutation.mutate(
      { name: newName.trim(), color: newColor },
      {
        onSuccess: () => {
          setNewName("");
          setNewColor(PRESET_COLORS[0] ?? "#7C6FF7");
          setIsCreating(false);
        },
      },
    );
  };

  const handleUpdate = (bucketId: string) => {
    if (!editName.trim()) return;
    updateMutation.mutate(
      { bucketId, patch: { name: editName.trim(), color: editColor || null } },
      { onSuccess: () => setEditingId(null) },
    );
  };

  const handleDelete = (bucketId: string) => {
    deleteMutation.mutate(bucketId, {
      onSuccess: () => setConfirmDeleteId(null),
    });
  };

  const startEdit = (bucket: { id: string; name: string; color: string | null }) => {
    setEditingId(bucket.id);
    setEditName(bucket.name);
    setEditColor(bucket.color ?? PRESET_COLORS[0] ?? "#7C6FF7");
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-border">
        <button
          onClick={() => setActiveTab("buckets")}
          className={`flex items-center gap-1.5 px-3 py-2 text-sm font-medium border-b-2 transition-colors ${
            activeTab === "buckets"
              ? "border-accent text-accent"
              : "border-transparent text-text-muted hover:text-text"
          }`}
        >
          <Tag size={14} />
          Buckets
          <span className="text-[10px] bg-surface-2 px-1.5 py-0.5 rounded-full">
            {bucketList.length}
          </span>
        </button>
        <button
          onClick={() => setActiveTab("rules")}
          className={`flex items-center gap-1.5 px-3 py-2 text-sm font-medium border-b-2 transition-colors ${
            activeTab === "rules"
              ? "border-accent text-accent"
              : "border-transparent text-text-muted hover:text-text"
          }`}
        >
          <Zap size={14} />
          Rules
        </button>
      </div>

      {activeTab === "rules" && <BucketMappingRules />}

      {activeTab === "buckets" && (
      <>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Tag size={18} className="text-accent" />
          <h2 className="text-base font-semibold text-text">Manage Buckets</h2>
          <span className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded-full">
            {bucketList.length}/{MAX_BUCKETS}
          </span>
        </div>
        {!isCreating && !atLimit && (
          <button
            onClick={() => setIsCreating(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
          >
            <Plus size={14} />
            Create bucket
          </button>
        )}
      </div>

      {/* Create inline */}
      {isCreating && (
        <div className="flex flex-wrap items-center gap-3 p-3 rounded-lg border border-border bg-surface">
          <div className="flex flex-wrap gap-1.5">
            {PRESET_COLORS.map((c) => (
              <button
                key={c}
                onClick={() => setNewColor(c)}
                className={`w-5 h-5 rounded-full border-2 transition-colors ${
                  newColor === c ? "border-text" : "border-transparent"
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreate();
              if (e.key === "Escape") setIsCreating(false);
            }}
            placeholder="Bucket name..."
            className="flex-1 bg-transparent text-sm text-text placeholder:text-text-muted outline-none"
            autoFocus
          />
          <button
            onClick={handleCreate}
            disabled={!newName.trim() || createMutation.isPending}
            className="p-1.5 rounded-md text-success hover:bg-success/10 transition-colors disabled:opacity-40"
          >
            {createMutation.isPending ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Check size={14} />
            )}
          </button>
          <button
            onClick={() => setIsCreating(false)}
            className="p-1.5 rounded-md text-text-muted hover:text-text transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {atLimit && !isCreating && (
        <p className="text-xs text-warning">
          You have reached the maximum of {MAX_BUCKETS} buckets.
        </p>
      )}

      {/* Bucket list */}
      {bucketList.length === 0 ? (
        <div className="text-center py-12">
          <Tag size={32} className="mx-auto mb-3 text-text-muted opacity-40" />
          <h3 className="text-sm font-medium text-text mb-1">No buckets yet</h3>
          <p className="text-xs text-text-muted max-w-xs mx-auto">
            Create buckets to organize your work across workspaces.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-surface overflow-hidden">
          {bucketList.map((bucket) => {
            const isEditing = editingId === bucket.id;
            const isConfirming = confirmDeleteId === bucket.id;

            return (
              <div
                key={bucket.id}
                className="flex items-center gap-3 px-3 py-2.5 border-b border-border last:border-b-0 hover:bg-surface-2 transition-colors"
              >
                <GripVertical
                  size={14}
                  className="text-text-muted flex-shrink-0 cursor-grab"
                />

                {isEditing ? (
                  <>
                    <div className="flex gap-1.5">
                      {PRESET_COLORS.map((c) => (
                        <button
                          key={c}
                          onClick={() => setEditColor(c)}
                          className={`w-4 h-4 rounded-full border-2 transition-colors ${
                            editColor === c
                              ? "border-text"
                              : "border-transparent"
                          }`}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </div>
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleUpdate(bucket.id);
                        if (e.key === "Escape") setEditingId(null);
                      }}
                      className="flex-1 bg-transparent text-sm text-text outline-none"
                      autoFocus
                    />
                    <button
                      onClick={() => handleUpdate(bucket.id)}
                      disabled={
                        !editName.trim() || updateMutation.isPending
                      }
                      className="p-1 rounded-md text-success hover:bg-success/10 transition-colors disabled:opacity-40"
                    >
                      <Check size={14} />
                    </button>
                    <button
                      onClick={() => setEditingId(null)}
                      className="p-1 rounded-md text-text-muted hover:text-text transition-colors"
                    >
                      <X size={14} />
                    </button>
                  </>
                ) : (
                  <>
                    <div
                      className="w-3 h-3 rounded-full flex-shrink-0"
                      style={{
                        backgroundColor:
                          bucket.color ?? "var(--color-text-muted)",
                      }}
                    />
                    <button
                      onClick={() => startEdit(bucket)}
                      className="flex-1 text-left text-sm text-text hover:text-accent transition-colors truncate"
                    >
                      {bucket.name}
                    </button>
                    <span className="text-xs text-text-muted flex-shrink-0">
                      {bucket.assignmentCount}
                    </span>

                    {isConfirming ? (
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button
                          onClick={() => handleDelete(bucket.id)}
                          disabled={deleteMutation.isPending}
                          className="px-2 py-1 text-[10px] font-medium text-white bg-danger rounded hover:bg-danger/80 transition-colors disabled:opacity-50"
                        >
                          {deleteMutation.isPending ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : (
                            "Delete"
                          )}
                        </button>
                        <button
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1 text-[10px] text-text-muted hover:text-text transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setConfirmDeleteId(bucket.id)}
                        className="p-1 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors flex-shrink-0"
                        title="Delete bucket"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {deleteMutation.isError && (
        <p className="text-xs text-danger">
          Failed to delete bucket. Please try again.
        </p>
      )}
      </>
      )}
    </div>
  );
}
