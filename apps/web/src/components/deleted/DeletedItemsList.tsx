"use client";

import { useState } from "react";
import {
  Trash2,
  RotateCcw,
  Search,
  FolderTree,
  CheckSquare,
  RefreshCw,
  BarChart3,
  Clock,
  FileText,
} from "lucide-react";
import type { DeletedItemDTO } from "@axon/shared-types";
import { personName } from "../../lib/person-name";
import { useRestoreItem } from "../../hooks/useDeletedItems";

const TYPE_ICONS: Record<string, typeof Trash2> = {
  task: CheckSquare,
  project: FolderTree,
  routine: RefreshCw,
  report: BarChart3,
  page: FileText,
  comment: Trash2,
  section: Trash2,
};

const TYPE_FILTERS = [
  { value: "", label: "All types" },
  { value: "task", label: "Tasks" },
  { value: "project", label: "Projects" },
  { value: "routine", label: "Routines" },
  { value: "report", label: "Reports" },
  { value: "page", label: "Pages" },
];

type Props = {
  items: DeletedItemDTO[];
  total: number;
  isLoading: boolean;
  showDeletedBy?: boolean;
  typeFilter: string;
  searchQuery: string;
  onTypeFilterChange: (type: string) => void;
  onSearchChange: (search: string) => void;
};

export function DeletedItemsList({
  items,
  total,
  isLoading,
  showDeletedBy = false,
  typeFilter,
  searchQuery,
  onTypeFilterChange,
  onSearchChange,
}: Props) {
  const restoreMutation = useRestoreItem();

  const handleRestore = (item: DeletedItemDTO) => {
    const entityType =
      item.entityType === "task" ? "Task" :
      item.entityType === "project" ? "Project" :
      item.entityType === "routine" ? "Routine" :
      item.entityType === "report" ? "Report" :
      item.entityType === "page" ? "Page" :
      item.entityType === "section" ? "Section" :
      item.entityType === "comment" ? "Comment" :
      item.entityType.charAt(0).toUpperCase() + item.entityType.slice(1);
    restoreMutation.mutate({ id: item.id, entityType });
  };

  return (
    <div>
      {/* Filters */}
      <div className="flex items-center gap-3 mb-4">
        <div className="relative flex-1 max-w-xs">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search deleted items…"
            className="w-full pl-7 pr-2 py-1.5 text-xs bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => onTypeFilterChange(e.target.value)}
          className="px-2 py-1.5 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
        >
          {TYPE_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
        <span className="text-xs text-text-muted">{total} item{total === 1 ? "" : "s"}</span>
      </div>

      {/* List */}
      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-12 bg-surface-2 rounded animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-lg">
          <Trash2 size={24} className="mx-auto mb-2 text-text-muted opacity-40" />
          <p className="text-sm text-text-muted">No deleted items</p>
        </div>
      ) : (
        <div className="border border-border rounded-lg overflow-hidden">
          <table className="w-full">
            <thead className="bg-surface-2 border-b border-border">
              <tr className="text-left text-[11px] uppercase tracking-wide text-text-muted">
                <th className="px-3 py-2 font-medium">Item</th>
                <th className="px-3 py-2 font-medium">Type</th>
                {showDeletedBy && <th className="px-3 py-2 font-medium">Deleted by</th>}
                <th className="px-3 py-2 font-medium">Deleted</th>
                <th className="px-3 py-2 font-medium text-center">Days left</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const Icon = TYPE_ICONS[item.entityType] ?? Trash2;
                return (
                  <tr key={`${item.entityType}-${item.id}`} className="border-b border-border/50 hover:bg-surface-2/30">
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <Icon size={14} className="text-text-muted shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm text-text truncate">{item.title}</div>
                          {item.parentInfo && (
                            <div className="text-[10px] text-text-muted truncate">
                              in {item.parentInfo.title}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="text-xs text-text-muted capitalize">{item.entityType}</span>
                    </td>
                    {showDeletedBy && (
                      <td className="px-3 py-2.5 text-xs text-text-muted">
                        {item.deletedBy ? personName(item.deletedBy) : "—"}
                      </td>
                    )}
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-1 text-xs text-text-muted">
                        <Clock size={10} />
                        {new Date(item.deletedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <span className={`text-xs tabular-nums font-medium ${
                        item.daysUntilPurge <= 7 ? "text-danger" :
                        item.daysUntilPurge <= 30 ? "text-warning" :
                        "text-text-muted"
                      }`}>
                        {item.daysUntilPurge}d
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {item.mayRestore && <button
                        onClick={() => handleRestore(item)}
                        disabled={restoreMutation.isPending}
                        className="flex items-center gap-1 px-2 py-1 text-xs text-accent hover:bg-accent/10 rounded transition-colors disabled:opacity-50"
                      >
                        <RotateCcw size={10} />
                        Restore
                      </button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
