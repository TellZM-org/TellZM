"use client";

import Link from "next/link";
import { Play, RefreshCw } from "lucide-react";

type Routine = {
  id: string;
  name: string;
  nextRunAt: string | null;
  frequency: string;
  hasActiveRun: boolean;
};

type RoutineWidgetProps = {
  routines: Routine[];
};

function formatNextRun(dateStr: string): string {
  const now = new Date();
  const next = new Date(dateStr);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const nextStart = new Date(next.getFullYear(), next.getMonth(), next.getDate());
  const diffMs = nextStart.getTime() - todayStart.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return "overdue";
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "tomorrow";
  return `in ${diffDays} days`;
}

export function RoutineWidget({ routines }: RoutineWidgetProps) {
  if (routines.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-surface p-6 text-center">
        <RefreshCw size={24} className="mx-auto text-text-muted mb-2" />
        <p className="text-sm text-text-muted">No active routines</p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-surface">
      <div className="px-4 py-3 border-b border-border">
        <h3 className="text-sm font-medium text-text">Active Routines</h3>
      </div>
      <div className="divide-y divide-border">
        {routines.map((routine) => (
          <div
            key={routine.id}
            className="flex items-center gap-3 px-4 py-3"
          >
            {/* Name */}
            <span className="flex-1 text-sm text-text truncate">{routine.name}</span>

            {/* Frequency badge */}
            <span className="text-[10px] bg-surface-2 px-1.5 py-0.5 rounded text-text-muted flex-shrink-0">
              {routine.frequency}
            </span>

            {/* Status */}
            {routine.hasActiveRun ? (
              <span className="text-xs bg-success/20 text-success px-2 py-0.5 rounded-full flex-shrink-0">
                Active
              </span>
            ) : routine.nextRunAt ? (
              <span className="text-xs text-text-muted flex-shrink-0">
                {formatNextRun(routine.nextRunAt)}
              </span>
            ) : (
              <span className="text-xs text-text-muted flex-shrink-0">--</span>
            )}

            {/* Start Run link */}
            <Link
              href={`/routines/${routine.id}`}
              className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors no-underline flex-shrink-0"
            >
              <Play size={12} />
              Start Run
            </Link>
          </div>
        ))}
      </div>
    </div>
  );
}
