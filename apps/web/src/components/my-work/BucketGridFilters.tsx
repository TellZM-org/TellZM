"use client";

import { useState, useEffect, useCallback } from "react";
import { X, Search } from "lucide-react";
import type { BucketGridFiltersState } from "./BucketGridView";

type AvailableFilters = {
  workspaces: Array<{ id: string; name: string; isPersonal: boolean }>;
  statuses: string[];
  priorities: string[];
};

type Props = {
  filters: BucketGridFiltersState;
  onFiltersChange: (f: BucketGridFiltersState) => void;
  availableFilters: AvailableFilters;
};

const ENTITY_TABS: Array<{ label: string; value: string | undefined }> = [
  { label: "All", value: undefined },
  { label: "Tasks", value: "TASK" },
  { label: "Projects", value: "PROJECT" },
  { label: "Routines", value: "ROUTINE" },
];

export function BucketGridFilters({
  filters,
  onFiltersChange,
  availableFilters,
}: Props) {
  const [searchInput, setSearchInput] = useState(filters.search ?? "");

  // Debounced search (200ms)
  useEffect(() => {
    const timer = setTimeout(() => {
      onFiltersChange({ ...filters, search: searchInput || undefined });
    }, 200);
    return () => clearTimeout(timer);
    // Only re-run when searchInput changes, not on every filters change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const setFilter = useCallback(
    (patch: Partial<BucketGridFiltersState>) =>
      onFiltersChange({ ...filters, ...patch }),
    [filters, onFiltersChange],
  );

  const hasActiveFilters =
    filters.workspaceId ||
    filters.entityType ||
    filters.status ||
    filters.priority ||
    filters.search;

  const clearAll = useCallback(() => {
    setSearchInput("");
    onFiltersChange({});
  }, [onFiltersChange]);

  return (
    <div className="flex flex-col gap-3">
      {/* Entity type tabs */}
      <div className="flex items-center gap-1">
        {ENTITY_TABS.map((tab) => {
          const isActive = (filters.entityType ?? undefined) === tab.value;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={() => setFilter({ entityType: tab.value })}
              className={`px-3 py-1.5 text-sm rounded-md transition-colors ${
                isActive
                  ? "bg-accent text-white font-medium"
                  : "text-text-muted hover:text-text hover:bg-surface-2"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Filter row */}
      <div className="flex items-center gap-2 flex-wrap">
        {/* Search input */}
        <div className="relative flex-shrink-0">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
          />
          <input
            type="text"
            placeholder="Search items..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="bg-surface-2 border border-border text-text text-sm rounded-md pl-8 pr-2.5 py-1.5 w-48 focus:outline-none focus:ring-1 focus:ring-accent placeholder:text-text-muted"
          />
        </div>

        {/* Workspace dropdown */}
        <select
          value={filters.workspaceId ?? ""}
          onChange={(e) =>
            setFilter({ workspaceId: e.target.value || undefined })
          }
          className="bg-surface-2 border border-border text-text text-sm rounded-md px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-accent"
        >
          <option value="">All workspaces</option>
          {availableFilters.workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </select>

        {/* Status pills */}
        {availableFilters.statuses.length > 0 && (
          <div className="flex items-center gap-1">
            {availableFilters.statuses.map((status) => {
              const isActive = filters.status === status;
              return (
                <button
                  key={status}
                  type="button"
                  onClick={() =>
                    setFilter({ status: isActive ? undefined : status })
                  }
                  className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
                    isActive
                      ? "bg-accent/20 border-accent text-accent"
                      : "border-border text-text-muted hover:text-text hover:border-text-muted"
                  }`}
                >
                  {status}
                </button>
              );
            })}
          </div>
        )}

        {/* Priority dropdown */}
        {availableFilters.priorities.length > 0 && (
          <select
            value={filters.priority ?? ""}
            onChange={(e) =>
              setFilter({ priority: e.target.value || undefined })
            }
            className="bg-surface-2 border border-border text-text text-sm rounded-md px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">All priorities</option>
            {availableFilters.priorities.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}

        {/* Clear filters */}
        {hasActiveFilters && (
          <button
            type="button"
            onClick={clearAll}
            className="flex items-center gap-1 px-2.5 py-1.5 text-xs text-text-muted hover:text-text hover:bg-surface-2 rounded-md transition-colors ml-auto"
          >
            <X size={12} />
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}
