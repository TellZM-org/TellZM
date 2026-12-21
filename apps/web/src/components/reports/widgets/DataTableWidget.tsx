"use client";

import { useState, useMemo } from "react";
import { ChevronUp, ChevronDown } from "lucide-react";

type Column = { key: string; label: string };

type DataTableWidgetProps = {
  columns: Column[];
  rows: Array<Record<string, unknown>>;
};

export function DataTableWidget({ columns, rows }: DataTableWidgetProps) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const handleSort = (key: string) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const sorted = useMemo(() => {
    if (!sortKey) return rows;
    return [...rows].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") {
        return sortAsc ? av - bv : bv - av;
      }
      const cmp = String(av).localeCompare(String(bv));
      return sortAsc ? cmp : -cmp;
    });
  }, [rows, sortKey, sortAsc]);

  if (rows.length === 0) {
    return (
      <div className="h-[200px] flex items-center justify-center text-xs text-text-muted">
        No rows to display.
      </div>
    );
  }

  return (
    <div className="border border-border rounded-lg bg-surface overflow-auto max-h-[400px]">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-surface-2 z-10">
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                onClick={() => handleSort(col.key)}
                className="text-left px-3 py-2 text-xs font-medium text-text-muted uppercase tracking-wide border-b border-border cursor-pointer select-none hover:text-text transition-colors"
              >
                <span className="inline-flex items-center gap-1">
                  {col.label}
                  {sortKey === col.key &&
                    (sortAsc ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, ri) => (
            <tr
              key={ri}
              className="border-b border-border last:border-b-0 hover:bg-bg/50 transition-colors"
            >
              {columns.map((col) => (
                <td key={col.key} className="px-3 py-2 text-text tabular-nums">
                  {row[col.key] != null ? String(row[col.key]) : "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
