"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Plus, Trash2, Maximize2, ChevronDown, ChevronRight } from "lucide-react";
import type { BaseField, ProjectedRecord, FieldValue, FieldType, FieldTypeConfig, FilterLeaf, SortDirection } from "@axon/shared-types";
import { newSelectOption, optionLabel, selectOptions } from "@axon/shared-types";
import { CellEditor } from "./CellEditor";
import { FieldHeader } from "./FieldHeader";
import { FormulaInput } from "./FormulaInput";
import { paletteColorFor } from "./helpers/palette";

type Props = {
  fields: BaseField[];
  records: ProjectedRecord[];
  readOnly?: boolean;
  workspaceId?: string;
  availableTablesForRelation?: Array<{ id: string; name: string }>;
  /** When true, cell content wraps onto multiple lines and the row grows in
   *  height. When false (default), cells stay single-line and rely on inline
   *  editor's own truncation. */
  wrapCells?: boolean;
  /** Render a virtual row-number column at the left. Default true. */
  showIndexColumn?: boolean;
  /** 058 US 3 — header quick-filter callbacks. */
  activeFilterLeaves?: FilterLeaf[];
  onAddFilter?: (leaf: FilterLeaf) => void;
  onClearFieldFilter?: (fieldId: string) => void;
  /** 058 US 5 — pre-grouped record blocks; when present rows render under
   *  collapsible group headers. Empty array = no grouping. */
  groups?: Array<{ key: string; label: string; records: ProjectedRecord[] }>;
  /** Per-user collapsed state (058 FR-015). */
  collapsedGroupKeys?: Set<string>;
  onToggleGroup?: (key: string) => void;
  /** 058 US 7 — when set, tints each row by the resolved colour for that field. */
  rowColorFieldId?: string;
  /** 058 US 8 — persisted column widths (fieldId → px). */
  columnWidths?: Record<string, number>;
  onColumnResize?: (fieldId: string, widthPx: number) => void;
  onRecordPatch?: (recordId: string, values: Record<string, FieldValue>) => void;
  onRecordCreate?: (values: Record<string, FieldValue>) => void;
  onRecordDelete?: (recordId: string) => void;
  onRecordOpen?: (record: ProjectedRecord) => void;
  onFieldRename?: (fieldId: string, name: string) => void;
  onFieldDelete?: (fieldId: string) => void;
  onFieldCreate?: (data: { name: string; type: FieldType; config: FieldTypeConfig }) => void;
  onFieldEdit?: (field: BaseField) => void;
  /** Map of fieldId → current sort direction (or absent if not sorted). */
  sortByFieldId?: Record<string, SortDirection>;
  onSetFieldSort?: (fieldId: string, direction: SortDirection | null) => void;
  onHideField?: (fieldId: string) => void;
  onToggleWrap?: () => void;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onToggleSelectAll?: (allIds: string[], checked: boolean) => void;
};

const ADD_FIELD_TYPE_OPTIONS: { value: FieldType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "long_text", label: "Long text" },
  { value: "rich_text", label: "Rich text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "datetime", label: "Date and time" },
  { value: "checkbox", label: "Checkbox" },
  { value: "select", label: "Single choice" },
  { value: "multi_select", label: "Multiple choice" },
  { value: "url", label: "Link" },
  { value: "email", label: "E-mail" },
  { value: "user", label: "Person" },
  { value: "attachment", label: "File" },
  { value: "formula", label: "Formula" },
];

const DEFAULT_NEW_FIELD_CONFIGS: Record<FieldType, FieldTypeConfig> = {
  text: { type: "text" },
  long_text: { type: "long_text" },
  rich_text: { type: "rich_text" },
  number: { type: "number" },
  date: { type: "date" },
  datetime: { type: "datetime" },
  checkbox: { type: "checkbox" },
  select: { type: "select", options: [] },
  multi_select: { type: "multi_select", options: [] },
  user: { type: "user" },
  attachment: { type: "attachment" },
  relation: { type: "relation", targetTableId: "", cardinality: "single" },
  checklist: { type: "checklist" },
  url: { type: "url" },
  email: { type: "email" },
  formula: { type: "formula", expression: "" },
};

