"use client";

import { Globe, Lock, Circle } from "lucide-react";
import { useDataTableApisForTable } from "../../hooks/useDataTableApis";

type ApiListProps = {
  tableId: string | undefined;
  /** Open the manage panel (edit config / keys / usage) for an endpoint. */
  onManage?: (apiId: string) => void;
};

/**
 * Feature 069 US3 — per-table discovery list: every endpoint exposing this
 * table, from any creator (FR-008), with creator/access mode/status/created
 * date. Clicking a row opens the manage panel (edit / keys / usage); the
 * server enforces owner-or-admin on any mutation there.
 */
export function ApiList({ tableId, onManage }: ApiListProps) {
  const { data: apis, isLoading, isError } = useDataTableApisForTable(tableId);

  if (!tableId) return null;

  if (isLoading) {
    return <p className="text-sm text-text-muted">Loading endpoints…</p>;
  }

  if (isError) {
    return (
      <p className="text-sm text-danger">
        You don&apos;t have access to this table&apos;s endpoints.
      </p>
    );
  }

  if (!apis || apis.length === 0) {
    return <p className="text-sm text-text-muted">No endpoints yet for this table.</p>;
  }

  return (
    <ul className="divide-y divide-border border border-border rounded-md overflow-hidden">
      {apis.map((row) => (
        <li key={row.id}>
          <button
            type="button"
            onClick={() => onManage?.(row.id)}
            className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-surface-2 transition-colors"
          >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-medium text-text truncate">{row.name}</span>
              <span
                className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full ${
                  row.status === "active"
                    ? "bg-success/10 text-success"
                    : "bg-text-muted/10 text-text-muted"
                }`}
              >
                <Circle size={6} fill="currentColor" strokeWidth={0} />
                {row.status === "active" ? "Active" : "Disabled"}
              </span>
              {row.stopped && <span className="text-xs px-1.5 py-0.5 rounded-full bg-warning/10 text-warning">Stopped</span>}
            </div>
            <p className="text-xs text-text-muted truncate">
              Created by {row.createdBy.name} ·{" "}
              {new Date(row.createdAt).toLocaleDateString()}
              {(row.writeOperations?.length ?? 0) > 0
                ? ` · writes: ${row.writeOperations.join(", ")}`
                : ""}
              {(row.writeCount ?? 0) > 0
                ? ` · ${row.writeCount} write${row.writeCount === 1 ? "" : "s"}`
                : ""}
            </p>
            {row.stopped && <p className="text-xs text-warning">{row.stopped.message}</p>}
          </div>
          <span className="flex items-center gap-1 text-xs text-text-muted shrink-0">
            {row.accessMode === "public" ? <Globe size={14} /> : <Lock size={14} />}
            {row.accessMode === "public" ? "Public" : "Authenticated"}
          </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
