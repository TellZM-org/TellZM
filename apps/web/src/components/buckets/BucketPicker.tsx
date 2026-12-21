"use client";

import { useState, useRef, useEffect } from "react";
import { ChevronDown, X, Loader2 } from "lucide-react";
import {
  useBuckets,
  useEffectiveBucket,
  useAssignBucket,
  useRemoveAssignment,
} from "../../hooks/useBuckets";
import type { BucketEntityType } from "@axon/shared-types";

type BucketPickerProps = {
  entityType: string;
  entityId: string;
  compact?: boolean;
};

export function BucketPicker({
  entityType,
  entityId,
  compact = false,
}: BucketPickerProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const { data: buckets } = useBuckets();
  const { data: effective, isLoading: effectiveLoading } = useEffectiveBucket(
    entityType,
    entityId,
  );
  const assignMutation = useAssignBucket();
  const removeMutation = useRemoveAssignment();

  const bucketList = buckets ?? [];

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open]);

  const handleSelect = (bucketId: string) => {
    assignMutation.mutate(
      {
        bucketId,
        items: [
          { entityType: entityType as BucketEntityType, entityId },
        ],
      },
      { onSuccess: () => setOpen(false) },
    );
  };

  const handleRemove = () => {
    removeMutation.mutate(
      {
        items: [
          { entityType: entityType as BucketEntityType, entityId },
        ],
      },
      { onSuccess: () => setOpen(false) },
    );
  };

  const isInherited = effective?.source === "inherited";
  const isRule = effective?.source === "rule";
  const hasBucket = effective?.bucketId != null;
  const isPending = assignMutation.isPending || removeMutation.isPending;

  if (compact) {
    return (
      <div className="relative inline-block" ref={ref}>
        <button
          onClick={() => setOpen(!open)}
          className="flex items-center"
          title={
            hasBucket
              ? `${effective?.bucketName}${isInherited ? " (inherited)" : ""}${isRule ? " (rule)" : ""}`
              : "No bucket"
          }
        >
          <div
            className="w-3 h-3 rounded-full border border-border"
            style={{
              backgroundColor: hasBucket
                ? effective?.bucketColor ?? "var(--color-text-muted)"
                : "transparent",
            }}
          />
        </button>

        {open && (
          <PickerDropdown
            bucketList={bucketList}
            activeBucketId={effective?.bucketId ?? null}
            isInherited={isInherited}
            isRule={isRule}
            isPending={isPending}
            onSelect={handleSelect}
            onRemove={handleRemove}
          />
        )}
      </div>
    );
  }

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-border bg-surface hover:bg-surface-2 transition-colors text-sm"
      >
        {effectiveLoading ? (
          <Loader2 size={12} className="animate-spin text-text-muted" />
        ) : (
          <>
            <div
              className="w-2.5 h-2.5 rounded-full flex-shrink-0"
              style={{
                backgroundColor: hasBucket
                  ? effective?.bucketColor ?? "var(--color-text-muted)"
                  : "transparent",
                border: hasBucket ? "none" : "1px dashed var(--color-border)",
              }}
            />
            <span className="text-text truncate max-w-[120px]">
              {hasBucket ? effective?.bucketName : "No bucket"}
            </span>
            {(isInherited || isRule) && (
              <span className="text-[10px] text-text-muted">
                ({isInherited ? "inherited" : "rule"})
              </span>
            )}
          </>
        )}
        <ChevronDown size={12} className="text-text-muted flex-shrink-0" />
      </button>

      {open && (
        <PickerDropdown
          bucketList={bucketList}
          activeBucketId={effective?.bucketId ?? null}
          isInherited={isInherited}
          isRule={isRule}
          isPending={isPending}
          onSelect={handleSelect}
          onRemove={handleRemove}
        />
      )}
    </div>
  );
}

type PickerDropdownProps = {
  bucketList: { id: string; name: string; color: string | null }[];
  activeBucketId: string | null;
  isInherited: boolean;
  isRule: boolean;
  isPending: boolean;
  onSelect: (bucketId: string) => void;
  onRemove: () => void;
};

function PickerDropdown({
  bucketList,
  activeBucketId,
  isInherited,
  isRule,
  isPending,
  onSelect,
  onRemove,
}: PickerDropdownProps) {
  return (
    <div className="absolute z-50 mt-1 left-0 min-w-[180px] rounded-lg border border-border bg-surface shadow-lg overflow-hidden">
      {isPending && (
        <div className="flex items-center justify-center py-2">
          <Loader2 size={14} className="animate-spin text-text-muted" />
        </div>
      )}
      {!isPending && (
        <>
          {bucketList.map((bucket) => (
            <button
              key={bucket.id}
              onClick={() => onSelect(bucket.id)}
              className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-colors ${
                bucket.id === activeBucketId
                  ? "bg-accent/10 text-accent"
                  : "text-text hover:bg-surface-2"
              }`}
            >
              <div
                className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                style={{
                  backgroundColor:
                    bucket.color ?? "var(--color-text-muted)",
                }}
              />
              <span className="truncate">{bucket.name}</span>
            </button>
          ))}
          {activeBucketId && !isInherited && !isRule && (
            <button
              onClick={onRemove}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-danger hover:bg-danger/10 border-t border-border transition-colors"
            >
              <X size={14} />
              <span>Remove</span>
            </button>
          )}
          {bucketList.length === 0 && (
            <div className="px-3 py-4 text-xs text-text-muted text-center">
              No buckets yet. Create one in My Buckets.
            </div>
          )}
        </>
      )}
    </div>
  );
}