export function TableGrid({
  fields,
  records,
  readOnly,
  workspaceId,
  availableTablesForRelation,
  wrapCells = false,
  showIndexColumn = true,
  activeFilterLeaves,
  onAddFilter,
  onClearFieldFilter,
  groups,
  collapsedGroupKeys,
  onToggleGroup,
  rowColorFieldId,
  columnWidths,
  onColumnResize,
  onRecordPatch,
  onRecordCreate,
  onRecordDelete,
  onRecordOpen,
  onFieldRename,
  onFieldDelete,
  onFieldCreate,
  onFieldEdit,
  sortByFieldId,
  onSetFieldSort,
  onHideField,
  onToggleWrap,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
}: Props) {
  const recordIds = records.map((r) => r.id);
  const allChecked = recordIds.length > 0 && recordIds.every((id) => selectedIds?.has(id));
  const someChecked =
    !allChecked && recordIds.some((id) => selectedIds?.has(id));
  const [addingField, setAddingField] = useState(false);
  const [newFieldName, setNewFieldName] = useState("");
  const [newFieldType, setNewFieldType] = useState<FieldType>("text");
  const [newFieldTarget, setNewFieldTarget] = useState<string>("");
  const [newFieldCardinality, setNewFieldCardinality] = useState<"single" | "multi" | "many_to_many">("single");
  const [newFormulaExpr, setNewFormulaExpr] = useState<string>("");
  const [newFieldOptionsText, setNewFieldOptionsText] = useState("");

  const handleAddField = () => {
    const name = newFieldName.trim();
    if (!name || !onFieldCreate) return;
    let config: FieldTypeConfig;
    if (newFieldType === "relation") {
      if (!newFieldTarget) return;
      if (newFieldTarget.startsWith("__entity_")) {
        const entityType = newFieldTarget.replace("__entity_", "");
        config = { type: "relation", targetTableId: "", cardinality: newFieldCardinality, targetType: entityType } as FieldTypeConfig;
      } else {
        config = { type: "relation", targetTableId: newFieldTarget, cardinality: newFieldCardinality };
      }
    } else if (newFieldType === "formula") {
      const expr = newFormulaExpr.trim();
      if (!expr) return;
      config = { type: "formula", expression: expr };
    } else if (newFieldType === "select" || newFieldType === "multi_select") {
      const labels = new Set(newFieldOptionsText.split("\n").map((line) => line.trim()).filter(Boolean));
      const options = [...labels].map(newSelectOption);
      config = { type: newFieldType, options };
    } else {
      config = DEFAULT_NEW_FIELD_CONFIGS[newFieldType];
    }
    onFieldCreate({ name, type: newFieldType, config });
    setNewFieldName("");
    setNewFieldType("text");
    setNewFieldTarget("");
    setNewFieldCardinality("single");
    setNewFormulaExpr("");
    setNewFieldOptionsText("");
    setAddingField(false);
  };

  return (
    <div className="border border-border rounded-xl overflow-auto bg-surface w-full">
      {/* w-full + min-w-max: fills the container on wide screens, but if the
       *  combined intrinsic column widths exceed the container we let the
       *  inner element grow to its max content and the outer scrolls. */}
      <div className="w-full min-w-max">
        {/* Header row */}
        <div className="flex border-b border-border sticky top-0 z-10">
          <div className="w-10 border-r border-border bg-surface-2 flex items-center justify-center sm:sticky sm:left-0 sm:z-30">
            {onToggleSelectAll && (
              <input
                type="checkbox"
                checked={allChecked}
                ref={(el) => {
                  if (el) el.indeterminate = someChecked;
                }}
                onChange={(e) => onToggleSelectAll(recordIds, e.target.checked)}
                className="cursor-pointer"
                title={allChecked ? "Clear selection" : "Select all on page"}
              />
            )}
          </div>
          {showIndexColumn && (
            <div
              className="w-12 border-r border-border bg-surface-2 flex items-center justify-center text-[10px] uppercase tracking-wide text-text-muted sm:sticky sm:left-10 sm:z-30"
              title="Row number (view-only, not stored)"
            >
              #
            </div>
          )}
          {fields.map((field, idx) => {
            const width = columnWidths?.[field.id];
            const widthStyle = width
              ? { width: `${width}px`, minWidth: `${width}px`, flex: "0 0 auto" }
              : undefined;
            const firstColStickyClass = idx !== 0
              ? ""
              : showIndexColumn
                ? "sm:sticky sm:left-[88px] sm:z-20 bg-surface-2"
                : "sm:sticky sm:left-10 sm:z-20 bg-surface-2";
            return (
              <div
                key={field.id}
                className={`relative min-w-[180px] flex-1 ${firstColStickyClass}`}
                style={widthStyle}
              >
                <FieldHeader
                  field={field}
                  onRename={(name) => onFieldRename?.(field.id, name)}
                  onDelete={() => onFieldDelete?.(field.id)}
                  {...(onFieldEdit && (field.type === "select" || field.type === "multi_select")
                    ? { onEditOptions: () => onFieldEdit(field) }
                    : {})}
                  workspaceId={workspaceId}
                  filterLeaves={(activeFilterLeaves ?? []).filter((l) => l.fieldId === field.id)}
                  {...(onAddFilter ? { onAddFilter } : {})}
                  {...(onClearFieldFilter ? { onClearFilter: () => onClearFieldFilter(field.id) } : {})}
                  sortDirection={sortByFieldId?.[field.id] ?? null}
                  {...(onSetFieldSort ? { onSetSort: (d) => onSetFieldSort(field.id, d) } : {})}
                  {...(onHideField ? { onHide: () => onHideField(field.id) } : {})}
                  {...(onToggleWrap ? { onToggleWrap } : {})}
                  wrapEnabled={wrapCells}
                />
                {onColumnResize && (
                  <ResizeHandle
                    fieldId={field.id}
                    initialWidth={width ?? 180}
                    onCommit={(w) => onColumnResize(field.id, w)}
                  />
                )}
              </div>
            );
          })}
          {!readOnly && onFieldCreate && (
            <div className="min-w-[180px] flex items-center justify-center border-r border-border bg-surface-2">
              {addingField ? (
                <div className="flex items-center gap-1 px-2 py-1">
                  <input
                    type="text"
                    value={newFieldName}
                    autoFocus
                    placeholder="Field name"
                    onChange={(e) => setNewFieldName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddField();
                      if (e.key === "Escape") {
                        setAddingField(false);
                        setNewFieldName("");
                      }
                    }}
                    className="w-[100px] bg-bg border border-border px-2 py-1 text-xs rounded"
                  />
                  <select
                    value={newFieldType}
                    onChange={(e) => setNewFieldType(e.target.value as FieldType)}
                    className="bg-bg border border-border px-1 py-1 text-[10px] rounded max-w-[120px]"
                  >
                    {ADD_FIELD_TYPE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                    {availableTablesForRelation && availableTablesForRelation.length > 0 && (
                      <option value="relation">Relation</option>
                    )}
                  </select>
                  {(newFieldType === "select" || newFieldType === "multi_select") && (
                    <textarea
                      value={newFieldOptionsText}
                      onChange={(e) => setNewFieldOptionsText(e.target.value)}
                      placeholder={"Option one\nOption two"}
                      rows={2}
                      className="w-[120px] bg-bg border border-border px-1 py-1 text-[10px] rounded resize-none"
                    />
                  )}
                  {newFieldType === "formula" && (
                    <FormulaInput
                      value={newFormulaExpr}
                      onChange={setNewFormulaExpr}
                      fields={fields}
                      placeholder="={Price}*{Qty}"
                      onSubmit={handleAddField}
                    />
                  )}
                  {newFieldType === "relation" && availableTablesForRelation && (
                    <>
                      <select
                        value={newFieldTarget}
                        onChange={(e) => setNewFieldTarget(e.target.value)}
                        className="bg-bg border border-border px-1 py-1 text-[10px] rounded"
                      >
                        <option value="">→ target</option>
                        <optgroup label="Entities">
                          <option value="__entity_project">Projects</option>
                          <option value="__entity_task">Tasks</option>
                          <option value="__entity_section">Sections</option>
                        </optgroup>
                        <optgroup label="Tables">
                          {availableTablesForRelation.map((t) => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                        </optgroup>
                      </select>
                      <select
                        value={newFieldCardinality}
                        onChange={(e) => setNewFieldCardinality(e.target.value as "single" | "multi" | "many_to_many")}
                        className="bg-bg border border-border px-1 py-1 text-[10px] rounded"
                      >
                        <option value="single">One</option>
                        <option value="multi">Many</option>
                        <option value="many_to_many">Many-to-Many</option>
                      </select>
                    </>
                  )}
                  <button type="button" onClick={handleAddField} className="text-accent text-xs">ok</button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingField(true)}
                  className="flex items-center gap-1 text-xs text-text-muted hover:text-text px-3 py-2"
                >
                  <Plus size={12} /> Add field
                </button>
              )}
            </div>
          )}
        </div>

        {/* Data rows */}
        {(() => {
          const renderRow = (record: ProjectedRecord, rowIdx: number) => {
            const colour = computeRowColor(record, fields, rowColorFieldId);
            const style = colour ? { borderLeft: `2px solid ${colour}`, backgroundColor: `${colour}10` } : undefined;
            return (
              <div
                key={record.id}
                className={`flex border-b border-border group hover:bg-surface-2/30 ${selectedIds?.has(record.id) ? "bg-accent/5" : ""}`}
                style={style}
              >
                <div className="w-10 flex items-center justify-center gap-1 border-r border-border bg-surface sm:sticky sm:left-0 sm:z-10">
                  {onToggleSelect && (
                    <input
                      type="checkbox"
                      checked={selectedIds?.has(record.id) ?? false}
                      onChange={() => onToggleSelect(record.id)}
                      className="cursor-pointer"
                      onClick={(e) => e.stopPropagation()}
                    />
                  )}
                  {onRecordOpen && (
                    <button
                      type="button"
                      onClick={() => onRecordOpen(record)}
                      className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent"
                      title="Open record"
                    >
                      <Maximize2 size={12} />
                    </button>
                  )}
                  {!readOnly && onRecordDelete && (
                    <button
                      type="button"
                      onClick={() => onRecordDelete(record.id)}
                      className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger"
                      title="Delete row"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
                {showIndexColumn && (
                  <div
                    className="w-12 flex items-center justify-center border-r border-border bg-surface text-[11px] tabular-nums text-text-muted sm:sticky sm:left-10 sm:z-[5]"
                    title={`Row ${rowIdx + 1}`}
                  >
                    {rowIdx + 1}
                  </div>
                )}
                {fields.map((field, idx) => {
                  const width = columnWidths?.[field.id];
                  const widthStyle = width
                    ? { width: `${width}px`, minWidth: `${width}px`, flex: "0 0 auto" }
                    : undefined;
                  const firstCellStickyClass = idx !== 0
                    ? ""
                    : showIndexColumn
                      ? "bg-surface sm:sticky sm:left-[88px] sm:z-[5]"
                      : "bg-surface sm:sticky sm:left-10 sm:z-[5]";
                  return (
                  <div
                    key={field.id}
                    className={`min-w-[180px] flex-1 border-r border-border ${
                      wrapCells ? "[&_*]:whitespace-pre-wrap [&_*]:break-words" : ""
                    } ${firstCellStickyClass}`}
                    style={widthStyle}
                  >
                    <CellEditor
                      field={field}
                      value={record.values[field.id] ?? null}
                      readOnly={readOnly || record.isReadOnly}
                      recordId={record.id}
                      workspaceId={workspaceId}
                      onCommit={(value) => onRecordPatch?.(record.id, { [field.id]: value })}
                    />
                  </div>
                  );
                })}
                {/* Phantom cell mirroring the header's "+ Add field" slot so
                 *  body rows have the same total column count as the header.
                 *  Without it, flex-1 on field columns distributes leftover
                 *  width differently between header & body and the column
                 *  boundaries visibly drift apart. */}
                {!readOnly && onFieldCreate && (
                  <div className="min-w-[180px] border-r border-border" />
                )}
              </div>
            );
          };

          if (groups && groups.length > 0) {
            // Continuous global counter across collapsed/expanded groups so the
            // numbers a user sees match the linear ordering of the rendered list.
            let runningIdx = 0;
            return groups.map((g) => {
              const collapsed = collapsedGroupKeys?.has(g.key);
              const rows = !collapsed
                ? g.records.map((rec) => renderRow(rec, runningIdx++))
                : null;
              // Even when collapsed, advance the counter so the next group
              // starts at the right number. (Users can change this to per-group
              // numbering later if needed.)
              if (collapsed) runningIdx += g.records.length;
              return (
                <div key={g.key}>
                  <button
                    type="button"
                    onClick={() => onToggleGroup?.(g.key)}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-xs font-semibold text-text bg-surface-2/60 border-y border-border hover:bg-surface-2"
                  >
                    {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <span>{g.label}</span>
                    <span className="text-text-muted/70">({g.records.length})</span>
                  </button>
                  {rows}
                </div>
              );
            });
          }
          return records.map((rec, idx) => renderRow(rec, idx));
        })()}

        {/* New-row affordance */}
        {!readOnly && onRecordCreate && (
          <NewRowForm
            fields={fields}
            workspaceId={workspaceId}
            onCreate={onRecordCreate}
            showIndexColumn={showIndexColumn}
            hasAddFieldSlot={!readOnly && !!onFieldCreate}
          />
        )}

        {records.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-text-muted">
            No records yet. Click the row below to add the first one.
          </div>
        )}
      </div>
    </div>
  );
}

function isFilled(value: FieldValue): boolean {
  return value !== null && value !== undefined && value !== "" && value !== false && !(Array.isArray(value) && value.length === 0);
}

function NewRowForm({
  fields,
  workspaceId,
  onCreate,
  showIndexColumn,
  hasAddFieldSlot,
}: {
  fields: BaseField[];
  workspaceId?: string;
  onCreate: (values: Record<string, FieldValue>) => void;
  showIndexColumn?: boolean;
  hasAddFieldSlot?: boolean;
}) {
  const [draft, setDraft] = useState<Record<string, FieldValue>>({});
  const draftRef = useRef(draft);
  const rowRef = useRef<HTMLDivElement>(null);
  /** The click or focus that is on its way began in this row, or in a list one of its cells opened elsewhere on the page. */
  const inside = useRef(false);
  const onCreateRef = useRef(onCreate);
  onCreateRef.current = onCreate;

  const keep = (next: Record<string, FieldValue>) => {
    draftRef.current = next;
    setDraft(next);
  };

  // A cell hands its text over when it loses the focus, which comes after the press on the mouse: wait for it.
  const saveSoon = (after?: () => void) =>
    setTimeout(() => {
      const values = draftRef.current;
      if (!Object.values(values).some(isFilled)) return;
      keep({});
      onCreateRef.current(values);
      after?.();
    }, 0);

  // Not the blur of the row: that also comes when a file is chosen, and in Safari on every button of the row itself.
  useEffect(() => {
    const onElsewhere = () => {
      if (inside.current) inside.current = false;
      else saveSoon();
    };
    window.addEventListener("mousedown", onElsewhere);
    window.addEventListener("focusin", onElsewhere);
    return () => {
      window.removeEventListener("mousedown", onElsewhere);
      window.removeEventListener("focusin", onElsewhere);
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    const at = event.target as HTMLElement;
    if (event.key !== "Enter" || at.tagName !== "INPUT" || !rowRef.current?.contains(at)) return;
    at.blur();
    saveSoon(() => rowRef.current?.querySelector("input")?.focus());
  };

  const markInside = () => {
    inside.current = true;
  };

  return (
    <div
      ref={rowRef}
      onMouseDown={markInside}
      onFocus={markInside}
      onKeyDown={onKeyDown}
      className="flex border-b border-border bg-bg/50 hover:bg-surface-2/30"
    >
      <div className="w-10 border-r border-border flex items-center justify-center text-text-muted">
        <Plus size={12} />
      </div>
      {showIndexColumn && <div className="w-12 border-r border-border" />}
      {fields.map((field) => (
        <div key={field.id} className="min-w-[180px] flex-1 border-r border-border">
          <CellEditor
            field={field}
            value={draft[field.id] ?? null}
            workspaceId={workspaceId}
            onCommit={(value) => {
              keep({ ...draftRef.current, [field.id]: value });
            }}
          />
        </div>
      ))}
      {hasAddFieldSlot && <div className="min-w-[180px] border-r border-border" />}
    </div>
  );
}

// 058 US 8 — drag handle on the right edge of a column header.
function ResizeHandle({
  initialWidth,
  onCommit,
}: {
  fieldId: string;
  initialWidth: number;
  onCommit: (widthPx: number) => void;
}) {
  const [w, setW] = useState(initialWidth);
  const startX = useRef(0);
  const startW = useRef(initialWidth);
  const dragging = useRef(false);

  // Sync if persisted width changes externally.
  // (no useEffect — initialWidth changes when the parent re-renders post-mutation;
  // we rely on the parent re-render to refresh this component instance.)

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragging.current = true;
    startX.current = e.clientX;
    startW.current = w;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    const dx = e.clientX - startX.current;
    const next = Math.max(80, Math.min(800, startW.current + dx));
    setW(next);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    dragging.current = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    if (w !== startW.current) onCommit(w);
  };

  return (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize bg-transparent hover:bg-accent/40 z-10"
      style={{ width: w !== initialWidth ? "100vw" : undefined, maxWidth: 6 }}
      title="Drag to resize"
    />
  );
}

// 058 US 7 — resolve a row's accent colour from the chosen select field's
// option colour; fall back to the deterministic palette when no colour set.
function computeRowColor(
  record: ProjectedRecord,
  fields: BaseField[],
  rowColorFieldId: string | undefined,
): string | undefined {
  if (!rowColorFieldId) return undefined;
  const field = fields.find((f) => f.id === rowColorFieldId);
  if (!field || field.type !== "select") return undefined;
  const v = record.values[rowColorFieldId];
  if (v === null || v === undefined || v === "") return undefined;
  return selectOptions(field).find((o) => o.id === v)?.color || paletteColorFor(optionLabel(field, v));
}
