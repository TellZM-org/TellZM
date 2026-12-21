"use client";

import { ArrowDownUp } from "lucide-react";
import { useAllWorkStore } from "../../stores/all-work.store";

const SORT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "updatedAt", label: "Last updated" },
  { value: "title", label: "Title" },
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "dueDate", label: "Due date" },
  { value: "assigneeName", label: "Assignee" },
  { value: "projectName", label: "Project" },
];

export function AllWorkSortMenu() {
  const { sort, setSort } = useAllWorkStore();

  return (
    <div className="flex items-center gap-1">
      <ArrowDownUp size={11} className="text-text-muted" />
      <select
        value={sort.field}
        onChange={(e) =>
          setSort({ ...sort, field: e.target.value as typeof sort.field })
        }
        className="px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
      >
        {SORT_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <button
        onClick={() => setSort({ ...sort, direction: sort.direction === "asc" ? "desc" : "asc" })}
        className="px-2 py-1 text-xs text-text-muted hover:text-text border border-border rounded uppercase"
        title={sort.direction === "asc" ? "Ascending" : "Descending"}
      >
        {sort.direction === "asc" ? "Asc" : "Desc"}
      </button>
    </div>
  );
}
