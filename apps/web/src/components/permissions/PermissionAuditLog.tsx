"use client";

import { useState } from "react";
import { usePermissionAudit } from "../../hooks/usePermissions";
import { Loader2, FileText, ArrowRight } from "lucide-react";
import { closedEntryText, isClosedEntry } from "../../lib/closed-entry";

const RESOURCE_TYPE_OPTIONS = [
  "All",
  "Projects",
  "Routines",
  "Templates",
  "Workflows",
  "Integrations",
  "Teams",
] as const;

const ACTION_STYLES: Record<string, { bg: string; text: string }> = {
  GRANT: { bg: "bg-success/10", text: "text-success" },
  REVOKE: { bg: "bg-danger/10", text: "text-danger" },
  UPDATE: { bg: "bg-warning/10", text: "text-warning" },
};

type PermissionAuditLogProps = {
  workspaceId: string;
};

export default function PermissionAuditLog({
  workspaceId,
}: PermissionAuditLogProps) {
  const { data: entries, isLoading } = usePermissionAudit(workspaceId);
  const [filterType, setFilterType] = useState<string>("All");

  const filtered =
    filterType === "All"
      ? entries
      : entries?.filter((e) => e.resourceType === filterType);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div>
      {/* Filter */}
      <div className="flex items-center gap-3 mb-4">
        <label className="text-xs text-text-muted">Filter by resource:</label>
        <select
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          className="text-xs bg-surface-2 text-text border border-border rounded px-2 py-1.5 outline-none focus:border-accent"
        >
          {RESOURCE_TYPE_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </div>

      {/* Entries */}
      {!filtered || filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <FileText size={48} className="text-text-muted/30 mb-4" />
          <h2 className="text-lg font-medium text-text mb-1">
            No audit entries
          </h2>
          <p className="text-sm text-text-muted">
            Permission changes will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((entry) => {
            const style = ACTION_STYLES[entry.action] ?? {
              bg: "bg-surface-2",
              text: "text-text-muted",
            };
            return (
              <div
                key={entry.id}
                className="flex items-center gap-3 p-3 bg-surface border border-border rounded-lg"
              >
                {/* Actor */}
                <div className="w-7 h-7 rounded-full bg-accent/20 text-accent flex items-center justify-center text-[10px] font-medium flex-shrink-0">
                  {(entry.actorName?.[0] ?? "?").toUpperCase()}
                </div>

                {/* Action badge */}
                <span
                  className={`text-[10px] px-2 py-0.5 rounded font-medium flex-shrink-0 ${style.bg} ${style.text}`}
                >
                  {entry.action}
                </span>

                {/* Details */}
                <div className="flex-1 min-w-0 text-xs text-text">
                  <span className="font-medium">{entry.actorName}</span>
                  <span className="text-text-muted">
                    {" "}
                    {entry.action === "GRANT"
                      ? "granted"
                      : entry.action === "REVOKE"
                        ? "revoked"
                        : "updated"}{" "}
                  </span>
                  <span className="font-medium">{entry.subjectName}</span>
                  <span className="text-text-muted"> on </span>
                  <span className="text-accent">
                    {isClosedEntry(entry) ? closedEntryText(entry.resourceType) : entry.resourceType}
                  </span>
                </div>

                {/* Level change */}
                {(entry.oldLevel || entry.newLevel) && (
                  <div className="flex items-center gap-1.5 text-[10px] flex-shrink-0">
                    {entry.oldLevel && (
                      <span className="px-1.5 py-0.5 bg-surface-2 text-text-muted rounded">
                        {entry.oldLevel}
                      </span>
                    )}
                    <ArrowRight size={10} className="text-text-muted" />
                    {entry.newLevel && (
                      <span className="px-1.5 py-0.5 bg-accent/10 text-accent rounded">
                        {entry.newLevel}
                      </span>
                    )}
                  </div>
                )}

                {/* Timestamp */}
                <span className="text-[10px] text-text-muted flex-shrink-0">
                  {new Date(entry.createdAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
