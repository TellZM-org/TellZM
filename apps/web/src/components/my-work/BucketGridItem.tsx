"use client";

import Link from "next/link";
import { useDraggable } from "@dnd-kit/core";
import {
  CheckSquare,
  Folder,
  RefreshCw,
  Database,
  Calendar,
  ListChecks,
  Layers,
} from "lucide-react";
import type { BucketGroupItem, BucketEntityType } from "@axon/shared-types";
import { taskPath } from "@axon/shared-types";

type Props = {
  item: BucketGroupItem;
  bucketId: string | null;
};

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "bg-priority-urgent",
  HIGH: "bg-priority-high",
  MEDIUM: "bg-priority-medium",
  LOW: "bg-priority-low",
  NONE: "bg-priority-none",
};

function typeIcon(type: BucketEntityType) {
  switch (type) {
    case "TASK":
      return <CheckSquare size={14} className="text-accent flex-shrink-0" />;
    case "PROJECT":
      return <Folder size={14} className="text-success flex-shrink-0" />;
    case "ROUTINE":
      return <RefreshCw size={14} className="text-warning flex-shrink-0" />;
    case "DATA_TABLE":
      return <Database size={14} className="text-info flex-shrink-0" />;
    case "GTD_RECORD":
      return <ListChecks size={14} className="text-info flex-shrink-0" />;
    case "SECTION":
      return <Layers size={14} className="text-info flex-shrink-0" />;
  }
}

function itemHref(item: BucketGroupItem): string {
  switch (item.entityType) {
    case "TASK":
      return taskPath(item.workspaceSlug, item.entityId);
    case "PROJECT":
      return `/${item.workspaceSlug}/projects/${item.slug ?? item.entityId}`;
    case "ROUTINE":
      return `/${item.workspaceSlug}/routines`;
    case "DATA_TABLE":
      return `/${item.workspaceSlug}/data`;
    case "GTD_RECORD":
      return `/${item.workspaceSlug}/data/gtd`;
    case "SECTION":
      return `/${item.workspaceSlug}/projects/${item.slug ?? item.entityId}`;
  }
}

function formatRelativeDate(dateStr: string | null | undefined): string | null {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = d.getTime() - now.getTime();
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return `${Math.abs(diffDays)}d overdue`;
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  if (diffDays <= 7) return `${diffDays}d`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function BucketGridItem({ item, bucketId }: Props) {
  const dragId = `${item.entityType}-${item.entityId}`;

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: dragId,
    data: {
      type: "BUCKET_ITEM",
      item,
      sourceBucketId: bucketId,
    },
  });

  const dueDateStr = formatRelativeDate(item.dueDate);
  const isOverdue = !!item.dueDate && new Date(item.dueDate) < new Date();

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      className={`group bg-surface-2 rounded border border-border p-2 transition-all cursor-grab active:cursor-grabbing ${
        isDragging ? "opacity-40 scale-95" : "hover:border-accent/40"
      }`}
      tabIndex={0}
      role="listitem"
    >
      <div className="flex items-center gap-2 min-w-0">
        {typeIcon(item.entityType)}
        <Link
          href={itemHref(item)}
          className="truncate text-sm text-text hover:text-accent transition-colors no-underline flex-1 min-w-0"
          onClick={(e) => e.stopPropagation()}
          draggable={false}
        >
          {item.title}
        </Link>
      </div>

      <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface text-text-muted">
          {item.workspaceName}
        </span>

        {item.status && (
          <span className="text-[10px] px-1.5 py-0.5 rounded border border-border text-text-muted">
            {item.status}
          </span>
        )}

        {item.priority && item.priority !== "NONE" && (
          <span
            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${PRIORITY_COLORS[item.priority] ?? "bg-priority-none"}`}
            title={item.priority}
          />
        )}

        {dueDateStr && (
          <span
            className={`flex items-center gap-0.5 text-[10px] ${
              isOverdue ? "text-danger" : "text-text-muted"
            }`}
          >
            <Calendar size={10} />
            {dueDateStr}
          </span>
        )}
      </div>
    </div>
  );
}

/** Ghost overlay shown while dragging */
export function BucketGridItemGhost({ item }: { item: BucketGroupItem }) {
  return (
    <div className="bg-surface-2 rounded border border-accent p-2 shadow-lg opacity-90 w-64 pointer-events-none">
      <div className="flex items-center gap-2 min-w-0">
        {typeIcon(item.entityType)}
        <span className="truncate text-sm text-text">{item.title}</span>
      </div>
    </div>
  );
}
