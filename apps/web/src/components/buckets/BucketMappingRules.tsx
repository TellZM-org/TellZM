"use client";

import { useState } from "react";
import {
  Zap,
  Plus,
  Trash2,
  Loader2,
  X,
  Check,
  ChevronDown,
} from "lucide-react";
import {
  useBuckets,
  useBucketRules,
  useCreateBucketRule,
  useDeleteBucketRule,
} from "../../hooks/useBuckets";

export function BucketMappingRules() {
  const { data: buckets } = useBuckets();
  const { data: rules, isLoading } = useBucketRules();
  const createMutation = useCreateBucketRule();
  const deleteMutation = useDeleteBucketRule();

  const [isCreating, setIsCreating] = useState(false);
  const [newTagValue, setNewTagValue] = useState("");
  const [newBucketId, setNewBucketId] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const bucketList = buckets ?? [];
  const ruleList = rules ?? [];

  const handleCreate = () => {
    if (!newTagValue.trim() || !newBucketId) return;
    createMutation.mutate(
      {
        bucketId: newBucketId,
        conditionType: "TAG" as const,
        conditionValue: newTagValue.trim(),
      },
      {
        onSuccess: () => {
          setNewTagValue("");
          setNewBucketId("");
          setIsCreating(false);
        },
      },
    );
  };

  const handleDelete = (ruleId: string) => {
    deleteMutation.mutate(ruleId, {
      onSuccess: () => setConfirmDeleteId(null),
    });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Zap size={18} className="text-warning" />
          <h2 className="text-base font-semibold text-text">Mapping Rules</h2>
          <span className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded-full">
            {ruleList.length}
          </span>
        </div>
        {!isCreating && (
          <button
            onClick={() => setIsCreating(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
          >
            <Plus size={14} />
            Add rule
          </button>
        )}
      </div>

      <p className="text-xs text-text-muted -mt-2">
        Automatically assign items to buckets based on their tags. Rules are
        evaluated in order; the first match wins.
      </p>

      {/* Create inline */}
      {isCreating && (
        <div className="flex items-center gap-3 p-3 rounded-lg border border-border bg-surface">
          <span className="text-xs text-text-muted flex-shrink-0">
            If tag =
          </span>
          <input
            type="text"
            value={newTagValue}
            onChange={(e) => setNewTagValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreate();
              if (e.key === "Escape") setIsCreating(false);
            }}
            placeholder="Tag name..."
            className="flex-1 min-w-0 bg-transparent text-sm text-text placeholder:text-text-muted outline-none border-b border-border pb-0.5"
            autoFocus
          />
          <span className="text-xs text-text-muted flex-shrink-0">then</span>
          <div className="relative flex-shrink-0">
            <select
              value={newBucketId}
              onChange={(e) => setNewBucketId(e.target.value)}
              className="appearance-none bg-surface-2 text-sm text-text border border-border rounded-md px-2.5 py-1 pr-7 outline-none cursor-pointer"
            >
              <option value="">Select bucket...</option>
              {bucketList.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <ChevronDown
              size={12}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
            />
          </div>
          <button
            onClick={handleCreate}
            disabled={
              !newTagValue.trim() ||
              !newBucketId ||
              createMutation.isPending
            }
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

      {/* Rule list */}
      {ruleList.length === 0 ? (
        <div className="text-center py-8">
          <Zap
            size={28}
            className="mx-auto mb-2 text-text-muted opacity-40"
          />
          <h3 className="text-sm font-medium text-text mb-1">
            No mapping rules
          </h3>
          <p className="text-xs text-text-muted max-w-xs mx-auto">
            Create rules to automatically place items into buckets based on
            their tags.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-surface overflow-hidden">
          {ruleList.map((rule, index) => {
            const bucket = bucketList.find((b) => b.id === rule.bucketId);
            const isConfirming = confirmDeleteId === rule.id;

            return (
              <div
                key={rule.id}
                className="flex items-center gap-3 px-3 py-2.5 border-b border-border last:border-b-0 hover:bg-surface-2 transition-colors"
              >
                <span className="text-[10px] text-text-muted w-5 text-center flex-shrink-0">
                  {index + 1}
                </span>

                <span className="text-xs text-text-muted flex-shrink-0">
                  Tag:
                </span>
                <span className="text-sm text-text font-medium px-2 py-0.5 rounded bg-surface-2">
                  {rule.conditionValue}
                </span>

                <span className="text-xs text-text-muted mx-1 flex-shrink-0">
                  &rarr;
                </span>

                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <div
                    className="w-2.5 h-2.5 rounded-full"
                    style={{
                      backgroundColor:
                        bucket?.color ?? "var(--color-text-muted)",
                    }}
                  />
                  <span className="text-sm text-text">
                    {rule.bucketName}
                  </span>
                </div>

                <div className="flex-1" />

                {isConfirming ? (
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      onClick={() => handleDelete(rule.id)}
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
                    onClick={() => setConfirmDeleteId(rule.id)}
                    className="p-1 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors flex-shrink-0"
                    title="Delete rule"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
