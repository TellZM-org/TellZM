"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import {
  DndContext,
  closestCenter,
  DragEndEvent,
  useSensors,
  useSensor,
  PointerSensor,
  DragOverlay,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { api } from "../../../lib/api-client";
import { InlineCellEditor } from "./InlineCellEditor";
import { apiPath } from "../../../lib/api-path";

type Field = { id: string; name: string; type: string; options?: string[] };

type Props = {
  records: Array<Record<string, unknown>>;
  groupByFieldId: string;
  fields: Field[];
  editMode?: string;
  sourceId?: string;
  onRecordUpdate?: (recordId: string, fieldId: string, value: unknown) => void;
};

/* ------------------------------------------------------------------ */
/*  Sortable card component                                           */
/* ------------------------------------------------------------------ */
function SortableCard({
  id,
  label,
  disabled,
  onClick,
}: {
  id: string;
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  // Track mouse down position so we only trigger onClick for actual clicks,
  // not after a drag gesture.
  const downPos = useRef<{ x: number; y: number } | null>(null);

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onMouseDown={(e) => {
        downPos.current = { x: e.clientX, y: e.clientY };
      }}
      onMouseUp={(e) => {
        if (downPos.current) {
          const dx = Math.abs(e.clientX - downPos.current.x);
          const dy = Math.abs(e.clientY - downPos.current.y);
          if (dx < 5 && dy < 5) onClick();
        }
        downPos.current = null;
      }}
      className="px-3 py-2 bg-surface rounded border border-border text-sm text-text truncate cursor-grab active:cursor-grabbing hover:border-accent/40 transition-colors"
    >
      {label || "Untitled"}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Detail popover                                                     */
/* ------------------------------------------------------------------ */
function DetailPopover({
  record,
  fields,
  readOnly,
  onFieldChange,
  onClose,
}: {
  record: Record<string, unknown>;
  fields: Field[];
  readOnly: boolean;
  onFieldChange: (fieldId: string, value: unknown) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [onClose]);

  const values = (record.values ?? record) as Record<string, unknown>;

  return (
    <div
      ref={ref}
      className="absolute z-50 left-1/2 -translate-x-1/2 top-full mt-1 w-72 bg-surface border border-border rounded-lg shadow-lg p-3 space-y-2"
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs font-medium text-text-muted">
          Record details
        </span>
        <button
          onClick={onClose}
          className="text-xs text-text-muted hover:text-text"
        >
          x
        </button>
      </div>

      {fields.map((field) => {
        const val = values[field.id];
        return (
          <div key={field.id}>
            <label className="text-[11px] text-text-muted block mb-0.5">
              {field.name}
            </label>
            {readOnly ? (
              <span className="text-sm text-text block px-2 py-1">
                {val == null ? "\u2014" : String(val)}
              </span>
            ) : (
              <InlineCellEditor
                field={field}
                value={val}
                onCommit={(v) => onFieldChange(field.id, v)}
                onCancel={() => {}}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main component                                                     */
/* ------------------------------------------------------------------ */
export function EmbedKanbanView({
  records: initialRecords,
  groupByFieldId,
  fields,
  editMode,
  sourceId,
  onRecordUpdate,
}: Props) {
  const primaryField = fields[0];
  const readOnly = editMode === "readonly";

  // Local copy of records for optimistic updates
  const [records, setRecords] = useState(initialRecords);
  useEffect(() => {
    setRecords(initialRecords);
  }, [initialRecords]);

  // Add-card state
  const [addingColumn, setAddingColumn] = useState<string | null>(null);
  const [newCardTitle, setNewCardTitle] = useState("");
  const addInputRef = useRef<HTMLInputElement>(null);

  // Detail popover state
  const [detailRecordId, setDetailRecordId] = useState<string | null>(null);

  // Drag state for overlay
  const [activeId, setActiveId] = useState<string | null>(null);

  // Focus the add-card input when it appears
  useEffect(() => {
    if (addingColumn) addInputRef.current?.focus();
  }, [addingColumn]);

  // Sensors with an 8px activation threshold
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  );

  /* ---- Group records by column value ---- */
  const groups: Record<string, Array<Record<string, unknown>>> = {};
  for (const record of records) {
    const values = (record.values ?? record) as Record<string, unknown>;
    const groupVal = groupByFieldId
      ? String(values[groupByFieldId] ?? "Uncategorized")
      : "All";
    if (!groups[groupVal]) groups[groupVal] = [];
    groups[groupVal].push(record);
  }

  const groupKeys = Object.keys(groups);

  /* ---- Drag handlers ---- */
  const handleDragStart = useCallback(
    (event: { active: { id: string | number } }) => {
      setActiveId(String(event.active.id));
    },
    []
  );

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      setActiveId(null);
      if (readOnly) return;

      const { active, over } = event;
      if (!over) return;

      const draggedId = String(active.id);

      // Determine which column the card landed in.
      // over.id could be another card id or a droppable column id.
      let targetColumn: string | undefined;

      if (groupKeys.includes(String(over.id))) {
        targetColumn = String(over.id);
      } else {
        // over.id is a card -- find its column
        for (const [col, recs] of Object.entries(groups)) {
          if (recs.some((r) => (r.id as string) === String(over.id))) {
            targetColumn = col;
            break;
          }
        }
      }

      if (!targetColumn) return;

      // Find the record's current column
      let sourceColumn: string | undefined;
      for (const [col, recs] of Object.entries(groups)) {
        if (recs.some((r) => (r.id as string) === draggedId)) {
          sourceColumn = col;
          break;
        }
      }

      if (!sourceColumn || sourceColumn === targetColumn) return;

      // Optimistic update
      const prevRecords = [...records];
      setRecords((prev) =>
        prev.map((r) => {
          if ((r.id as string) !== draggedId) return r;
          const vals = { ...((r.values ?? r) as Record<string, unknown>) };
          vals[groupByFieldId] = targetColumn;
          return { ...r, values: vals };
        })
      );

      try {
        await api.patch(apiPath`/base-records/${draggedId}`, {
          values: { [groupByFieldId]: targetColumn },
        });
        onRecordUpdate?.(draggedId, groupByFieldId, targetColumn);
      } catch {
        // Rollback on error
        setRecords(prevRecords);
      }
    },
    [readOnly, groupKeys, groups, records, groupByFieldId, onRecordUpdate]
  );

  /* ---- Add card handler ---- */
  const handleAddCard = useCallback(
    async (columnValue: string) => {
      const title = newCardTitle.trim();
      if (!title || !sourceId || !primaryField) return;

      // Optimistic -- add a temporary record
      const tempId = `temp-${Date.now()}`;
      const tempRecord: Record<string, unknown> = {
        id: tempId,
        values: {
          [primaryField.id]: title,
          [groupByFieldId]: columnValue,
        },
      };
      setRecords((prev) => [...prev, tempRecord]);
      setNewCardTitle("");
      setAddingColumn(null);

      try {
        const created = await api.post<Record<string, unknown>>(
          apiPath`/base-tables/${sourceId}/records`,
          {
            values: {
              [groupByFieldId]: columnValue,
              [primaryField.id]: title,
            },
          }
        );
        // Replace temp record with real one
        setRecords((prev) =>
          prev.map((r) => ((r.id as string) === tempId ? created : r))
        );
      } catch {
        // Remove temp record on error
        setRecords((prev) =>
          prev.filter((r) => (r.id as string) !== tempId)
        );
      }
    },
    [newCardTitle, sourceId, primaryField, groupByFieldId]
  );

  /* ---- Detail field change handler ---- */
  const handleDetailFieldChange = useCallback(
    async (recordId: string, fieldId: string, value: unknown) => {
      // Optimistic update
      const prevRecords = [...records];
      setRecords((prev) =>
        prev.map((r) => {
          if ((r.id as string) !== recordId) return r;
          const vals = { ...((r.values ?? r) as Record<string, unknown>) };
          vals[fieldId] = value;
          return { ...r, values: vals };
        })
      );

      try {
        await api.patch(apiPath`/base-records/${recordId}`, {
          values: { [fieldId]: value },
        });
        onRecordUpdate?.(recordId, fieldId, value);
      } catch {
        setRecords(prevRecords);
      }
    },
    [records, onRecordUpdate]
  );

  /* ---- Active drag record (for overlay) ---- */
  const activeRecord = activeId
    ? records.find((r) => (r.id as string) === activeId)
    : null;
  const activeLabel = activeRecord
    ? String(
        ((activeRecord.values ?? activeRecord) as Record<string, unknown>)[
          primaryField?.id ?? ""
        ] ?? "Untitled"
      )
    : "";

  /* ---- Render ---- */
  if (groupKeys.length === 0) {
    return (
      <p className="text-sm text-text-muted text-center py-6">
        No records to display
      </p>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <div
        className="flex gap-3 overflow-x-auto pb-2"
        style={{ height: "60vh" }}
      >
        {groupKeys.map((groupName) => {
          const columnRecords = groups[groupName] ?? [];
          const cardIds = columnRecords.map(
            (r, idx) => (r.id as string) ?? String(idx)
          );

          return (
            <div
              key={groupName}
              className="flex-shrink-0 w-56 bg-surface-2 rounded-lg border border-border flex flex-col"
            >
              {/* Column header */}
              <div className="px-3 py-2 border-b border-border flex items-center justify-between">
                <span className="text-xs font-medium text-text">
                  {groupName}
                </span>
                <span className="text-xs text-text-muted">
                  {columnRecords.length}
                </span>
              </div>

              {/* Cards */}
              <SortableContext
                items={cardIds}
                strategy={verticalListSortingStrategy}
              >
                <div className="p-2 space-y-1.5 overflow-y-auto flex-1">
                  {columnRecords.map((record, idx) => {
                    const values = (record.values ?? record) as Record<
                      string,
                      unknown
                    >;
                    const id = (record.id as string) ?? String(idx);
                    const primaryValue = primaryField
                      ? String(values[primaryField.id] ?? "")
                      : id;

                    return (
                      <div key={id} className="relative">
                        <SortableCard
                          id={id}
                          label={primaryValue}
                          disabled={readOnly}
                          onClick={() => setDetailRecordId(id)}
                        />

                        {/* Detail popover */}
                        {detailRecordId === id && (
                          <DetailPopover
                            record={record}
                            fields={fields}
                            readOnly={readOnly}
                            onFieldChange={(fieldId, value) =>
                              handleDetailFieldChange(id, fieldId, value)
                            }
                            onClose={() => setDetailRecordId(null)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </SortableContext>

              {/* Add card */}
              {!readOnly && (
                <div className="px-2 pb-2">
                  {addingColumn === groupName ? (
                    <div className="space-y-1">
                      <input
                        ref={addInputRef}
                        type="text"
                        value={newCardTitle}
                        onChange={(e) => setNewCardTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleAddCard(groupName);
                          if (e.key === "Escape") {
                            setAddingColumn(null);
                            setNewCardTitle("");
                          }
                        }}
                        onBlur={() => {
                          if (!newCardTitle.trim()) {
                            setAddingColumn(null);
                            setNewCardTitle("");
                          }
                        }}
                        placeholder="Card title..."
                        className="w-full px-2 py-1.5 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted outline-none focus:border-accent"
                      />
                      <div className="flex gap-1">
                        <button
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => handleAddCard(groupName)}
                          className="text-xs px-2 py-1 bg-accent text-white rounded hover:bg-accent-hover"
                        >
                          Add
                        </button>
                        <button
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setAddingColumn(null);
                            setNewCardTitle("");
                          }}
                          className="text-xs px-2 py-1 text-text-muted hover:text-text"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={() => {
                        setAddingColumn(groupName);
                        setNewCardTitle("");
                      }}
                      className="w-full text-xs text-text-muted hover:text-text py-1.5 text-left px-1 hover:bg-surface rounded transition-colors"
                    >
                      + Add
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Drag overlay */}
      <DragOverlay>
        {activeId ? (
          <div className="px-3 py-2 bg-surface rounded border border-accent text-sm text-text truncate shadow-lg">
            {activeLabel || "Untitled"}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
