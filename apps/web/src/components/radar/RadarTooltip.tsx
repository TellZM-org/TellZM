"use client";

import { useState, useRef, useCallback, type ReactNode } from "react";
import type { RadarTooltipData } from "@axon/shared-types";

type Props = {
  data: RadarTooltipData;
  children: ReactNode;
};

const STATUS_BADGE: Record<string, { bg: string; text: string }> = {
  completed: { bg: "bg-success/20", text: "text-success" },
  on_track: { bg: "bg-success/20", text: "text-success" },
  incomplete: { bg: "bg-warning/20", text: "text-warning" },
  due_soon: { bg: "bg-warning/20", text: "text-warning" },
  overdue: { bg: "bg-danger/20", text: "text-danger" },
  not_scheduled: { bg: "bg-surface-2", text: "text-text-muted" },
  archived: { bg: "bg-surface-2", text: "text-text-muted" },
};

function formatRelative(dateStr: string | null): string {
  if (!dateStr) return "--";
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = d.getTime() - now.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  if (diffDays === -1) return "Yesterday";
  if (diffDays < -1) return `${Math.abs(diffDays)}d ago`;
  if (diffDays <= 7) return `in ${diffDays}d`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function RadarTooltip({ data, children }: Props) {
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback(() => {
    timerRef.current = setTimeout(() => setVisible(true), 200);
  }, []);

  const hide = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setVisible(false);
  }, []);

  const badge = STATUS_BADGE[data.status] ?? STATUS_BADGE.not_scheduled;

  return (
    <div className="relative inline-flex" onMouseEnter={show} onMouseLeave={hide}>
      {children}
      {visible && (
        <div
          className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50 pointer-events-none"
          role="tooltip"
        >
          <div className="bg-surface border border-border rounded-lg shadow-xl px-3 py-2.5 min-w-[200px] max-w-[260px]">
            <p className="text-sm font-medium text-text truncate">{data.name}</p>

            <div className="mt-1.5 space-y-1 text-xs text-text-muted">
              <div className="flex items-center justify-between">
                <span>Frequency</span>
                <span className="text-text capitalize">
                  {data.frequency.toLowerCase()}
                </span>
              </div>

              {data.ownerName && (
                <div className="flex items-center justify-between">
                  <span>Owner</span>
                  <span className="text-text">{data.ownerName}</span>
                </div>
              )}

              <div className="flex items-center justify-between">
                <span>Last run</span>
                <span className="text-text">{formatRelative(data.lastRun)}</span>
              </div>

              <div className="flex items-center justify-between">
                <span>Next due</span>
                <span className="text-text">
                  {formatRelative(data.nextDue)}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span>Status</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${badge?.bg ?? ""} ${badge?.text ?? ""}`}
                >
                  {data.status.replace(/_/g, " ")}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
