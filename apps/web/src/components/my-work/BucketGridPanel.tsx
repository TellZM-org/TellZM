"use client";

import { useState, useCallback } from "react";
import { useDroppable } from "@dnd-kit/core";
import { ChevronDown, ChevronRight, Inbox } from "lucide-react";
import { BucketGridItem } from "./BucketGridItem";
import type { BucketGroupItem } from "@axon/shared-types";

type Props = {
  bucketId: string | null;
  bucketName: string;
  bucketColor: string | null;
  items: BucketGroupItem[];
  defaultCollapsed?: boolean;
  onCollapsedChange?: (bucketId: string | null, collapsed: boolean) => void;
};

export function BucketGridPanel({
  bucketId,
  bucketName,
  bucketColor,
  items,
  defaultCollapsed = false,
  onCollapsedChange,
}: Props) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const isUnassigned = bucketId === null;

  const { setNodeRef, isOver } = useDroppable({
    id: `bucket-panel-${bucketId ?? "unassigned"}`,
    data: { type: "BUCKET_PANEL", bucketId },
  });

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      onCollapsedChange?.(bucketId, next);
      return next;
    });
  }, [bucketId, onCollapsedChange]);

  return (
    <div
      ref={setNodeRef}
      className={`rounded-lg border bg-surface overflow-hidden transition-colors ${
        isOver ? "border-accent ring-1 ring-accent/30" : "border-border"
      }`}
    >
      {/* Header */}
      <button
        type="button"
        onClick={toggleCollapsed}
        className="flex items-center gap-2 w-full px-3 py-2.5 bg-surface-2/50 border-b border-border hover:bg-surface-2 transition-colors text-left"
        aria-expanded={!collapsed}
      >
        {collapsed ? (
          <ChevronRight size={14} className="text-text-muted flex-shrink-0" />
        ) : (
          <ChevronDown size={14} className="text-text-muted flex-shrink-0" />
        )}
        <div
          className="w-3 h-3 rounded-full flex-shrink-0"
          style={{
            backgroundColor: isUnassigned
              ? "var(--color-text-muted)"
              : bucketColor ?? "var(--color-accent)",
            opacity: isUnassigned ? 0.4 : 1,
          }}
        />
        <span
          className={`text-sm font-medium ${
            isUnassigned ? "text-text-muted" : "text-text"
          }`}
        >
          {bucketName}
        </span>
        <span className="text-xs text-text-muted bg-surface-2 px-1.5 py-0.5 rounded-full ml-auto">
          {items.length}
        </span>
      </button>

      {/* Items */}
      {!collapsed && (
        <div className="p-2 space-y-1.5 min-h-[48px]" role="list">
          {items.length === 0 ? (
            <div className="flex items-center justify-center py-6 text-text-muted">
              <Inbox size={16} className="mr-1.5 opacity-40" />
              <span className="text-xs">No items</span>
            </div>
          ) : (
            items.map((item) => (
              <BucketGridItem
                key={`${item.entityType}-${item.entityId}`}
                item={item}
                bucketId={bucketId}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}
