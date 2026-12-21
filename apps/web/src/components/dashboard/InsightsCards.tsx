"use client";

import { TrendingUp, TrendingDown } from "lucide-react";
import type { DashboardInsightsDTO } from "@axon/shared-types";

type InsightsCardsProps = {
  insights: DashboardInsightsDTO;
};

export function InsightsCards({ insights }: InsightsCardsProps) {
  const completedDelta = insights.tasksCompletedThisWeek - insights.tasksCompletedLastWeek;
  const completionPct = Math.round(insights.routineCompletionRate * 100);

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {/* Completed this week */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-xs text-text-muted mb-1">Completed this week</p>
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold text-text">
            {insights.tasksCompletedThisWeek}
          </span>
          {completedDelta !== 0 && (
            <span
              className={`flex items-center gap-0.5 text-xs font-medium ${
                completedDelta > 0 ? "text-success" : "text-danger"
              }`}
            >
              {completedDelta > 0 ? (
                <TrendingUp size={12} />
              ) : (
                <TrendingDown size={12} />
              )}
              {completedDelta > 0 ? "+" : ""}
              {completedDelta}
            </span>
          )}
        </div>
      </div>

      {/* Created this week */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-xs text-text-muted mb-1">Created this week</p>
        <span className="text-2xl font-semibold text-text">
          {insights.tasksCreatedThisWeek}
        </span>
      </div>

      {/* Active routines */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-xs text-text-muted mb-1">Active routines</p>
        <span className="text-2xl font-semibold text-text">
          {insights.activeRoutinesCount}
        </span>
      </div>

      {/* Routine completion */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-xs text-text-muted mb-1">Routine completion</p>
        <span className="text-2xl font-semibold text-text">{completionPct}%</span>
        <div className="mt-2 h-1.5 rounded-full bg-surface-2 overflow-hidden">
          <div
            className="h-full rounded-full bg-accent transition-all"
            style={{ width: `${completionPct}%` }}
          />
        </div>
      </div>
    </div>
  );
}
