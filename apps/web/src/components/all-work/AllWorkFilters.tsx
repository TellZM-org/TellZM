"use client";

import { Search, X } from "lucide-react";
import { useAllWorkStore } from "../../stores/all-work.store";

const STATUS_OPTIONS = ["todo", "in_progress", "in_review", "done"];
const PRIORITY_OPTIONS = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"];

export function AllWorkFilters() {
  const { filters, setFilter } = useAllWorkStore();

  const activeCount = [
    filters.status?.length,
    filters.priority?.length,
    filters.assigneeIds?.length,
    filters.search ? 1 : 0,
    !filters.showProcessTemplates ? 1 : 0,
  ].reduce<number>((s, n) => s + (n ?? 0), 0);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Search */}
      <div className="relative">
        <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
        <input
          value={filters.search ?? ""}
          onChange={(e) => setFilter("search", e.target.value || undefined)}
          placeholder="Search tasks…"
          className="pl-7 pr-2 py-1 text-xs bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent w-40"
        />
        {filters.search && (
          <button
            onClick={() => setFilter("search", undefined)}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text"
          >
            <X size={10} />
          </button>
        )}
      </div>

      {/* Status */}
      <select
        value={filters.status?.[0] ?? ""}
        onChange={(e) => setFilter("status", e.target.value ? [e.target.value] : undefined)}
        className="px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
      >
        <option value="">Any status</option>
        {STATUS_OPTIONS.map((s) => (
          <option key={s} value={s}>{s.replace("_", " ")}</option>
        ))}
      </select>

      {/* Priority */}
      <select
        value={filters.priority?.[0] ?? ""}
        onChange={(e) => setFilter("priority", e.target.value ? [e.target.value] : undefined)}
        className="px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
      >
        <option value="">Any priority</option>
        {PRIORITY_OPTIONS.map((p) => (
          <option key={p} value={p}>{p}</option>
        ))}
      </select>

      {/* Process templates toggle */}
      <button
        onClick={() => setFilter("showProcessTemplates", !filters.showProcessTemplates)}
        className={`px-2 py-1 text-xs rounded border ${
          filters.showProcessTemplates
            ? "border-border text-text-muted hover:text-text"
            : "border-accent text-accent bg-accent/10"
        }`}
      >
        {filters.showProcessTemplates ? "Processes shown" : "Processes hidden"}
      </button>

      {activeCount > 0 && (
        <span className="text-[10px] text-text-muted">
          {activeCount} filter{activeCount === 1 ? "" : "s"} active
        </span>
      )}
    </div>
  );
}
