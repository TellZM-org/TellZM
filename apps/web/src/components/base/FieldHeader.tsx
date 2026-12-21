"use client";

import { useEffect, useRef, useState } from "react";
import {
  ChevronDown, Trash2, Lock, Type, Hash, Calendar, CheckSquare, List, ListChecks, Link2, Mail,
  ArrowUp, ArrowDown, ArrowDownUp, EyeOff, WrapText, Pencil, Sigma,
} from "lucide-react";
import type { BaseField, FieldType, FilterLeaf, SortDirection } from "@axon/shared-types";
import { ColumnHeaderQuickFilter } from "./ColumnHeaderQuickFilter";

const TYPE_ICONS: Record<FieldType, typeof Type> = {
  text: Type,
  long_text: Type,
  number: Hash,
  date: Calendar,
  datetime: Calendar,
  checkbox: CheckSquare,
  select: List,
  multi_select: ListChecks,
  user: Type,
  attachment: Type,
  relation: Type,
  checklist: ListChecks,
  url: Link2,
  email: Mail,
  rich_text: Type,
  formula: Sigma,
};

type Props = {
  field: BaseField;
  onRename: (name: string) => void;
  onDelete: () => void;
  /** 058 US 3 — existing filter leaves on this fieldId (for filled funnel state). */
  filterLeaves?: FilterLeaf[];
  workspaceId?: string;
  onAddFilter?: (leaf: FilterLeaf) => void;
  onClearFilter?: () => void;
  /** Current sort direction for this column (null = not sorted). */
  sortDirection?: SortDirection | null;
  /** Set sort for this column ("asc" | "desc" | null to clear). */
  onSetSort?: (direction: SortDirection | null) => void;
  /** Hide this column from the view (removes from visibleFieldIds). */
  onHide?: () => void;
  /** Toggle view-level wrapCells (affects every column in this view). */
  onToggleWrap?: () => void;
  /** Current wrapCells state to show check-mark in menu. */
  wrapEnabled?: boolean;
  /** Edit inline select / multi-select choices (column menu). */
  onEditOptions?: () => void;
};

export function FieldHeader({
  field,
  onRename,
  onDelete,
  filterLeaves,
  workspaceId,
  onAddFilter,
  onClearFilter,
  sortDirection,
  onSetSort,
  onHide,
  onToggleWrap,
  wrapEnabled,
  onEditOptions,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(field.name);
  // A type this screen does not know (older or imported data) shows as text, never breaks the table.
  const Icon = TYPE_ICONS[field.type] ?? TYPE_ICONS.text;
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close on outside click.
  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen]);

  const isSystemField = Boolean(field.isSystem);

  return (
    <div className="group relative flex items-start gap-1.5 px-3 py-2 text-xs font-medium text-text-muted uppercase tracking-wider border-r border-border bg-surface-2 min-w-0">
      {isSystemField ? <Lock size={12} className="mt-0.5 text-text-muted/60 flex-shrink-0" /> : <Icon size={12} className="mt-0.5 flex-shrink-0" />}
      {editing && !isSystemField ? (
        <input
          type="text"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            setEditing(false);
            if (draft.trim() && draft !== field.name) onRename(draft.trim());
            else setDraft(field.name);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setDraft(field.name);
              setEditing(false);
            }
          }}
          className="flex-1 bg-transparent outline-none border border-accent px-1 text-text"
        />
      ) : (
        <button
          type="button"
          onClick={() => !isSystemField && setEditing(true)}
          className={`flex-1 text-left whitespace-normal break-words leading-tight ${isSystemField ? "cursor-default" : "hover:text-text"}`}
        >
          {field.name}
        </button>
      )}
      {sortDirection === "asc" && <ArrowUp size={11} className="text-accent flex-shrink-0 mt-0.5" />}
      {sortDirection === "desc" && <ArrowDown size={11} className="text-accent flex-shrink-0 mt-0.5" />}
      {isSystemField && (
        <span className="text-[9px] px-1 py-0.5 rounded bg-surface/60 text-text-muted/70 uppercase tracking-widest flex-shrink-0">
          System
        </span>
      )}
      {onAddFilter && (
        <ColumnHeaderQuickFilter
          field={field}
          workspaceId={workspaceId}
          existingLeaves={filterLeaves ?? []}
          onApply={onAddFilter}
          onClear={() => onClearFilter?.()}
        />
      )}
      <button
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-text flex-shrink-0 mt-0.5"
        aria-label="Column actions"
      >
        <ChevronDown size={12} />
      </button>
      {menuOpen && (
        <div
          ref={menuRef}
          className="absolute right-0 top-full mt-1 z-20 bg-surface border border-border rounded-md shadow-lg min-w-[200px] py-1"
        >
          {!isSystemField && (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setEditing(true);
              }}
              className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-2 flex items-center gap-2"
            >
              <Pencil size={12} /> Rename field
            </button>
          )}
          {onSetSort && (
            <>
              <button
                type="button"
                onClick={() => { setMenuOpen(false); onSetSort("asc"); }}
                className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-2 flex items-center gap-2"
              >
                <ArrowUp size={12} /> Sort A → Z
                {sortDirection === "asc" && <span className="ml-auto text-accent">✓</span>}
              </button>
              <button
                type="button"
                onClick={() => { setMenuOpen(false); onSetSort("desc"); }}
                className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-2 flex items-center gap-2"
              >
                <ArrowDown size={12} /> Sort Z → A
                {sortDirection === "desc" && <span className="ml-auto text-accent">✓</span>}
              </button>
              {sortDirection && (
                <button
                  type="button"
                  onClick={() => { setMenuOpen(false); onSetSort(null); }}
                  className="w-full text-left px-3 py-1.5 text-xs text-text-muted hover:bg-surface-2 flex items-center gap-2"
                >
                  <ArrowDownUp size={12} /> Clear sort
                </button>
              )}
            </>
          )}
          {onToggleWrap && (
            <button
              type="button"
              onClick={() => { setMenuOpen(false); onToggleWrap(); }}
              className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-2 flex items-center gap-2"
            >
              <WrapText size={12} /> Wrap cells in view
              {wrapEnabled && <span className="ml-auto text-accent">✓</span>}
            </button>
          )}
          {onHide && (
            <button
              type="button"
              onClick={() => { setMenuOpen(false); onHide(); }}
              className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-2 flex items-center gap-2"
            >
              <EyeOff size={12} /> Hide field in view
            </button>
          )}
          {onEditOptions && (field.type === "select" || field.type === "multi_select") && (
            <button
              type="button"
              onClick={() => { setMenuOpen(false); onEditOptions(); }}
              className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-2 flex items-center gap-2"
            >
              <List size={12} /> Edit choices
            </button>
          )}
          {!isSystemField && (
            <>
              <div className="my-1 border-t border-border" />
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  if (confirm(`Delete field "${field.name}"? You can restore it within 30 days.`)) {
                    onDelete();
                  }
                }}
                className="w-full text-left px-3 py-1.5 text-xs text-danger hover:bg-surface-2 flex items-center gap-2"
              >
                <Trash2 size={12} /> Delete field
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
