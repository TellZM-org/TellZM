"use client";

import { useState, useRef, useCallback, useMemo } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Search, X, Archive, Users, Check } from "lucide-react";

export type RadarFilterState = {
  userIds: string[];
  cadences: string[];
  tagIds: string[];
  search: string;
  showArchived: boolean;
};

export const DEFAULT_CADENCES = ["daily", "weekly", "monthly", "quarterly"];

export const DEFAULT_FILTERS: RadarFilterState = {
  userIds: [],
  cadences: [...DEFAULT_CADENCES],
  tagIds: [],
  search: "",
  showArchived: false,
};

type AvailableFilters = {
  users: Array<{ id: string; name: string | null; avatarUrl: string | null }>;
  tags: Array<{ id: string; name: string; color: string | null }>;
  cadences: string[];
};

type Props = {
  filters: RadarFilterState;
  onFiltersChange: (f: RadarFilterState) => void;
  availableFilters: AvailableFilters;
  workspaceId: string;
};

export function RadarFilters({ filters, onFiltersChange, availableFilters }: Props) {
  const [searchInput, setSearchInput] = useState(filters.search);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setFilter = useCallback(
    (patch: Partial<RadarFilterState>) => {
      onFiltersChange({ ...filters, ...patch });
    },
    [filters, onFiltersChange],
  );

  const handleSearchChange = (value: string) => {
    setSearchInput(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setFilter({ search: value });
    }, 200);
  };

  const hasActiveFilters =
    filters.userIds.length > 0 ||
    filters.tagIds.length > 0 ||
    filters.search.length > 0 ||
    filters.showArchived;

  const usersById = useMemo(() => {
    const m = new Map<string, AvailableFilters["users"][number]>();
    for (const u of availableFilters.users) m.set(u.id, u);
    return m;
  }, [availableFilters.users]);

  const toggleUser = (id: string) => {
    const next = filters.userIds.includes(id)
      ? filters.userIds.filter((u) => u !== id)
      : [...filters.userIds, id];
    setFilter({ userIds: next });
  };

  const userPickerLabel =
    filters.userIds.length === 0
      ? "All users"
      : filters.userIds.length === 1
        ? usersById.get(filters.userIds[0]!)?.name ?? "1 user"
        : `${filters.userIds.length} users`;

  const clearAll = () => {
    setSearchInput("");
    onFiltersChange({ ...DEFAULT_FILTERS });
  };

  return (
    <div className="flex items-center gap-2">
      {/* Search */}
      <div className="relative flex-1 max-w-[220px]">
        <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
        <input
          type="text"
          placeholder="Search..."
          value={searchInput}
          onChange={(e) => handleSearchChange(e.target.value)}
          className="w-full pl-7 pr-6 py-1 text-xs bg-surface-2 border border-border rounded-md text-text placeholder:text-text-muted/60 focus:outline-none focus:border-accent"
        />
        {searchInput && (
          <button
            type="button"
            onClick={() => handleSearchChange("")}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
          >
            <X size={11} />
          </button>
        )}
      </div>

      {/* User picker — managers can review another teammate's work */}
      {availableFilters.users.length > 0 && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <button
              type="button"
              className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs rounded-md border transition-colors ${
                filters.userIds.length > 0
                  ? "bg-accent/10 text-accent border-accent/30"
                  : "text-text-muted border-border hover:text-text"
              }`}
              title="Filter by user(s) — owner or participant"
            >
              <Users size={11} />
              <span className="max-w-[140px] truncate">{userPickerLabel}</span>
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={4}
              className="w-64 max-h-72 overflow-y-auto bg-surface border border-border rounded-md shadow-lg z-50 py-1"
            >
              <div className="px-2 py-1.5 text-[10px] uppercase tracking-wide text-text-muted border-b border-border flex items-center justify-between">
                <span>Show work for</span>
                {filters.userIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilter({ userIds: [] })}
                    className="text-[10px] text-text-muted hover:text-text"
                  >
                    Clear
                  </button>
                )}
              </div>
              {availableFilters.users.map((u) => {
                const checked = filters.userIds.includes(u.id);
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => toggleUser(u.id)}
                    className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs hover:bg-surface-2 ${
                      checked ? "text-text" : "text-text-muted"
                    }`}
                  >
                    <span className="w-3 shrink-0">
                      {checked && <Check size={10} className="text-accent" />}
                    </span>
                    {u.avatarUrl ? (
                      <img
                        src={u.avatarUrl}
                        alt=""
                        className="w-5 h-5 rounded-full shrink-0"
                      />
                    ) : (
                      <span className="w-5 h-5 rounded-full bg-accent/20 text-accent flex items-center justify-center text-[10px] shrink-0">
                        {(u.name ?? "?").charAt(0).toUpperCase()}
                      </span>
                    )}
                    <span className="flex-1 truncate text-left">{u.name ?? "Unnamed user"}</span>
                  </button>
                );
              })}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      {/* Tag filter */}
      {availableFilters.tags.length > 0 && (
        <select
          value={filters.tagIds[0] ?? ""}
          onChange={(e) => setFilter({ tagIds: e.target.value ? [e.target.value] : [] })}
          className="px-2 py-1 text-xs bg-surface-2 border border-border rounded-md text-text outline-none focus:border-accent"
        >
          <option value="">All tags</option>
          {availableFilters.tags.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      )}

      {/* Show archived */}
      <button
        type="button"
        onClick={() => setFilter({ showArchived: !filters.showArchived })}
        className={`flex items-center gap-1 px-2 py-1 text-xs rounded-md border transition-colors ${
          filters.showArchived
            ? "bg-accent/10 text-accent border-accent/30"
            : "text-text-muted border-border hover:text-text"
        }`}
        title="Show archived"
      >
        <Archive size={11} />
      </button>

      {/* Clear */}
      {hasActiveFilters && (
        <button
          type="button"
          onClick={clearAll}
          className="text-[11px] text-text-muted hover:text-text transition-colors"
        >
          Clear
        </button>
      )}
    </div>
  );
}
