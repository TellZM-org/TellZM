"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, AlertTriangle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { ArchivalAuditListResponse } from "@axon/shared-types";
import { api, ApiError } from "../../../../src/lib/api-client";
import { summarizeAuditDetail } from "../../../../src/lib/archival-audit-summary";

const LIMIT = 50;

type Filters = {
  action: string;
  actorUserId: string;
  targetUserId: string;
  from: string;
  to: string;
};

const EMPTY_FILTERS: Filters = { action: "", actorUserId: "", targetUserId: "", from: "", to: "" };

export default function AuditPage() {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [offset, setOffset] = useState(0);

  const query = useQuery({
    queryKey: ["admin", "archival-audit", filters, offset],
    queryFn: () => {
      const params = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
      // Empty filter values must not be sent — the Zod schema on the API
      // rejects a blank `action` (or other filter) with a 400.
      for (const [key, value] of Object.entries(filters)) {
        if (value) params.set(key, value);
      }
      return api.get<ArchivalAuditListResponse>(`/admin/audit/user-archival?${params.toString()}`);
    },
  });

  // A changed filter must reset paging, or page 3 of the previous result
  // set gets requested against the new filtered set and the table looks
  // empty for no visible reason.
  const setFilter = (key: keyof Filters, value: string) => {
    setOffset(0);
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const toIsoStart = (dateValue: string) => (dateValue ? `${dateValue}T00:00:00.000Z` : "");
  const toIsoEnd = (dateValue: string) => (dateValue ? `${dateValue}T23:59:59.999Z` : "");

  const entries = query.data?.entries ?? [];
  const meta = query.data?.meta ?? { total: 0, limit: LIMIT, offset };
  const totalPages = Math.max(1, Math.ceil(meta.total / LIMIT));
  const currentPage = Math.floor(meta.offset / LIMIT) + 1;

  const errorMessage =
    query.error instanceof ApiError
      ? `${query.error.message}${query.error.code ? ` (${query.error.code})` : ""}`
      : query.error instanceof Error
        ? query.error.message
        : null;

  return (
    <div className="p-8 max-w-[1200px]">
      <div className="mb-6">
        <h1 className="text-xl font-semibold text-text">Audit</h1>
        <p className="text-sm text-text-muted mt-1">
          Every archive and un-archive action, and where the affected user&apos;s work went.
        </p>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="audit-filter-action" className="text-xs font-medium text-text-muted">
            Action
          </label>
          <select
            id="audit-filter-action"
            aria-label="Action"
            value={filters.action}
            onChange={(e) => setFilter("action", e.target.value)}
            className="px-2 py-1.5 text-sm bg-surface border border-border rounded-md text-text focus:outline-none focus:border-accent"
          >
            <option value="">All actions</option>
            <option value="ARCHIVE">Archive</option>
            <option value="UNARCHIVE">Un-archive</option>
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="audit-filter-actor" className="text-xs font-medium text-text-muted">
            Actor user ID
          </label>
          <input
            id="audit-filter-actor"
            aria-label="Actor user ID"
            type="text"
            value={filters.actorUserId}
            onChange={(e) => setFilter("actorUserId", e.target.value)}
            className="px-2 py-1.5 text-sm bg-surface border border-border rounded-md text-text focus:outline-none focus:border-accent"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="audit-filter-target" className="text-xs font-medium text-text-muted">
            Target user ID
          </label>
          <input
            id="audit-filter-target"
            aria-label="Target user ID"
            type="text"
            value={filters.targetUserId}
            onChange={(e) => setFilter("targetUserId", e.target.value)}
            className="px-2 py-1.5 text-sm bg-surface border border-border rounded-md text-text focus:outline-none focus:border-accent"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="audit-filter-from" className="text-xs font-medium text-text-muted">
            From (UTC)
          </label>
          <input
            id="audit-filter-from"
            aria-label="From (UTC)"
            type="date"
            value={filters.from ? filters.from.slice(0, 10) : ""}
            onChange={(e) => setFilter("from", toIsoStart(e.target.value))}
            className="px-2 py-1.5 text-sm bg-surface border border-border rounded-md text-text focus:outline-none focus:border-accent"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="audit-filter-to" className="text-xs font-medium text-text-muted">
            To (UTC)
          </label>
          <input
            id="audit-filter-to"
            aria-label="To (UTC)"
            type="date"
            value={filters.to ? filters.to.slice(0, 10) : ""}
            onChange={(e) => setFilter("to", toIsoEnd(e.target.value))}
            className="px-2 py-1.5 text-sm bg-surface border border-border rounded-md text-text focus:outline-none focus:border-accent"
          />
        </div>

        {(filters.action || filters.actorUserId || filters.targetUserId || filters.from || filters.to) && (
          <button
            type="button"
            onClick={() => {
              setOffset(0);
              setFilters(EMPTY_FILTERS);
            }}
            className="px-3 py-1.5 text-xs rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
          >
            Clear filters
          </button>
        )}
      </div>

      {query.isError && (
        <div className="flex items-start gap-2 text-sm text-danger bg-danger/10 border border-danger/30 rounded p-3 mb-4">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <span>{errorMessage ?? "Failed to load the audit trail"}</span>
        </div>
      )}

      {/* Table */}
      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 border-b border-border">
              <th className="text-left px-4 py-3 font-medium text-text-muted">When</th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">Action</th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">User</th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">By</th>
              <th className="text-left px-4 py-3 font-medium text-text-muted">Summary</th>
            </tr>
          </thead>
          <tbody>
            {query.isLoading ? (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center text-text-muted">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin" /> Loading…
                  </span>
                </td>
              </tr>
            ) : query.isError ? null : entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center text-text-muted">
                  <p>No audit entries match these filters.</p>
                  <p className="text-xs mt-1">
                    The audit trail records actions from this version on — archives or
                    un-archives from before then have no entry here.
                  </p>
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr
                  key={entry.id}
                  className="border-b border-border last:border-b-0 hover:bg-surface-2/50 transition-colors align-top"
                >
                  <td className="px-4 py-3 text-text-muted whitespace-nowrap">
                    {new Date(entry.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                        entry.action === "ARCHIVE" ? "bg-danger/15 text-danger" : "bg-success/15 text-success"
                      }`}
                    >
                      {entry.action === "ARCHIVE" ? "Archived" : "Un-archived"}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-text">{entry.targetName ?? entry.targetEmail}</div>
                    <div className="text-text-muted text-xs">{entry.targetEmail}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-text">{entry.actorName ?? entry.actorEmail}</div>
                    <div className="text-text-muted text-xs">{entry.actorEmail}</div>
                  </td>
                  <td className="px-4 py-3 text-text-muted">
                    {summarizeAuditDetail(entry.action, entry.detail)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination — the count is useful even when everything fits on one
          page (e.g. reviewing a handful of archivals), so it renders
          whenever there's a loaded result set. Only the Prev/Next controls
          are gated on there being more than one page. */}
      {query.data && (
        <div className="flex items-center justify-between mt-4 text-sm text-text-muted">
          <span>
            {meta.total === 0
              ? "0"
              : `Showing ${meta.offset + 1}–${Math.min(meta.offset + LIMIT, meta.total)} of ${meta.total}`}
          </span>
          {meta.total > LIMIT && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setOffset(Math.max(0, offset - LIMIT))}
                disabled={offset === 0}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border bg-surface hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft size={14} />
                Prev
              </button>
              <span className="text-xs">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setOffset(offset + LIMIT)}
                disabled={offset + LIMIT >= meta.total}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border bg-surface hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Next
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
