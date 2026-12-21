"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, CheckCircle, XCircle, AlertTriangle } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import type { PageAutomationLogDTO } from "@axon/shared-types";

type Props = {
  logs: PageAutomationLogDTO[];
};

export default function AutomationLogViewer({ logs }: Props) {
  const [expanded, setExpanded] = useState<string | null>(null);

  if (logs.length === 0) {
    return <p className="text-sm text-text-muted text-center py-6">No executions yet</p>;
  }

  return (
    <div className="space-y-2">
      {logs.map(log => (
        <div key={log.id} className="border border-border rounded-lg bg-surface-2">
          <button
            type="button"
            onClick={() => setExpanded(expanded === log.id ? null : log.id)}
            className="flex items-center gap-3 w-full px-4 py-3 text-left"
          >
            {expanded === log.id ? <ChevronDown size={14} className="text-text-muted" /> : <ChevronRight size={14} className="text-text-muted" />}
            <StatusIcon status={log.status} />
            <span className="text-sm text-text flex-1">
              {log.status === "success" ? "Succeeded" : log.status === "failure" ? "Failed" : "Partial failure"}
            </span>
            <span className="text-xs text-text-muted">{log.durationMs}ms</span>
            <span className="text-xs text-text-muted">{formatDistanceToNow(new Date(log.executedAt), { addSuffix: true })}</span>
          </button>

          {expanded === log.id && (
            <div className="px-4 pb-3 space-y-2 border-t border-border pt-3 mx-4">
              {log.results.map((r, i) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <StatusIcon status={r.status} size={12} />
                  <span className="text-text font-medium">{r.type}</span>
                  {r.error && <span className="text-danger">— {String(r.error)}</span>}
                  {r.output != null && <span className="text-text-muted">— {JSON.stringify(r.output)}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function StatusIcon({ status, size = 14 }: { status: string; size?: number }) {
  switch (status) {
    case "success": return <CheckCircle size={size} className="text-success flex-shrink-0" />;
    case "failure": case "error": return <XCircle size={size} className="text-danger flex-shrink-0" />;
    default: return <AlertTriangle size={size} className="text-warning flex-shrink-0" />;
  }
}
