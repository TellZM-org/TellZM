"use client";

import { useState, useCallback, useMemo } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  TouchSensor,
  useSensors,
  useSensor,
  closestCorners,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { BucketGridPanel } from "./BucketGridPanel";
import { BucketGridItemGhost } from "./BucketGridItem";
import { useBucketGrid } from "../../hooks/useBucketGrid";
import { useAssignBucket, useRemoveAssignment } from "../../hooks/useBuckets";
import type { BucketGroupItem } from "@axon/shared-types";

export type BucketGridFiltersState = {
  workspaceId?: string;
  entityType?: string;
  status?: string;
  priority?: string;
  search?: string;
};

type Props = {
  filters: BucketGridFiltersState;
  columns: 1 | 2;
};

export function BucketGridView({ filters, columns }: Props) {
  const { panels, isLoading } = useBucketGrid({
    workspaceId: filters.workspaceId,
    entityType: filters.entityType,
  });

  const assignBucket = useAssignBucket();
  const removeAssignment = useRemoveAssignment();

  const [activeItem, setActiveItem] = useState<BucketGroupItem | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
    useSensor(TouchSensor, { activationConstraint: { distance: 10 } }),
  );

  // Client-side filtering for status, priority, and search
  const filteredPanels = useMemo(() => {
    return panels.map((panel) => {
      let items = panel.items;

      if (filters.status) {
        items = items.filter((i) => i.status === filters.status);
      }
      if (filters.priority) {
        items = items.filter((i) => i.priority === filters.priority);
      }
      if (filters.search) {
        const q = filters.search.toLowerCase();
        items = items.filter(
          (i) =>
            i.title.toLowerCase().includes(q) ||
            i.workspaceName.toLowerCase().includes(q),
        );
      }

      return { ...panel, items };
    });
  }, [panels, filters.status, filters.priority, filters.search]);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as
      | { type?: string; item?: BucketGroupItem }
      | undefined;
    if (data?.type === "BUCKET_ITEM" && data.item) {
      setActiveItem(data.item);
    }
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveItem(null);

      const { active, over } = event;
      if (!over) return;

      const activeData = active.data.current as
        | { type?: string; item?: BucketGroupItem; sourceBucketId?: string | null }
        | undefined;
      const overData = over.data.current as
        | { type?: string; bucketId?: string | null }
        | undefined;

      if (!activeData?.item || overData?.type !== "BUCKET_PANEL") return;

      const item = activeData.item;
      const sourceBucketId = activeData.sourceBucketId ?? null;
      const targetBucketId = overData.bucketId ?? null;

      // No-op if same bucket
      if (sourceBucketId === targetBucketId) return;

      if (targetBucketId === null) {
        // Moving to "Unassigned" — remove current assignment
        removeAssignment.mutate({
          items: [{ entityType: item.entityType, entityId: item.entityId }],
        });
      } else {
        // Assign to target bucket
        assignBucket.mutate({
          bucketId: targetBucketId,
          items: [{ entityType: item.entityType, entityId: item.entityId }],
        });
      }
    },
    [assignBucket, removeAssignment],
  );

  const handleCollapsedChange = useCallback(
    (bucketId: string | null, collapsed: boolean) => {
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        const key = bucketId ?? "__unassigned__";
        if (collapsed) next.add(key);
        else next.delete(key);
        return next;
      });
    },
    [],
  );

  if (isLoading) {
    return <BucketGridSkeleton columns={columns} />;
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <div
        className={`grid gap-4 p-4 ${
          columns === 2
            ? "grid-cols-1 lg:grid-cols-2"
            : "grid-cols-1"
        }`}
      >
        {filteredPanels.map((panel) => {
          const key = panel.bucket?.id ?? "unassigned";
          const collapseKey = panel.bucket?.id ?? "__unassigned__";

          return (
            <BucketGridPanel
              key={key}
              bucketId={panel.bucket?.id ?? null}
              bucketName={panel.bucket?.name ?? "Unassigned"}
              bucketColor={panel.bucket?.color ?? null}
              items={panel.items}
              defaultCollapsed={collapsedIds.has(collapseKey)}
              onCollapsedChange={handleCollapsedChange}
            />
          );
        })}
      </div>

      <DragOverlay>
        {activeItem ? <BucketGridItemGhost item={activeItem} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function BucketGridSkeleton({ columns }: { columns: 1 | 2 }) {
  return (
    <div
      className={`grid gap-4 p-4 ${
        columns === 2
          ? "grid-cols-1 lg:grid-cols-2"
          : "grid-cols-1"
      }`}
    >
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="rounded-lg border border-border bg-surface overflow-hidden">
          <div className="px-3 py-2.5 bg-surface-2/50 border-b border-border">
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 bg-surface-2 rounded-full animate-pulse" />
              <div className="h-4 w-24 bg-surface-2 rounded animate-pulse" />
              <div className="h-4 w-6 bg-surface-2 rounded-full animate-pulse ml-auto" />
            </div>
          </div>
          <div className="p-2 space-y-1.5">
            {Array.from({ length: 3 }).map((_, j) => (
              <div key={j} className="bg-surface-2 rounded border border-border p-2">
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 bg-surface rounded animate-pulse" />
                  <div className="h-3.5 bg-surface rounded animate-pulse flex-1 max-w-[180px]" />
                </div>
                <div className="flex gap-1.5 mt-1.5">
                  <div className="h-3 w-14 bg-surface rounded animate-pulse" />
                  <div className="h-3 w-10 bg-surface rounded animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
