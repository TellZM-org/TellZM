"use client";

import Link from "next/link";
import { CheckSquare, Folder, RefreshCw, Calendar, AlertCircle, Inbox, ListChecks, Workflow } from "lucide-react";
import type {
  MyWorkItem,
  MyWorkTaskItem,
  MyWorkProjectItem,
  MyWorkRoutineItem,
  MyWorkGtdItem,
  MyWorkFormProcessInstanceItem,
} from "@axon/shared-types";
import { taskPath } from "@axon/shared-types";

type Props = {
  items: MyWorkItem[];
  isLoading: boolean;
  total: number;
};

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "bg-priority-urgent",
  HIGH: "bg-priority-high",
  MEDIUM: "bg-priority-medium",
  LOW: "bg-priority-low",
  NONE: "bg-priority-none",
};

function typeIcon(type: MyWorkItem["type"]) {
  switch (type) {
    case "task":
      return <CheckSquare size={16} className="text-accent flex-shrink-0" />;
    case "project":
      return <Folder size={16} className="text-success flex-shrink-0" />;
    case "routine":
      return <RefreshCw size={16} className="text-warning flex-shrink-0" />;
    case "gtd":
      return <ListChecks size={16} className="text-info flex-shrink-0" />;
    case "form-process-instance":
      return <Workflow size={16} className="text-accent flex-shrink-0" />;
  }
}

function itemHref(item: MyWorkItem): string {
  switch (item.type) {
    case "task":
      return taskPath(item.workspaceSlug, item.id);
    case "project":
      return `/${item.workspaceSlug}/projects/${item.slug}`;
    case "routine":
      return `/${item.workspaceSlug}/routines`;
    case "gtd":
      return `/${item.workspaceSlug}/data/gtd`;
    case "form-process-instance":
      return `/${item.workspaceSlug}/processes/instances/${item.id}`;
  }
}

