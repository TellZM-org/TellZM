"use client";

import Link from "next/link";
import {
  CheckSquare,
  Folder,
  RefreshCw,
  Database,
  Calendar,
  Inbox,
  Layers,
} from "lucide-react";
import { useBucketGrouped } from "../../hooks/useBuckets";
import type { BucketGroupItem, BucketEntityType } from "@axon/shared-types";
import { taskPath } from "@axon/shared-types";

type BucketGroupedViewProps = {
  workspaceId?: string;
  entityType?: string;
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
      return <CheckSquare size={16} className="text-accent flex-shrink-0" />;
    case "PROJECT":
      return <Folder size={16} className="text-success flex-shrink-0" />;
    case "ROUTINE":
      return <RefreshCw size={16} className="text-warning flex-shrink-0" />;
    case "DATA_TABLE":
      return <Database size={16} className="text-info flex-shrink-0" />;
    case "GTD_RECORD":
      return <CheckSquare size={16} className="text-accent flex-shrink-0" />;
    case "SECTION":
      return <Layers size={16} className="text-info flex-shrink-0" />;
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

function ItemRow({ item }: { item: BucketGroupItem }) {
  const isInherited = item.source === "inherited";
  const isRule = item.source === "rule";

  return (
    <Link
      href={itemHref(item)}
      className="flex items-center justify-between gap-4 px-4 py-2.5 border-b border-border hover:bg-surface-2 transition-colors no-underline"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {typeIcon(item.entityType)}
        <span className="truncate text-sm text-text">{item.title}</span>
        {(isInherited || isRule) && (
          <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">
            {isInherited ? "inherited" : "rule"}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-xs px-2 py-0.5 rounded bg-surface-2 text-text-muted">
          {item.workspaceName}
        </span>
        {item.status && (
          <span className="text-xs px-2 py-0.5 rounded border border-border text-text-muted">
            {item.status}
          </span>
        )}
        {item.priority && item.priority !== "NONE" && (
          <span
            className={`w-2 h-2 rounded-full ${PRIORITY_COLORS[item.priority] ?? "bg-priority-none"}`}
            title={item.priority}
          />
        )}
        {item.dueDate && (
          <span className="flex items-center gap-1 text-xs text-text-muted">
            <Calendar size={12} />
            {new Date(item.dueDate).toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
            })}
          </span>
        )}
      </div>
    </Link>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-6">
      {Array.from({ length: 3 }).map((_, gi) => (
        <div key={gi}>
          <div className="h-8 bg-surface-2 rounded animate-pulse mb-2" />
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="flex items-center gap-3 px-4 py-2.5 border-b border-border"
            >
              <div className="w-4 h-4 bg-surface-2 rounded animate-pulse" />
              <div className="h-4 bg-surface-2 rounded animate-pulse flex-1 max-w-[280px]" />
              <div className="ml-auto flex gap-2">
                <div className="h-4 w-16 bg-surface-2 rounded animate-pulse" />
                <div className="h-4 w-12 bg-surface-2 rounded animate-pulse" />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function BucketGroupedView({
  workspaceId,
  entityType,
}: BucketGroupedViewProps) {
  const { data, isLoading } = useBucketGrouped({ workspaceId, entityType });

  if (isLoading) {
    return <LoadingSkeleton />;
  }

  const groups = data?.groups ?? [];

  if (groups.length === 0 || groups.every((g) => g.items.length === 0)) {
    return (
      <div className="text-center py-16">
        <Inbox size={32} className="mx-auto mb-3 text-text-muted opacity-40" />
        <h2 className="text-sm font-medium text-text mb-1">
          No items in your buckets
        </h2>
        <p className="text-xs text-text-muted max-w-sm mx-auto">
          Assign tasks, projects, or routines to your buckets and they will
          appear here grouped by bucket.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {groups.map((group) => {
        const isUnassigned = group.bucket === null;

        return (
          <div
            key={group.bucket?.id ?? "unassigned"}
            className="rounded-lg border border-border bg-surface overflow-hidden"
          >
            {/* Group header */}
            <div className="flex items-center gap-2 px-4 py-2.5 bg-surface-2/50 border-b border-border">
              <div
                className="w-3 h-3 rounded-full flex-shrink-0"
                style={{
                  backgroundColor: isUnassigned
                    ? "var(--color-text-muted)"
                    : group.bucket?.color ?? "var(--color-text-muted)",
                  opacity: isUnassigned ? 0.4 : 1,
                }}
              />
              <span
                className={`text-sm font-medium ${
                  isUnassigned ? "text-text-muted" : "text-text"
                }`}
              >
                {isUnassigned ? "Unassigned" : group.bucket?.name}
              </span>
              <span className="text-xs text-text-muted bg-surface-2 px-1.5 py-0.5 rounded-full">
                {group.items.length}
              </span>
            </div>

            {/* Items */}
            {group.items.map((item) => (
              <ItemRow
                key={`${item.entityType}-${item.entityId}`}
                item={item}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}
