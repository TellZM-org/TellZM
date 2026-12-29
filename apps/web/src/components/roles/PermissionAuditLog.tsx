"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { History, Filter, ChevronLeft, ChevronRight } from "lucide-react";
import { CAPABILITY_SCOPES } from "@axon/shared-types";
import { personName } from "../../lib/person-name";
import { api, ApiError } from "../../lib/api-client";
import { closedEntryText, isClosedEntry } from "../../lib/closed-entry";
import { PROJECT_SCOPE_WORDS } from "../../lib/project-scope-words";

type AuditEntry = {
  id: string;
  workspaceId: string;
  actorId: string;
  actor: { id: string; name: string | null; email: string; avatarUrl: string | null } | null;
  action: string;
  roleAction: string | null;
  roleId: string | null;
  subjectType: string;
  subjectId: string;
  resourceType: string;
  resourceId: string | null;
  targetType: string | null;
  targetId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
};

type AuditResponse = AuditEntry[];

const ACTION_OPTIONS = [
  { value: "", label: "All actions" },
  { value: "role_created", label: "Role created" },
  { value: "role_updated", label: "Role updated" },
  { value: "role_deleted", label: "Role deleted" },
  { value: "role_assigned_to_member", label: "Role assigned to member" },
  { value: "role_assigned_to_team", label: "Role assigned to team" },
  { value: "role_person_added", label: "Person added to role" },
  { value: "role_person_removed", label: "Person removed from role" },
  { value: "team_member_added", label: "Person added to team" },
  { value: "team_member_removed", label: "Person removed from team" },
  { value: "team_lead_changed", label: "Lead of team changed" },
  { value: "team_deleted", label: "Team deleted" },
  { value: "project_member_added", label: "Person added to project" },
  { value: "project_member_removed", label: "Person removed from project" },
  { value: "project_member_role_changed", label: "Role in project changed" },
  { value: "member_invited", label: "Person invited" },
  { value: "invite_withdrawn", label: "Invitation withdrawn" },
  { value: "member_deactivated", label: "Member deactivated" },
  { value: "member_reactivated", label: "Member reactivated" },
  { value: "member_removed", label: "Member removed" },
  { value: "member_left", label: "Member left" },
];

function formatAction(roleAction: string | null): string {
  if (!roleAction) return "Unknown";
  return roleAction
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "View Projects" in the words of the role editor; the other rights as they are stored. */
function capabilityName(key: string): string {
  return key === "view_projects" ? "View Projects" : key;
}

function valueText(key: string, value: unknown): string {
  const scope = key === "view_projects" ? CAPABILITY_SCOPES.find((name) => name === value) : undefined;
  return scope ? PROJECT_SCOPE_WORDS[scope] : String(value);
}

function CapabilityDiff({
  before,
  after,
}: {
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}) {
  if (!before && !after) return <span className="text-text-muted">-</span>;

  const allKeys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);

  const changes: { key: string; from: unknown; to: unknown }[] = [];
  for (const key of allKeys) {
    const fromVal = before?.[key];
    const toVal = after?.[key];
    if (fromVal !== toVal) {
      changes.push({ key, from: fromVal, to: toVal });
    }
  }

  if (changes.length === 0 && (before || after)) {
    return <span className="text-text-muted text-xs">No capability changes</span>;
  }

  return (
    <div className="space-y-0.5 max-w-xs">
      {changes.slice(0, 5).map((c) => (
        <div key={c.key} className="text-xs flex items-center gap-1.5">
          <span className="text-text-muted font-mono">{capabilityName(c.key)}</span>
          {c.from !== undefined && (
            <span className="text-danger line-through">{valueText(c.key, c.from)}</span>
          )}
          {c.to !== undefined && (
            <span className="text-success">{valueText(c.key, c.to)}</span>
          )}
        </div>
      ))}
      {changes.length > 5 && (
        <span className="text-xs text-text-muted">
          +{changes.length - 5} more
        </span>
      )}
    </div>
  );
}

const PAGE_SIZE = 20;

