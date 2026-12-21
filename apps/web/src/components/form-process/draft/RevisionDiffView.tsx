"use client";

/**
 * RevisionDiffView — side-by-side diff of two draft revisions.
 *
 * Phase 5 (US5). The two sides are labelled `v{n}` or `current`. Equal-value
 * fields are not shown — only the field-level differences from the API.
 */
import { Loader2 } from "lucide-react";
import { useDraftRevisionDiff } from "../../../hooks/useDraftRevisions";

type Props = {
  draftId: string;
  version: number;
  vs?: number | "current";
};

function fmt(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function RevisionDiffView({ draftId, version, vs = "current" }: Props) {
  const diffQuery = useDraftRevisionDiff(draftId, version, vs);

  if (diffQuery.isLoading) {
    return (
      <div className="p-4 text-text-muted text-xs flex items-center gap-2">
        <Loader2 size={14} className="animate-spin" /> Loading diff…
      </div>
    );
  }
  if (diffQuery.isError || !diffQuery.data) {
    return (
      <div className="p-4 text-danger text-xs">
        Failed to load diff: {(diffQuery.error as Error)?.message ?? "unknown"}
      </div>
    );
  }
  const { left, right, fieldDiffs } = diffQuery.data;

  return (
    <div className="border border-border rounded bg-surface">
      <div className="grid grid-cols-2 gap-px bg-border text-[11px] font-medium text-text-muted">
        <div className="bg-surface-2 px-3 py-1.5">v{left.version} · {new Date(left.takenAt).toLocaleString()}</div>
        <div className="bg-surface-2 px-3 py-1.5">
          {right.version === "current" ? "Current" : `v${right.version}`} · {new Date(right.takenAt).toLocaleString()}
        </div>
      </div>
      {fieldDiffs.length === 0 ? (
        <div className="px-3 py-6 text-center text-xs text-text-muted">No field differences.</div>
      ) : (
        <ul className="divide-y divide-border">
          {fieldDiffs.map((d) => (
            <li key={`${d.stageRef}:${d.fieldKey}`} className="px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-text-muted mb-1">
                {d.stageRef} · {d.fieldKey}
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="bg-danger/5 border border-danger/20 rounded px-2 py-1 break-words">
                  <span className="text-text-muted text-[10px] block mb-0.5">left</span>
                  <code className="text-danger">{fmt(d.left)}</code>
                </div>
                <div className="bg-success/5 border border-success/20 rounded px-2 py-1 break-words">
                  <span className="text-text-muted text-[10px] block mb-0.5">right</span>
                  <code className="text-success">{fmt(d.right)}</code>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
