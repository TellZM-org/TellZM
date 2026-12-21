"use client";

/**
 * Excel-style pivot view for a custom data table with multi-dimensional rows
 * and columns. The user picks one or more row dimensions (rowFieldIds), an
 * optional list of column dimensions (columnFieldIds), a value field, and an
 * aggregator. The component groups records by the tuple of (row-dims,
 * col-dims) and renders the aggregated values as a matrix with hierarchical
 * row labels and column headers (Excel-like row/colspan grouping).
 *
 * All aggregation happens client-side over the records prop so the view stays
 * in lock-step with whatever filter/sort/search produced that slice. Records
 * are sorted lexicographically by their dimension tuples before grouping.
 */
import { useMemo } from "react";
import type { BaseField, BaseView, ProjectedRecord, FieldValue } from "@axon/shared-types";
import { formatFieldDisplayText, type FieldDisplayContext } from "@axon/shared-types";
import { format, parseISO } from "date-fns";

type Props = {
  view: BaseView;
  fields: BaseField[];
  records: ProjectedRecord[];
  labels?: FieldDisplayContext;
};

type PivotConfig = {
  type: "pivot";
  rowFieldIds: string[];
  columnFieldIds?: string[];
  valueFieldId?: string;
  aggregator: "count" | "sum" | "avg" | "min" | "max";
  dateBucket?: "day" | "week" | "month";
  showRowTotals?: boolean;
  showColumnTotals?: boolean;
};

/** Pivot views shipped first with single-dim `rowFieldId` / `columnFieldId`
 *  string fields, then migrated to the array shape. Read both so views
 *  created on the older build keep rendering. */
function normalizePivotConfig(raw: unknown): PivotConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r["type"] !== "pivot") return null;
  const rowFieldIds = Array.isArray(r["rowFieldIds"])
    ? (r["rowFieldIds"] as string[])
    : typeof r["rowFieldId"] === "string" && r["rowFieldId"]
      ? [r["rowFieldId"] as string]
      : [];
  const columnFieldIds = Array.isArray(r["columnFieldIds"])
    ? (r["columnFieldIds"] as string[])
    : typeof r["columnFieldId"] === "string" && r["columnFieldId"]
      ? [r["columnFieldId"] as string]
      : [];
  const aggregator =
    r["aggregator"] === "sum" || r["aggregator"] === "avg" ||
    r["aggregator"] === "min" || r["aggregator"] === "max"
      ? (r["aggregator"] as PivotConfig["aggregator"])
      : "count";
  return {
    type: "pivot",
    rowFieldIds,
    columnFieldIds,
    aggregator,
    ...(typeof r["valueFieldId"] === "string" ? { valueFieldId: r["valueFieldId"] as string } : {}),
    ...(r["dateBucket"] === "day" || r["dateBucket"] === "week" || r["dateBucket"] === "month"
      ? { dateBucket: r["dateBucket"] as "day" | "week" | "month" }
      : {}),
    showRowTotals: r["showRowTotals"] !== false,
    showColumnTotals: r["showColumnTotals"] !== false,
  };
}

const EMPTY_CELL = "—";
const TOTAL_LABEL = "Total";