export default function PermissionAuditLog({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const [actionFilter, setActionFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(0);

  const queryParams = new URLSearchParams();
  if (actionFilter) queryParams.set("action", actionFilter);
  if (fromDate) queryParams.set("from", new Date(fromDate).toISOString());
  if (toDate) queryParams.set("to", new Date(toDate).toISOString());
  queryParams.set("limit", String(PAGE_SIZE));
  queryParams.set("offset", String(page * PAGE_SIZE));

  const { data: entries, isLoading, isError, error } = useQuery({
    queryKey: ["permission-audit", workspaceId, actionFilter, fromDate, toDate, page],
    queryFn: () =>
      api.get<AuditResponse>(
        `/workspaces/${workspaceId}/permission-audit?${queryParams.toString()}`,
      ),
    enabled: !!workspaceId,
  });

  if (isError && error instanceof ApiError && error.status === 403) {
    return (
      <div className="p-6">
        <div className="border border-border rounded-xl p-6 text-sm text-text-muted">
          You don&apos;t have permission to view the audit log. Contact a workspace administrator if you need access.
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-lg bg-accent/10">
          <History size={20} className="text-accent" />
        </div>
        <div>
          <h1 className="text-lg font-semibold text-text">Permission Audit Log</h1>
          <p className="text-sm text-text-muted">
            Track all role and permission changes in this workspace.
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <Filter size={16} className="text-text-muted" />
        <select
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value);
            setPage(0);
          }}
          className="bg-surface-2 border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent"
        >
          {ACTION_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <input
          type="date"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(0);
          }}
          placeholder="From"
          className="bg-surface-2 border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent"
        />
        <input
          type="date"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(0);
          }}
          placeholder="To"
          className="bg-surface-2 border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent"
        />
        {(actionFilter || fromDate || toDate) && (
          <button
            onClick={() => {
              setActionFilter("");
              setFromDate("");
              setToDate("");
              setPage(0);
            }}
            className="text-xs text-text-muted hover:text-text underline"
          >
            Clear filters
          </button>
        )}
      </div>

      {/* Table */}
      <div className="border border-border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 border-b border-border">
              <th className="text-left px-4 py-2.5 text-text-muted font-medium">Date</th>
              <th className="text-left px-4 py-2.5 text-text-muted font-medium">Actor</th>
              <th className="text-left px-4 py-2.5 text-text-muted font-medium">Action</th>
              <th className="text-left px-4 py-2.5 text-text-muted font-medium">Target</th>
              <th className="text-left px-4 py-2.5 text-text-muted font-medium">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {isLoading ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-text-muted">
                  Loading audit log...
                </td>
              </tr>
            ) : !entries || entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-text-muted">
                  No audit entries found.
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.id} className="hover:bg-surface-2/50 transition-colors">
                  <td className="px-4 py-3 text-text-muted whitespace-nowrap text-xs">
                    {formatDate(entry.createdAt)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      {entry.actor?.avatarUrl ? (
                        <img
                          src={entry.actor.avatarUrl}
                          alt=""
                          className="w-5 h-5 rounded-full"
                        />
                      ) : (
                        <div className="w-5 h-5 rounded-full bg-accent/20 flex items-center justify-center text-[10px] text-accent font-medium">
                          {personName(entry.actor).charAt(0).toUpperCase()}
                        </div>
                      )}
                      <span className="text-text text-sm truncate max-w-[140px]">
                        {personName(entry.actor)}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-accent/10 text-accent">
                      {formatAction(entry.roleAction)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-text-muted text-xs">
                    {isClosedEntry(entry) ? (
                      closedEntryText(entry.targetType ?? entry.resourceType)
                    ) : entry.targetType && entry.targetId ? (
                      <span>
                        {entry.targetType}: {entry.targetId.slice(0, 8)}...
                      </span>
                    ) : entry.roleId ? (
                      <span>role: {entry.roleId.slice(0, 8)}...</span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <CapabilityDiff before={entry.before} after={entry.after} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {entries && entries.length > 0 && (
        <div className="flex items-center justify-between text-sm text-text-muted">
          <span>
            Showing {page * PAGE_SIZE + 1} - {page * PAGE_SIZE + entries.length}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0}
              className="p-1.5 rounded hover:bg-surface-2 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={entries.length < PAGE_SIZE}
              className="p-1.5 rounded hover:bg-surface-2 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