function formatDate(dateStr: string | null): string | null {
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

function TaskRow({ item }: { item: MyWorkTaskItem }) {
  const dueDateStr = formatDate(item.dueDate);
  const isOverdue = item.dueDate && new Date(item.dueDate) < new Date();

  return (
    <>
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {typeIcon(item.type)}
        <span className="truncate text-sm text-text">{item.title}</span>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-xs px-2 py-0.5 rounded bg-surface-2 text-text-muted">
          {item.workspaceName}
        </span>
        <span className="text-xs px-2 py-0.5 rounded border border-border text-text-muted">
          {item.status}
        </span>
        {item.priority && item.priority !== "NONE" && (
          <span
            className={`w-2 h-2 rounded-full ${PRIORITY_COLORS[item.priority] ?? "bg-priority-none"}`}
            title={item.priority}
          />
        )}
        {dueDateStr && (
          <span
            className={`flex items-center gap-1 text-xs ${
              isOverdue ? "text-danger" : "text-text-muted"
            }`}
          >
            <Calendar size={12} />
            {dueDateStr}
          </span>
        )}
      </div>
    </>
  );
}

function ProjectRow({ item }: { item: MyWorkProjectItem }) {
  const pct = item.taskCount > 0 ? Math.round((item.completedCount / item.taskCount) * 100) : 0;

  return (
    <>
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {typeIcon(item.type)}
        <span className="truncate text-sm text-text">{item.name}</span>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-xs px-2 py-0.5 rounded bg-surface-2 text-text-muted">
          {item.workspaceName}
        </span>
        <span className="text-xs px-2 py-0.5 rounded border border-border text-text-muted">
          {item.status}
        </span>
        <span className="text-xs text-text-muted">
          {item.completedCount}/{item.taskCount} ({pct}%)
        </span>
      </div>
    </>
  );
}

function RoutineRow({ item }: { item: MyWorkRoutineItem }) {
  return (
    <>
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {typeIcon(item.type)}
        <span className="truncate text-sm text-text">{item.name}</span>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-xs px-2 py-0.5 rounded bg-surface-2 text-text-muted">
          {item.workspaceName}
        </span>
        <span className="text-xs px-2 py-0.5 rounded border border-border text-text-muted capitalize">
          {item.frequency.toLowerCase()}
        </span>
        {item.nextRunDate && (
          <span className="flex items-center gap-1 text-xs text-text-muted">
            <Calendar size={12} />
            Next: {new Date(item.nextRunDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
          </span>
        )}
      </div>
    </>
  );
}

function GtdRow({ item }: { item: MyWorkGtdItem }) {
  const dueDateStr = formatDate(item.dueDate);
  const isOverdue = item.dueDate && new Date(item.dueDate) < new Date();

  return (
    <>
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {typeIcon(item.type)}
        <span className="truncate text-sm text-text">{item.title}</span>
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
        {item.priority && item.priority !== "none" && (
          <span
            className={`w-2 h-2 rounded-full ${PRIORITY_COLORS[item.priority.toUpperCase()] ?? "bg-priority-none"}`}
            title={item.priority}
          />
        )}
        {dueDateStr && (
          <span
            className={`flex items-center gap-1 text-xs ${
              isOverdue ? "text-danger" : "text-text-muted"
            }`}
          >
            <Calendar size={12} />
            {dueDateStr}
          </span>
        )}
      </div>
    </>
  );
}

const STATUS_CHIP: Record<string, string> = {
  ACTIVE: "bg-surface-2 text-text-muted border-border",
  BLOCKED_NO_TRANSITION: "bg-warning/10 text-warning border-warning/30",
  BLOCKED_UNRESOLVED_OWNER: "bg-warning/10 text-warning border-warning/30",
  SLA_BREACHED: "bg-danger/10 text-danger border-danger/30",
};

function InstanceRow({ item }: { item: MyWorkFormProcessInstanceItem }) {
  const slaStr = formatDate(item.slaDeadline);
  const slaPast = item.slaDeadline ? new Date(item.slaDeadline) < new Date() : false;
  const stagePill = item.activeNodeLabels[0] ?? null;
  const extraStages = item.activeNodeLabels.length > 1 ? ` +${item.activeNodeLabels.length - 1}` : "";

  return (
    <>
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {typeIcon(item.type)}
        <span className="truncate text-sm text-text">{item.masterName}</span>
        <span className="truncate text-xs text-text-muted">· {item.templateName}</span>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-xs px-2 py-0.5 rounded bg-surface-2 text-text-muted">
          {item.workspaceName}
        </span>
        {stagePill && (
          <span className="text-xs px-2 py-0.5 rounded border border-border text-text-muted truncate max-w-[160px]">
            {stagePill}{extraStages}
          </span>
        )}
        <span className={`text-[10px] px-1.5 py-0.5 rounded border ${STATUS_CHIP[item.status] ?? STATUS_CHIP.ACTIVE}`}>
          {item.status.replace(/_/g, " ")}
        </span>
        {slaStr && (
          <span className={`flex items-center gap-1 text-xs ${slaPast ? "text-danger" : "text-text-muted"}`}>
            <Calendar size={12} />
            {slaStr}
          </span>
        )}
      </div>
    </>
  );
}

function ItemRow({ item }: { item: MyWorkItem }) {
  return (
    <Link
      href={itemHref(item)}
      className="flex items-center justify-between gap-4 px-4 py-2.5 border-b border-border hover:bg-surface-2 transition-colors no-underline"
    >
      {item.type === "task" && <TaskRow item={item} />}
      {item.type === "project" && <ProjectRow item={item} />}
      {item.type === "routine" && <RoutineRow item={item} />}
      {item.type === "gtd" && <GtdRow item={item} />}
      {item.type === "form-process-instance" && <InstanceRow item={item} />}
    </Link>
  );
}

export function MyWorkList({ items, isLoading, total }: Props) {
  if (isLoading) {
    return (
      <div className="space-y-0">
        {Array.from({ length: 8 }).map((_, i) => (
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
    );
  }

  if (items.length === 0) {
    return (
      <div className="text-center py-16">
        <Inbox size={32} className="mx-auto mb-3 text-text-muted opacity-40" />
        <h2 className="text-sm font-medium text-text mb-1">No items match your filters</h2>
        <p className="text-xs text-text-muted max-w-sm mx-auto">
          Try adjusting your filters or check back later for new work items.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="px-4 py-2 text-xs text-text-muted border-b border-border">
        {total} item{total !== 1 ? "s" : ""}
      </div>
      {items.map((item) => (
        <ItemRow key={`${item.type}-${item.id}`} item={item} />
      ))}
    </div>
  );
}
