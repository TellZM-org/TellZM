"use client";

import Link from "next/link";
import { AlertTriangle, Clock, Flame, Timer } from "lucide-react";
import type { AtRiskProcessDTO } from "@axon/shared-types";

type Props = {
  processes: AtRiskProcessDTO[];
};

const URGENCY_STYLES: Record<AtRiskProcessDTO["urgency"], { row: string; label: string; chip: string; Icon: typeof Clock }> = {
  approaching: {
    row: "border-warning/30 hover:bg-warning/5",
    label: "text-warning",
    chip: "bg-warning/10 text-warning border-warning/30",
    Icon: Timer,
  },
  overdue: {
    row: "border-danger/30 hover:bg-danger/5",
    label: "text-danger",
    chip: "bg-danger/10 text-danger border-danger/40",
    Icon: AlertTriangle,
  },
  breached: {
    row: "border-danger/60 bg-danger/5 hover:bg-danger/10",
    label: "text-danger font-semibold",
    chip: "bg-danger/15 text-danger border-danger/60",
    Icon: Flame,
  },
};

export function AtRiskProcessesWidget({ processes }: Props) {
  if (processes.length === 0) return null;

  const breachedCount = processes.filter(p => p.urgency === "breached").length;
  const overdueCount = processes.filter(p => p.urgency === "overdue").length;
  const approachingCount = processes.filter(p => p.urgency === "approaching").length;

  return (
    <div className="bg-surface border border-border rounded-lg p-4">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-medium text-text flex items-center gap-2">
          <AlertTriangle size={16} className="text-warning" />
          At-risk processes
        </h2>
        <div className="flex items-center gap-2 text-xs text-text-muted">
          {breachedCount > 0 && <span className="text-danger font-medium">{breachedCount} breached</span>}
          {overdueCount > 0 && <span className="text-danger">{overdueCount} overdue</span>}
          {approachingCount > 0 && <span className="text-warning">{approachingCount} approaching</span>}
        </div>
      </div>

      <div className="space-y-1.5">
        {processes.map((p) => {
          const style = URGENCY_STYLES[p.urgency];
          const Icon = style.Icon;
          const blockingSummary = p.blockingAssignees.length > 0
            ? `Waiting on ${p.blockingAssignees.map(a => a.name ?? "unassigned").join(", ")} — ${p.blockingAssignees[0]!.nodeLabel}`
            : "No active assignee";
          return (
            <Link
              key={p.instanceId}
              href={`/${p.workspaceSlug}/processes/instances/${p.instanceId}`}
              className={`block border rounded-md px-3 py-2 transition-colors ${style.row}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className={`text-sm truncate ${style.label}`}>{p.instanceName}</p>
                  <p className="text-xs text-text-muted mt-0.5 truncate">
                    {p.templateName} · {blockingSummary}
                  </p>
                </div>
                <span className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border ${style.chip}`}>
                  <Icon size={11} />
                  {p.urgency === "breached" ? "Breached" : `${p.elapsedPct}%`}
                </span>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
