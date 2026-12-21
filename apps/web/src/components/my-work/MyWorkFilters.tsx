"use client";

import { User } from "lucide-react";
import type { MyWorkFilters as FiltersType } from "@axon/shared-types";

type AvailableFilters = {
  workspaces: Array<{ id: string; name: string; isPersonal: boolean }>;
  statuses: string[];
  priorities: string[];
};

type Props = {
  filters: FiltersType;
  onFiltersChange: (f: FiltersType) => void;
  availableFilters: AvailableFilters;
};

const TYPE_TABS: Array<{ label: string; value: FiltersType["type"] }> = [
  { label: "All", value: "all" },
  { label: "Tasks", value: "tasks" },
  { label: "Projects", value: "projects" },
  { label: "Routines", value: "routines" },
  { label: "GTD", value: "gtd" },
];

export function MyWorkFilters({ filters, onFiltersChange, availableFilters }: Props) {
  const setFilter = (patch: Partial<FiltersType>) =>
    onFiltersChange({ ...filters, ...patch, offset: 0 });

  return (
    <div className="flex flex-col gap-3">
      {/* Entity type tabs */}
      <div className="flex items-center gap-1">
        {TYPE_TABS.map((tab) => {
          const isActive = (filters.type ?? "all") === tab.value;
          return (
            <button
              key={tab.value}
              type="button"
              onClick={() => setFilter({ type: tab.value })}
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
        {/* Workspace dropdown */}
        <select
          value={filters.workspaceId ?? ""}
          onChange={(e) => setFilter({ workspaceId: e.target.value || undefined })}
          className="bg-surface-2 border border-border text-text text-sm rounded-md px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-accent"
        >
          <option value="">All workspaces</option>
          {availableFilters.workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.isPersonal ? `\u{1F464} ${ws.name}` : ws.name}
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
                  onClick={() => setFilter({ status: isActive ? undefined : status })}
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
            onChange={(e) => setFilter({ priority: e.target.value || undefined })}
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

        {/* Sort dropdown */}
        <select
          value={filters.sort ?? "dueDate"}
          onChange={(e) => setFilter({ sort: e.target.value as FiltersType["sort"] })}
          className="bg-surface-2 border border-border text-text text-sm rounded-md px-2.5 py-1.5 ml-auto focus:outline-none focus:ring-1 focus:ring-accent"
        >
          <option value="dueDate">Sort: Due date</option>
          <option value="updatedAt">Sort: Updated</option>
          <option value="createdAt">Sort: Created</option>
        </select>
      </div>
    </div>
  );
}
