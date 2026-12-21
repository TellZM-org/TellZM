"use client";

import { ArrowDownUp } from "lucide-react";
import { useTeams } from "../../hooks/useTeams";
import { useProcessStore } from "../../stores/process.store";

const CADENCE_LABELS: Record<string, string> = {
  AD_HOC: "Ad-hoc",
  DAILY: "Daily",
  WEEKLY: "Weekly",
  MONTHLY: "Monthly",
  EVENT_TRIGGERED: "Event-triggered",
  FIXED_TURNAROUND: "Fixed turnaround",
};

export function ProcessLibraryFilters({ workspaceId }: { workspaceId: string }) {
  const { filters, setFilter } = useProcessStore();
  const { data: teams } = useTeams(workspaceId);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Active / Archived */}
      <div className="flex items-center gap-1">
        <button
          onClick={() => setFilter("archived", false)}
          className={`px-3 py-1 text-xs rounded-full border ${
            !filters.archived
              ? "border-accent text-accent bg-accent/10"
              : "border-border text-text-muted hover:text-text"
          }`}
        >
          Active
        </button>
        <button
          onClick={() => setFilter("archived", true)}
          className={`px-3 py-1 text-xs rounded-full border ${
            filters.archived
              ? "border-accent text-accent bg-accent/10"
              : "border-border text-text-muted hover:text-text"
          }`}
        >
          Archived
        </button>
      </div>

      <div className="h-4 w-px bg-border mx-1" />

      {/* Team filter */}
      <select
        value={filters.teamId ?? ""}
        onChange={(e) => setFilter("teamId", e.target.value || null)}
        className="px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
      >
        <option value="">All teams</option>
        {teams?.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>

      {/* Cadence filter */}
      <select
        value={filters.cadence ?? ""}
        onChange={(e) => setFilter("cadence", e.target.value || null)}
        className="px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
      >
        <option value="">Any cadence</option>
        {Object.entries(CADENCE_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>

      <div className="h-4 w-px bg-border mx-1" />

      {/* Sort */}
      <div className="flex items-center gap-1">
        <ArrowDownUp size={11} className="text-text-muted" />
        <select
          value={filters.sort}
          onChange={(e) => setFilter("sort", e.target.value as "name" | "updatedAt" | "createdAt")}
          className="px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
        >
          <option value="updatedAt">Last updated</option>
          <option value="createdAt">Created</option>
          <option value="name">Name</option>
        </select>
        <button
          onClick={() => setFilter("order", filters.order === "asc" ? "desc" : "asc")}
          className="px-2 py-1 text-xs text-text-muted hover:text-text border border-border rounded uppercase"
          title={filters.order === "asc" ? "Ascending" : "Descending"}
        >
          {filters.order === "asc" ? "Asc" : "Desc"}
        </button>
      </div>
    </div>
  );
}
