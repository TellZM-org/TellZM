"use client";

import { useState, useMemo, useCallback } from "react";
import { csvCell } from "@axon/shared-types";
import { ChevronUp, ChevronDown, Download } from "lucide-react";

type Column = { key: string; label: string; aggregation: string };
type GroupColumn = { key: string; label: string };

type PivotTableWidgetProps = {
  columns: Column[];
  groupColumns: GroupColumn[];
  rows: Array<Record<string, unknown>>;
  totals?: Record<string, number>;
};

function toCsv(
  allCols: Array<{ key: string; label: string }>,
  rows: Array<Record<string, unknown>>,
  totals?: Record<string, number>,
): string {
  const header = allCols.map((c) => csvCell(c.label)).join(",");
  const body = rows
    .map((row) =>
      allCols.map((c) => csvCell(row[c.key])).join(","),
    )
    .join("\n");
  let csv = `${header}\n${body}`;
  if (totals) {
    const totalsRow = allCols
      .map((c) => (totals[c.key] != null ? String(totals[c.key]) : ""))
      .join(",");
    csv += `\nTotals,${totalsRow.split(",").slice(1).join(",")}`;
  }
  return csv;
}

export function PivotTableWidget({ columns, groupColumns, rows, totals }: PivotTableWidgetProps) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const allCols = useMemo(
    () => [...groupColumns.map((g) => ({ ...g })), ...columns.map((c) => ({ ...c }))],
    [groupColumns, columns],
  );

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

  const handleDownload = useCallback(() => {
    const csv = toCsv(allCols, sorted, totals);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pivot-data.csv";
    a.click();
    URL.revokeObjectURL(url);
  }, [allCols, sorted, totals]);

  if (rows.length === 0) {
    return (
      <div className="h-[200px] flex items-center justify-center text-xs text-text-muted">
        No rows to display.
      </div>
    );
  }

  return (
    <div className="border border-border rounded-lg bg-surface">
      <div className="flex items-center justify-end px-3 py-2 border-b border-border">
        <button
          onClick={handleDownload}
          className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-text transition-colors"
        >
          <Download size={12} />
          Download CSV
        </button>
      </div>
      <div className="overflow-auto max-h-[400px]">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-surface-2 z-10">
            <tr>
              {allCols.map((col) => (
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
                {allCols.map((col) => (
                  <td key={col.key} className="px-3 py-2 text-text tabular-nums">
                    {row[col.key] != null ? String(row[col.key]) : "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {totals && (
            <tfoot className="sticky bottom-0 bg-surface-2">
              <tr className="border-t border-border">
                {allCols.map((col, i) => (
                  <td
                    key={col.key}
                    className="px-3 py-2 text-xs font-semibold text-text tabular-nums"
                  >
                    {i === 0 && totals[col.key] == null
                      ? "Totals"
                      : totals[col.key] != null
                        ? String(totals[col.key])
                        : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
