"use client";

import Link from "next/link";
import { AlertTriangle, Clock, Crown } from "lucide-react";
import type { ProcessQueueItem } from "../../hooks/useProcessTemplates";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type Props = {
  workspaceSlug: string;
  items: ProcessQueueItem[];
};

function formatRelative(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(ms);
  const hours = Math.round(abs / (60 * 60 * 1000));
  const days = Math.round(abs / (24 * 60 * 60 * 1000));
  const direction = ms < 0 ? "ago" : "from now";
  if (abs < 60 * 60 * 1000) return `${Math.round(abs / 60000)}m ${direction}`;
  if (hours < 48) return `${hours}h ${direction}`;
  return `${days}d ${direction}`;
}

export function ProcessQueueBoard({ workspaceSlug, items }: Props) {
  const companySlug = useCompanySlug();
  if (items.length === 0) {
    return (
      <div className="text-center py-10 border border-dashed border-border rounded text-text-muted text-sm">
        No active instances. Run the process to start one.
      </div>
    );
  }

  return (
    <div className="border border-border rounded overflow-hidden">
      <table className="w-full">
        <thead className="bg-surface-2 border-b border-border">
          <tr className="text-left text-[11px] uppercase tracking-wide text-text-muted">
            <th className="px-3 py-2 font-medium">Instance</th>
            <th className="px-3 py-2 font-medium">Created</th>
            <th className="px-3 py-2 font-medium">SLA deadline</th>
            <th className="px-3 py-2 font-medium">Progress</th>
            <th className="px-3 py-2"></th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={item.projectId}
              className={`border-b border-border last:border-b-0 hover:bg-surface-2/50 ${
                item.isOverdue ? "bg-danger/5" : ""
              }`}
            >
              <td className="px-3 py-2.5">
                <div className="flex items-center gap-1.5">
                  {item.isTemplateOwn && (
                    <span title="Template's own project">
                      <Crown size={11} className="text-accent" />
                    </span>
                  )}
                  <Link
                    href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${item.slug}`}
                    className="text-sm text-text font-medium hover:text-accent"
                  >
                    {item.name}
                  </Link>
                </div>
              </td>
              <td className="px-3 py-2.5 text-xs text-text-muted">
                {formatRelative(item.createdAt)}
              </td>
              <td className="px-3 py-2.5">
                <span
                  className={`inline-flex items-center gap-1 text-xs ${
                    item.isOverdue ? "text-danger font-medium" : "text-text-muted"
                  }`}
                >
                  {item.isOverdue ? <AlertTriangle size={11} /> : <Clock size={11} />}
                  {formatRelative(item.slaDeadline)}
                </span>
              </td>
              <td className="px-3 py-2.5">
                <div className="flex items-center gap-2 min-w-[140px]">
                  <div className="flex-1 h-1.5 bg-surface-2 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-accent transition-all"
                      style={{ width: `${item.completionPct}%` }}
                    />
                  </div>
                  <span className="text-xs text-text-muted tabular-nums">
                    {item.completionPct}%
                  </span>
                </div>
              </td>
              <td className="px-3 py-2.5 text-right">
                {item.processCompletedAt && (
                  <span className="text-[10px] uppercase tracking-wide text-success">Done</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
