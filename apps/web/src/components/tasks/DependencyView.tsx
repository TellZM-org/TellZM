"use client";

import { CheckCircle2, AlertCircle, Clock, Minus } from "lucide-react";

type LinkedTask = {
  id: string;
  title: string;
  status: string;
};

type DependencyLink = {
  id: string;
  linkType: string;
  source?: LinkedTask;
  target?: LinkedTask;
};

type DependencyViewProps = {
  links: DependencyLink[];
  direction: "outgoing" | "incoming";
};

const GROUP_CONFIG: Record<string, { label: string; order: number }> = {
  BLOCKS: { label: "Blocks", order: 0 },
  BLOCKED_BY: { label: "Blocked By", order: 1 },
  DEPENDS_ON: { label: "Depends On", order: 2 },
  RELATED: { label: "Related", order: 3 },
  DUPLICATES: { label: "Duplicates", order: 4 },
};

const STATUS_BADGE_COLORS: Record<string, string> = {
  todo: "bg-text-muted/20 text-text-muted",
  in_progress: "bg-warning/20 text-warning",
  in_review: "bg-info/20 text-info",
  done: "bg-success/20 text-success",
};

function isDone(status: string): boolean {
  return status === "done" || status === "completed";
}

type DependencyStatus = {
  label: string;
  icon: React.ReactNode;
  color: string;
};

function getDependencyStatus(linkType: string, linkedTaskStatus: string): DependencyStatus | null {
  if (linkType === "BLOCKS" || linkType === "BLOCKED_BY") {
    if (isDone(linkedTaskStatus)) {
      return {
        label: "Resolved",
        icon: <CheckCircle2 size={12} />,
        color: "text-success",
      };
    }
    return {
      label: "Blocking",
      icon: <AlertCircle size={12} />,
      color: "text-danger",
    };
  }

  if (linkType === "DEPENDS_ON") {
    if (isDone(linkedTaskStatus)) {
      return {
        label: "Ready",
        icon: <CheckCircle2 size={12} />,
        color: "text-success",
      };
    }
    return {
      label: "Waiting",
      icon: <Clock size={12} />,
      color: "text-warning",
    };
  }

  return null;
}

export function DependencyView({ links, direction }: DependencyViewProps) {
  if (links.length === 0) return null;

  // Group by linkType
  const grouped = new Map<string, Array<DependencyLink & { linkedTask: LinkedTask | undefined }>>();
  for (const link of links) {
    const linkedTask = direction === "outgoing" ? link.target : link.source;
    const type = link.linkType;
    const existing = grouped.get(type) ?? [];
    existing.push({ ...link, linkedTask });
    grouped.set(type, existing);
  }

  // Sort groups by configured order
  const sortedGroups = Array.from(grouped.entries()).sort(([a], [b]) => {
    const orderA = GROUP_CONFIG[a]?.order ?? 99;
    const orderB = GROUP_CONFIG[b]?.order ?? 99;
    return orderA - orderB;
  });

  // Compute summary counts
  let blockingCount = 0;
  let resolvedCount = 0;
  let waitingCount = 0;
  let readyCount = 0;

  for (const link of links) {
    const linkedTask = direction === "outgoing" ? link.target : link.source;
    if (!linkedTask) continue;
    const status = getDependencyStatus(link.linkType, linkedTask.status);
    if (!status) continue;
    if (status.label === "Blocking") blockingCount++;
    if (status.label === "Resolved") resolvedCount++;
    if (status.label === "Waiting") waitingCount++;
    if (status.label === "Ready") readyCount++;
  }

  const summaryParts: string[] = [];
  if (blockingCount > 0) summaryParts.push(`${blockingCount} blocking`);
  if (resolvedCount > 0) summaryParts.push(`${resolvedCount} resolved`);
  if (waitingCount > 0) summaryParts.push(`${waitingCount} waiting`);
  if (readyCount > 0) summaryParts.push(`${readyCount} ready`);

  return (
    <div className="space-y-2">
      {/* Summary */}
      {summaryParts.length > 0 && (
        <div className="text-xs text-text-muted">
          {summaryParts.join(", ")}
        </div>
      )}

      {/* Grouped links */}
      {sortedGroups.map(([type, groupLinks]) => (
        <div key={type}>
          <div className="text-xs text-text-muted uppercase tracking-wider mb-1">
            {GROUP_CONFIG[type]?.label ?? type}
          </div>
          <div className="space-y-0.5">
            {groupLinks.map((link) => {
              const task = link.linkedTask;
              if (!task) return null;

              const depStatus = getDependencyStatus(link.linkType, task.status);
              const statusBadgeClass = STATUS_BADGE_COLORS[task.status] ?? STATUS_BADGE_COLORS["todo"];

              return (
                <div
                  key={link.id}
                  className="flex items-center gap-2 py-1 px-1 rounded hover:bg-surface-2"
                >
                  <span className="text-sm text-text truncate flex-1">
                    {task.title}
                  </span>

                  {/* Status badge */}
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${statusBadgeClass}`}>
                    {task.status.replace("_", " ")}
                  </span>

                  {/* Dependency status indicator */}
                  {depStatus ? (
                    <span className={`flex items-center gap-0.5 text-[10px] shrink-0 ${depStatus.color}`}>
                      {depStatus.icon}
                      {depStatus.label}
                    </span>
                  ) : (
                    <span className="flex items-center gap-0.5 text-[10px] text-text-muted shrink-0">
                      <Minus size={12} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
