"use client";

// 058 US 3 — quick-filter popover anchored to a column header.
// Adds (or removes) `FilterLeaf` rows on the view's saved filter via a callback.
import { useEffect, useRef, useState } from "react";
import { Filter, Trash2, X } from "lucide-react";
import type { BaseField, FilterLeaf, FilterOp, FilterValue } from "@axon/shared-types";
import { FilterValueInput, hasFilterValue } from "./FilterValueInput";

const OPS_BY_TYPE: Record<string, FilterOp[]> = {
  text: ["contains", "equals", "starts_with", "is_empty"],
  long_text: ["contains", "equals", "is_empty"],
  rich_text: ["contains", "is_empty"],
  url: ["contains", "equals", "is_empty"],
  email: ["contains", "equals", "is_empty"],
  number: ["eq", "neq", "lt", "lte", "gt", "gte", "is_empty"],
  date: ["on", "before", "after", "is_empty"],
  datetime: ["on", "before", "after", "is_empty"],
  checkbox: ["is_true", "is_false"],
  select: ["is", "is_not", "is_empty"],
  multi_select: ["contains_any", "is_empty"],
  user: ["is", "is_not", "is_empty"],
  relation: ["is_empty"],
  attachment: ["is_empty"],
  checklist: ["is_empty"],
};

const OP_LABEL: Record<FilterOp, string> = {
  equals: "equals",
  contains: "contains",
  starts_with: "starts with",
  is_empty: "is empty",
  eq: "=",
  neq: "≠",
  lt: "<",
  lte: "≤",
  gt: ">",
  gte: "≥",
  on: "on",
  before: "before",
  after: "after",
  in_range: "in range",
  is: "is",
  is_not: "is not",
  is_any_of: "is any of",
  is_none_of: "is none of",
  contains_any: "contains any",
  contains_all: "contains all",
  is_true: "is true",
  is_false: "is false",
};

function takesValue(op: FilterOp): boolean {
  return op !== "is_empty" && op !== "is_true" && op !== "is_false";
}

type Props = {
  field: BaseField;
  workspaceId?: string;
  /** Existing filter leaves currently active on this fieldId (for the filled-funnel state). */
  existingLeaves: FilterLeaf[];
  onApply: (leaf: FilterLeaf) => void;
  onClear: () => void;
};

export function ColumnHeaderQuickFilter({ field, workspaceId, existingLeaves, onApply, onClear }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const ops = OPS_BY_TYPE[field.type] ?? ["is_empty"];
  const [op, setOp] = useState<FilterOp>(ops[0] ?? "equals");
  const [value, setValue] = useState<FilterValue>(null);
  const hasFilter = existingLeaves.length > 0;

  // Click-outside to close.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const incomplete = takesValue(op) && !hasFilterValue(value);
  const apply = () => {
    if (incomplete) return;
    onApply({ fieldId: field.id, op, value: takesValue(op) ? value : null });
    setOpen(false);
    setValue(null);
  };

  return (
    <div className="relative inline-flex" ref={ref}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`p-1 rounded transition-colors ${
          hasFilter
            ? "text-accent opacity-100"
            : "text-text-muted opacity-0 group-hover:opacity-100 hover:text-text"
        }`}
        title={hasFilter ? `Filtered (${existingLeaves.length}) — click to manage` : "Filter this column"}
      >
        <Filter size={11} className={hasFilter ? "fill-accent/30" : ""} />
      </button>
      {open && (
        <div
          className="absolute top-full right-0 mt-1 z-30 w-64 bg-surface border border-border rounded-md shadow-lg p-2 space-y-2"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-[10px] uppercase tracking-wide text-text-muted font-semibold flex items-center justify-between">
            <span>Filter “{field.name}”</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-text-muted hover:text-text"
            >
              <X size={11} />
            </button>
          </div>
          {hasFilter && (
            <div className="border border-warning/30 bg-warning/10 rounded p-1.5 text-[10px] text-warning flex items-center justify-between">
              <span>{existingLeaves.length} filter{existingLeaves.length === 1 ? "" : "s"} active on this column</span>
              <button
                type="button"
                onClick={() => {
                  onClear();
                  setOpen(false);
                }}
                className="inline-flex items-center gap-1 hover:underline"
              >
                <Trash2 size={10} /> Remove all
              </button>
            </div>
          )}
          <div className="flex items-center gap-1">
            <select
              value={op}
              onChange={(e) => {
                setOp(e.target.value as FilterOp);
                setValue(null);
              }}
              className="flex-1 px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
            >
              {ops.map((o) => (
                <option key={o} value={o}>
                  {OP_LABEL[o] ?? o}
                </option>
              ))}
            </select>
          </div>
          {takesValue(op) && (
            <div
              onKeyDown={(e) => {
                if (e.key === "Enter") apply();
                if (e.key === "Escape") setOpen(false);
              }}
            >
              <FilterValueInput field={field} op={op} value={value} workspaceId={workspaceId} onChange={setValue} />
            </div>
          )}
          <button
            type="button"
            onClick={apply}
            disabled={incomplete}
            className="w-full px-2 py-1 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
          >
            Apply filter
          </button>
        </div>
      )}
    </div>
  );
}