function bucketDate(iso: string, bucket: "day" | "week" | "month"): string {
  // A day without a time is that day here too.
  const d = parseISO(iso);
  if (Number.isNaN(d.getTime())) return iso;
  if (bucket === "day") return format(d, "yyyy-MM-dd");
  if (bucket === "month") return format(d, "yyyy-MM");
  const tmp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function bucketValue(
  raw: FieldValue,
  field: BaseField | undefined,
  dateBucket: "day" | "week" | "month",
  labels?: FieldDisplayContext,
): string {
  if (raw === null || raw === undefined || raw === "") return "∅";
  if (field && (field.type === "date" || field.type === "datetime") && typeof raw === "string") {
    return bucketDate(field.type === "date" ? raw.slice(0, 10) : raw, dateBucket);
  }
  if (field) {
    const label = formatFieldDisplayText(raw, field, labels);
    return label === "" ? "∅" : label;
  }
  if (Array.isArray(raw)) return raw.length === 0 ? "∅" : raw.join(", ");
  if (typeof raw === "object") return JSON.stringify(raw);
  return String(raw);
}

function aggregate(values: number[], agg: PivotConfig["aggregator"]): number | null {
  if (agg === "count") return values.length;
  if (values.length === 0) return null;
  if (agg === "sum") return values.reduce((a, b) => a + b, 0);
  if (agg === "avg") return values.reduce((a, b) => a + b, 0) / values.length;
  if (agg === "min") return Math.min(...values);
  if (agg === "max") return Math.max(...values);
  return null;
}

function formatNum(n: number | null): string {
  if (n === null) return EMPTY_CELL;
  return Number.isInteger(n) ? n.toString() : n.toFixed(2);
}

// Use a separator unlikely to appear in real data so combined keys can be
// round-tripped to arrays without quoting.
const SEP = "\x1f";
const keyOf = (parts: string[]): string => parts.join(SEP);
const partsOf = (key: string): string[] => key.split(SEP);

/** Lexicographic compare on tuple arrays — first differing element wins. */
function cmpTuple(a: string[], b: string[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return a.length - b.length;
}

/**
 * Walk an ordered list of tuples and emit one "span" per consecutive run of
 * tuples sharing the same prefix at `level`. Used to compute colspan for the
 * column header rows and rowspan for the row label columns.
 */
function spansAtLevel(combos: string[][], level: number): Array<{ label: string; count: number; startIdx: number }> {
  const out: Array<{ label: string; count: number; startIdx: number }> = [];
  let i = 0;
  while (i < combos.length) {
    const label = combos[i]![level] ?? "";
    let j = i + 1;
    while (j < combos.length) {
      // Match if every prefix slot [0..level] is identical.
      let same = true;
      for (let k = 0; k <= level; k++) {
        if (combos[j]![k] !== combos[i]![k]) { same = false; break; }
      }
      if (!same) break;
      j++;
    }
    out.push({ label, count: j - i, startIdx: i });
    i = j;
  }
  return out;
}

export function PivotView({ view, fields, records, labels }: Props) {
  const cfg = useMemo(
    () => (view.type === "pivot" ? normalizePivotConfig(view.config.typeConfig) : null),
    [view],
  );

  const fieldMap = useMemo(() => Object.fromEntries(fields.map((f) => [f.id, f])), [fields]);
  const dateBucket = cfg?.dateBucket ?? "month";

  const result = useMemo(() => {
    if (!cfg) return null;
    const rowDims = cfg.rowFieldIds.map((id) => fieldMap[id]).filter(Boolean) as BaseField[];
    if (rowDims.length === 0) return null;
    const colDims = (cfg.columnFieldIds ?? [])
      .map((id) => fieldMap[id])
      .filter(Boolean) as BaseField[];
    const valueField = cfg.valueFieldId ? fieldMap[cfg.valueFieldId] : null;

    // cells: rowKey → colKey → numeric samples (count/agg later)
    const cells = new Map<string, Map<string, number[]>>();
    const rowKeySet = new Set<string>();
    const colKeySet = new Set<string>();

    for (const r of records) {
      const rowParts = rowDims.map((f) => bucketValue(r.values[f.id] ?? null, f, dateBucket, labels));
      const colParts = colDims.length === 0
        ? ["value"]
        : colDims.map((f) => bucketValue(r.values[f.id] ?? null, f, dateBucket, labels));
      const rowKey = keyOf(rowParts);
      const colKey = keyOf(colParts);
      rowKeySet.add(rowKey);
      colKeySet.add(colKey);

      let n: number | null = null;
      if (cfg.aggregator === "count") n = 1;
      else if (valueField) {
        const raw = r.values[valueField.id] ?? null;
        if (typeof raw === "number" && Number.isFinite(raw)) n = raw;
        else if (typeof raw === "string" && raw !== "" && !Number.isNaN(Number(raw))) n = Number(raw);
      }
      if (n === null) continue;

      if (!cells.has(rowKey)) cells.set(rowKey, new Map());
      const inner = cells.get(rowKey)!;
      if (!inner.has(colKey)) inner.set(colKey, []);
      inner.get(colKey)!.push(n);
    }

    const rowKeys = Array.from(rowKeySet).map(partsOf).sort(cmpTuple);
    const colKeys = Array.from(colKeySet).map(partsOf).sort(cmpTuple);

    return { rowDims, colDims, rowKeys, colKeys, cells };
  }, [cfg, fieldMap, records, dateBucket]);

  if (!cfg) {
    return (
      <div className="border border-dashed border-border rounded-xl p-12 text-center text-sm text-text-muted">
        Pivot view config is invalid.
      </div>
    );
  }

  if (!result) {
    return (
      <div className="border border-dashed border-border rounded-xl p-12 text-center text-sm text-text-muted">
        Pick at least one row dimension in view settings to render this pivot.
      </div>
    );
  }

  const { rowDims, colDims, rowKeys, colKeys, cells } = result;

  const cellNumber = (rowParts: string[], colParts: string[]): number | null => {
    const v = cells.get(keyOf(rowParts))?.get(keyOf(colParts));
    if (!v) return cfg.aggregator === "count" ? 0 : null;
    return aggregate(v, cfg.aggregator);
  };

  const colTotal = (colParts: string[]): number | null => {
    const all: number[] = [];
    const ck = keyOf(colParts);
    for (const rp of rowKeys) {
      const v = cells.get(keyOf(rp))?.get(ck);
      if (v) all.push(...v);
    }
    return aggregate(all, cfg.aggregator);
  };

  const rowTotal = (rowParts: string[]): number | null => {
    const all: number[] = [];
    const row = cells.get(keyOf(rowParts));
    if (row) for (const v of row.values()) all.push(...v);
    return aggregate(all, cfg.aggregator);
  };

  const grandTotal = (): number | null => {
    const all: number[] = [];
    for (const r of cells.values()) for (const v of r.values()) all.push(...v);
    return aggregate(all, cfg.aggregator);
  };

  // Per-row-dim rowspan map: rowSpans[level][rowIdx] = how many rows to span,
  // or 0 if this cell is hidden because the cell above already spans here.
  const rowSpans: number[][] = rowDims.map((_, level) => {
    const arr = new Array(rowKeys.length).fill(0);
    const spans = spansAtLevel(rowKeys, level);
    for (const s of spans) arr[s.startIdx] = s.count;
    return arr;
  });

  // Number of column header rows = number of column dimensions (≥ 1; uses
  // valueField name or "Value" placeholder when there are zero col dims).
  const headerRowCount = Math.max(colDims.length, 1);
  // For each header level, list of {label, colspan}.
  const headerRows: Array<Array<{ label: string; colspan: number }>> = [];
  for (let level = 0; level < headerRowCount; level++) {
    if (colDims.length === 0) {
      headerRows.push([{ label: cfg.valueFieldId ? fieldMap[cfg.valueFieldId]?.name ?? "Value" : "Value", colspan: 1 }]);
    } else {
      headerRows.push(spansAtLevel(colKeys, level).map((s) => ({ label: s.label, colspan: s.count })));
    }
  }

  return (
    <div className="border border-border rounded-xl overflow-auto bg-surface">
      <table className="min-w-full text-xs border-separate" style={{ borderSpacing: 0 }}>
        <thead className="bg-surface-2 sticky top-0">
          {headerRows.map((row, level) => (
            <tr key={`hr-${level}`}>
              {/* Row-dim header labels appear in the topmost header row only,
                  spanning every header row vertically. */}
              {level === 0 && rowDims.map((rd) => (
                <th
                  key={`rd-${rd.id}`}
                  rowSpan={headerRowCount}
                  className="px-3 py-2 text-left font-medium text-text-muted border-r border-b border-border bg-surface-2 sticky left-0 z-10"
                >
                  {rd.name}
                </th>
              ))}
              {row.map((cell, i) => (
                <th
                  key={`h-${level}-${i}`}
                  colSpan={cell.colspan}
                  className="px-3 py-2 text-right font-medium text-text border-r border-b border-border whitespace-nowrap"
                >
                  {cell.label}
                </th>
              ))}
              {level === 0 && cfg.showRowTotals && (
                <th
                  rowSpan={headerRowCount}
                  className="px-3 py-2 text-right font-semibold text-text border-l border-r border-b border-border bg-surface-2"
                >
                  {TOTAL_LABEL}
                </th>
              )}
            </tr>
          ))}
        </thead>
        <tbody>
          {rowKeys.map((rp, ri) => (
            <tr key={`r-${ri}`} className="hover:bg-surface-2/30">
              {rowDims.map((_, level) => {
                const span = rowSpans[level]![ri];
                if (span === 0) return null;
                return (
                  <th
                    key={`rl-${ri}-${level}`}
                    rowSpan={span}
                    className="px-3 py-2 text-left font-medium text-text-muted border-r border-t border-border whitespace-nowrap align-top bg-surface sticky left-0 z-[5]"
                  >
                    {rp[level]}
                  </th>
                );
              })}
              {colKeys.map((cp, ci) => (
                <td
                  key={`c-${ri}-${ci}`}
                  className="px-3 py-2 text-right tabular-nums text-text border-r border-t border-border"
                >
                  {formatNum(cellNumber(rp, cp))}
                </td>
              ))}
              {cfg.showRowTotals && (
                <td className="px-3 py-2 text-right tabular-nums font-semibold text-text border-l border-r border-t border-border bg-surface-2/40">
                  {formatNum(rowTotal(rp))}
                </td>
              )}
            </tr>
          ))}
          {cfg.showColumnTotals && (
            <tr className="bg-surface-2/60">
              <th
                colSpan={rowDims.length}
                className="px-3 py-2 text-left font-semibold text-text border-r border-t-2 border-border"
              >
                {TOTAL_LABEL}
              </th>
              {colKeys.map((cp, ci) => (
                <td
                  key={`ct-${ci}`}
                  className="px-3 py-2 text-right tabular-nums font-semibold text-text border-r border-t-2 border-border"
                >
                  {formatNum(colTotal(cp))}
                </td>
              ))}
              {cfg.showRowTotals && (
                <td className="px-3 py-2 text-right tabular-nums font-bold text-accent border-l border-r border-t-2 border-border">
                  {formatNum(grandTotal())}
                </td>
              )}
            </tr>
          )}
        </tbody>
      </table>
      {rowKeys.length === 0 && (
        <div className="px-4 py-8 text-center text-sm text-text-muted">
          No records to pivot.
        </div>
      )}
    </div>
  );
}
