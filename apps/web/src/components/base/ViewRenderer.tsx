"use client";

import type { JSX } from "react";
import { useMemo } from "react";
import { DndContext, useDraggable, useDroppable, type DragEndEvent } from "@dnd-kit/core";
import type {
  BaseField,
  BaseView,
  FieldValue,
  FilterLeaf,
  ProjectedRecord,
  SortDirection,
} from "@axon/shared-types";
import { columnsOfView, formatFieldDisplayText, type FieldDisplayContext, rowsOfView, selectOptions } from "@axon/shared-types";
import { useMemberNames } from "../../hooks/useWorkspace";
import { TableGrid } from "./TableGrid";
import { CellEditor } from "./CellEditor";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { buildRelationLabelLookup } from "./helpers/csvExport";
import { applySearch } from "./helpers/applySearch";
import { applyGroupBy } from "./helpers/applyGroupBy";
import { FormView } from "./FormView";
import { PivotView } from "./PivotView";
import { SearchHighlightContext } from "./SearchHighlightContext";
import { calendarDayHeading, calendarDayKey, calendarDragValue } from "./helpers/calendar-day";
import { dateText } from "@axon/shared-types";

type Props = {
  view: BaseView;
  fields: BaseField[];
  records: ProjectedRecord[];
  /** 058 US 2 — quick-search query lifted from page; empty string = no filter. */
  searchQuery?: string;
  /** 058 US 3 — header quick-filter callbacks; only meaningful for table view. */
  onAddFilter?: (leaf: FilterLeaf) => void;
  onClearFieldFilter?: (fieldId: string) => void;
  /** 058 US 5 — per-user group open/closed state for table view. */
  collapsedGroupKeys?: Set<string>;
  onToggleGroup?: (key: string) => void;
  /** 058 US 8 — column-resize callback (debounced view-update at the page level). */
  onColumnResize?: (fieldId: string, widthPx: number) => void;
  /** Set sort for one column. `null` removes it from the sort list. */
  onSetFieldSort?: (fieldId: string, direction: SortDirection | null) => void;
  /** Remove this field from view.config.visibleFieldIds. */
  onHideField?: (fieldId: string) => void;
  /** Toggle view.config.typeConfig.wrapCells. */
  onToggleWrap?: () => void;
  availableTablesForRelation?: Array<{ id: string; name: string }>;
  onRecordPatch?: (recordId: string, values: Record<string, FieldValue>) => void;
  onRecordCreate?: (values: Record<string, FieldValue>) => void;
  onRecordDelete?: (recordId: string) => void;
  onRecordOpen?: (record: ProjectedRecord) => void;
  onFieldRename?: (fieldId: string, name: string) => void;
  onFieldDelete?: (fieldId: string) => void;
  onFieldCreate?: Parameters<typeof TableGrid>[0]["onFieldCreate"];
  onFieldEdit?: Parameters<typeof TableGrid>[0]["onFieldEdit"];
  workspaceId?: string;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onToggleSelectAll?: (allIds: string[], checked: boolean) => void;
};

export function ViewRenderer({ view, fields, records, searchQuery, onAddFilter, onClearFieldFilter, collapsedGroupKeys, onToggleGroup, onColumnResize, onSetFieldSort, onHideField, onToggleWrap, workspaceId, ...rest }: Props) {
  const memberNames = useMemberNames(workspaceId);
  const sortByFieldId = useMemo<Record<string, SortDirection>>(() => {
    const out: Record<string, SortDirection> = {};
    for (const s of view.config.sort ?? []) out[s.fieldId] = s.direction;
    return out;
  }, [view.config.sort]);
  const sorted = useMemo(() => rowsOfView(view.config, records, fields), [view.config, records, fields]);

  // visibleFieldIds: empty array = "show every field" (back-compat with views
  // created before column visibility shipped). Otherwise we keep the order
  // declared by the user.
  const visibleFields = useMemo(() => columnsOfView(view.config, fields), [view.config, fields]);

  // Cells of a table look their linked records up themselves; a list and a pivot show plain text.
  const { data: relationLabels } = useQuery({
    queryKey: ["relation-labels", view.id, visibleFields.map((f) => f.id), sorted.map((r) => r.id)],
    queryFn: () => buildRelationLabelLookup(visibleFields, sorted),
    enabled: !!workspaceId && (view.type === "list" || view.type === "pivot") && visibleFields.some((f) => f.type === "relation"),
    placeholderData: keepPreviousData,
  });
  const labels = useMemo<FieldDisplayContext>(
    () => ({ userLabels: memberNames, ...(relationLabels ? { relationLabels } : {}) }),
    [memberNames, relationLabels],
  );

  // 058 US 2 — apply quick-search after filter+sort, before passing to renderers.
  const searched = useMemo(
    () => applySearch(sorted, searchQuery ?? "", visibleFields, labels),
    [sorted, searchQuery, visibleFields, labels],
  );
  const searchedRecords = searched.records;
  const searchTruncated = searched.truncated;

  const wrapCells =
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.wrapCells === true
      : false;

  // 058 US 5 — compute groups when groupBy is set on the view (table view only).
  const dateBucket =
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.groupByDateBucket ?? "month"
      : "month";
  const groups = useMemo(
    () =>
      view.type === "table" && view.config.groupBy
        ? applyGroupBy(searchedRecords, view.config.groupBy, fields, dateBucket, memberNames)
        : [],
    [view.type, view.config.groupBy, searchedRecords, fields, dateBucket, memberNames],
  );

  // 058 US 7 — row colour field
  const rowColorFieldId =
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.rowColor?.fieldId
      : undefined;

  // 058 US 8 — persisted column widths
  const columnWidths =
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.columnWidths ?? {}
      : {};

  // Row-number column. Default ON for every table view; hideable per view.
  const showIndexColumn =
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.showIndexColumn !== false
      : false;

  const truncationBanner = searchTruncated > 0 ? (
    <div className="mb-2 px-3 py-1.5 text-xs rounded border border-warning/40 bg-warning/10 text-warning">
      Showing first 500 matches · +{searchTruncated} more — narrow your search
    </div>
  ) : null;

  // 058 US 2 T019 — broadcast the active query so ReadCell can highlight matches.
  const wrap = (children: JSX.Element) => (
    <SearchHighlightContext.Provider value={searchQuery ?? ""}>
      {children}
    </SearchHighlightContext.Provider>
  );

  switch (view.type) {
    case "table":
      return wrap(
        <>
          {truncationBanner}
          <TableGrid
            fields={visibleFields}
            records={searchedRecords}
            wrapCells={wrapCells}
            showIndexColumn={showIndexColumn}
            activeFilterLeaves={view.config.filter?.children ?? []}
            groups={groups}
            columnWidths={columnWidths}
            sortByFieldId={sortByFieldId}
            {...(collapsedGroupKeys ? { collapsedGroupKeys } : {})}
            {...(onToggleGroup ? { onToggleGroup } : {})}
            {...(rowColorFieldId ? { rowColorFieldId } : {})}
            {...(onAddFilter ? { onAddFilter } : {})}
            {...(onClearFieldFilter ? { onClearFieldFilter } : {})}
            {...(onColumnResize ? { onColumnResize } : {})}
            {...(onSetFieldSort ? { onSetFieldSort } : {})}
            {...(onHideField ? { onHideField } : {})}
            {...(onToggleWrap ? { onToggleWrap } : {})}
            {...rest}
            workspaceId={workspaceId}
          />
        </>
      );
    case "list":
      return wrap(
        <ListView
          fields={visibleFields}
          records={searchedRecords}
          labels={labels}
          onRecordOpen={rest.onRecordOpen}
        />,
      );
    case "kanban":
      return wrap(
        <KanbanView
          view={view}
          fields={visibleFields}
          records={searchedRecords}
          onRecordPatch={rest.onRecordPatch}
          onRecordOpen={rest.onRecordOpen}
        />
      );
    case "calendar":
      return wrap(
        <CalendarView
          view={view}
          fields={visibleFields}
          records={searchedRecords}
          onRecordOpen={rest.onRecordOpen}
          onRecordPatch={rest.onRecordPatch}
        />
      );
    case "timeline":
      return wrap(
        <TimelineView
          view={view}
          fields={visibleFields}
          records={searchedRecords}
          onRecordOpen={rest.onRecordOpen}
        />
      );
    case "pivot":
      return wrap(
        <>
          {truncationBanner}
          <PivotView
            view={view}
            fields={visibleFields}
            records={searchedRecords}
            labels={labels}
          />
        </>
      );
    case "form": {
      // 058 US 10 — in-app form preview using the same FormView component the
      // public route uses. Submission goes through the existing onRecordCreate
      // path so authenticated users get full provenance.
      const formCfg =
        view.config.typeConfig.type === "form" ? view.config.typeConfig : null;
      if (!formCfg) return null;
      const visible = formCfg.visibleFieldIds
        .map((id) => fields.find((f) => f.id === id))
        .filter((f): f is BaseField => !!f);
      return wrap(
        <FormView
          title={formCfg.title ?? view.name}
          description={formCfg.description}
          submitLabel={formCfg.submitLabel}
          successMessage={formCfg.successMessage}
          fields={visible}
          fieldHelpText={formCfg.fieldHelpText}
          onSubmit={async (values) => {
            // Authed in-app submission — uses the regular create-record path.
            rest.onRecordCreate?.(values as Record<string, FieldValue>);
          }}
        />
      );
    }
    default:
      return null;
  }
}

// ─── List view ─────────────────────────────────────────────

function ListView({
  fields,
  records,
  labels,
  onRecordOpen,
}: {
  fields: BaseField[];
  records: ProjectedRecord[];
  labels?: FieldDisplayContext;
  onRecordOpen?: (r: ProjectedRecord) => void;
}) {
  const primary = fields.find((f) => f.isPrimary) ?? fields[0];
  return (
    <div className="border border-border rounded-xl bg-surface overflow-hidden">
      {records.length === 0 ? (
        <div className="p-8 text-center text-sm text-text-muted">No records.</div>
      ) : (
        records.map((record) => (
          <button
            key={record.id}
            type="button"
            onClick={() => onRecordOpen?.(record)}
            className="w-full text-left flex items-center gap-3 px-4 py-2.5 border-b border-border hover:bg-surface-2 transition-colors"
          >
            <div className="flex-1 min-w-0">
              <div className="text-sm text-text truncate">
                {primary
                  ? String(record.values[primary.id] ?? record.id.slice(0, 8))
                  : record.id.slice(0, 8)}
              </div>
              <div className="text-[10px] text-text-muted mt-0.5 flex gap-3">
                {fields
                  .filter((f) => f.id !== primary?.id)
                  .slice(0, 3)
                  .map((f) => {
                    const v = record.values[f.id];
                    if (v === null || v === undefined) return null;
                    const text = formatFieldDisplayText(v, f, labels);
                    if (!text) return null;
                    return (
                      <span key={f.id} className="truncate max-w-[140px]">
                        {f.name}: {text}
                      </span>
                    );
                  })}
              </div>
            </div>
          </button>
        ))
      )}
    </div>
  );
}

// ─── Kanban view ───────────────────────────────────────────

function KanbanView({
  view,
  fields,
  records,
  onRecordPatch,
  onRecordOpen,
}: {
  view: BaseView;
  fields: BaseField[];
  records: ProjectedRecord[];
  onRecordPatch?: (recordId: string, values: Record<string, FieldValue>) => void;
  onRecordOpen?: (r: ProjectedRecord) => void;
}) {
  const groupByFieldId =
    view.config.typeConfig.type === "kanban" ? view.config.typeConfig.groupByFieldId : null;
  const groupField = fields.find((f) => f.id === groupByFieldId);
  if (!groupField) {
    return (
      <div className="border border-border rounded-xl p-6 text-center text-sm text-text-muted bg-surface">
        Kanban needs a group-by field.
      </div>
    );
  }

  // Determine columns
  const columns: Array<{ id: string; label: string; color?: string }> = [];
  if (groupField.type === "select" && groupField.config.type === "select") {
    for (const o of groupField.config.options) columns.push({ id: o.id, label: o.label, color: o.color });
    columns.push({ id: "__none__", label: "Ungrouped" });
  } else {
    const seen = new Set<string>();
    for (const r of records) {
      const v = r.values[groupField.id];
      const key = v === null || v === undefined ? "__none__" : String(v);
      if (!seen.has(key)) {
        seen.add(key);
        columns.push({ id: key, label: key === "__none__" ? "Ungrouped" : key });
      }
    }
    if (!seen.has("__none__")) columns.push({ id: "__none__", label: "Ungrouped" });
  }

  const primary = fields.find((f) => f.isPrimary) ?? fields[0];

  const byColumn = new Map<string, ProjectedRecord[]>();
  for (const col of columns) byColumn.set(col.id, []);
  for (const r of records) {
    const v = r.values[groupField.id];
    const key = v === null || v === undefined ? "__none__" : String(v);
    if (!byColumn.has(key)) byColumn.set(key, []);
    byColumn.get(key)!.push(r);
  }

  const moveTo = (recordId: string, columnId: string) => {
    onRecordPatch?.(recordId, {
      [groupField.id]: columnId === "__none__" ? null : columnId,
    });
  };

  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {columns.map((col) => (
        <div
          key={col.id}
          className="min-w-[260px] max-w-[260px] bg-surface border border-border rounded-xl flex flex-col"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const recordId = e.dataTransfer.getData("text/plain");
            if (recordId) moveTo(recordId, col.id);
          }}
        >
          <div className="px-3 py-2 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-2">
              {col.color && (
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: col.color }}
                />
              )}
              <span className="text-xs font-semibold text-text">{col.label}</span>
            </div>
            <span className="text-[10px] text-text-muted tabular-nums">
              {byColumn.get(col.id)?.length ?? 0}
            </span>
          </div>
          <div className="flex-1 p-2 space-y-1.5 min-h-[60px]">
            {(byColumn.get(col.id) ?? []).map((r) => (
              <div
                key={r.id}
                draggable
                onDragStart={(e) => e.dataTransfer.setData("text/plain", r.id)}
                onClick={() => onRecordOpen?.(r)}
                className="px-2.5 py-1.5 bg-bg border border-border rounded-md text-xs text-text cursor-pointer hover:bg-surface-2 truncate"
              >
                {primary ? String(r.values[primary.id] ?? r.id.slice(0, 8)) : r.id.slice(0, 8)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Calendar view ─────────────────────────────────────────

// 058 US 11 — drag-to-reschedule via dnd-kit. The original day-grouped list
// is preserved; each day block is now a drop zone, each event card is draggable.
// `colorFieldId` (if set) tints the event by the resolved option colour.
function CalendarView({
  view,
  fields,
  records,
  onRecordOpen,
  onRecordPatch,
}: {
  view: BaseView;
  fields: BaseField[];
  records: ProjectedRecord[];
  onRecordOpen?: (r: ProjectedRecord) => void;
  onRecordPatch?: (recordId: string, values: Record<string, FieldValue>) => void;
}) {
  const dateFieldId =
    view.config.typeConfig.type === "calendar" ? view.config.typeConfig.dateFieldId : null;
  const colorFieldId =
    view.config.typeConfig.type === "calendar" ? view.config.typeConfig.colorFieldId : undefined;
  const dateField = fields.find((f) => f.id === dateFieldId);
  const primary = fields.find((f) => f.isPrimary) ?? fields[0];

  if (!dateField) {
    return (
      <div className="border border-border rounded-xl p-6 text-center text-sm text-text-muted bg-surface">
        Calendar needs a date field.
      </div>
    );
  }

  const byDay = new Map<string, ProjectedRecord[]>();
  const unscheduled: ProjectedRecord[] = [];
  for (const r of records) {
    const v = r.values[dateField.id];
    if (typeof v !== "string") {
      unscheduled.push(r);
      continue;
    }
    const day =
      dateField.type === "date" || dateField.type === "datetime"
        ? calendarDayKey(dateField.type, v)
        : v.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(r);
  }

  const sortedDays = Array.from(byDay.keys()).sort();

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || !onRecordPatch) return;
    const recordId = String(active.id);
    const targetDay = String(over.id); // YYYY-MM-DD
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDay)) return;
    const record = records.find((r) => r.id === recordId);
    if (!record) return;
    const existing = String(record.values[dateField.id] ?? "");
    const current =
      dateField.type === "date" || dateField.type === "datetime"
        ? calendarDayKey(dateField.type, existing)
        : existing.slice(0, 10);
    if (current === targetDay) return;
    const newIso = calendarDragValue(dateField, existing, targetDay);
    onRecordPatch(recordId, { [dateField.id]: newIso });
  };

  return (
    <DndContext onDragEnd={handleDragEnd}>
    <div className="space-y-3">
      {sortedDays.length === 0 && unscheduled.length === 0 && (
        <div className="border border-border rounded-xl p-6 text-center text-sm text-text-muted bg-surface">
          No records.
        </div>
      )}
      {sortedDays.map((day) => (
        <CalendarDayBlock
          key={day}
          day={day}
          records={byDay.get(day)!}
          fields={fields}
          primary={primary}
          colorFieldId={colorFieldId}
          onRecordOpen={onRecordOpen}
        />
      ))}
      {unscheduled.length > 0 && (
        <div className="border border-dashed border-border rounded-xl bg-surface">
          <div className="px-3 py-2 border-b border-border text-xs font-semibold text-text-muted">
            Unscheduled
          </div>
          <div className="divide-y divide-border">
            {unscheduled.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onRecordOpen?.(r)}
                className="w-full text-left px-3 py-2 text-xs text-text-muted hover:bg-surface-2"
              >
                {primary ? String(r.values[primary.id] ?? r.id.slice(0, 8)) : r.id.slice(0, 8)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
    </DndContext>
  );
}

// 058 US 11 — droppable day block + draggable event card subcomponents.
function CalendarDayBlock({
  day,
  records,
  fields,
  primary,
  colorFieldId,
  onRecordOpen,
}: {
  day: string;
  records: ProjectedRecord[];
  fields: BaseField[];
  primary: BaseField | undefined;
  colorFieldId?: string;
  onRecordOpen?: (r: ProjectedRecord) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: day });
  return (
    <div
      ref={setNodeRef}
      className={`border rounded-xl bg-surface transition-colors ${
        isOver ? "border-accent bg-accent/5" : "border-border"
      }`}
    >
      <div className="px-3 py-2 border-b border-border text-xs font-semibold text-text">
        {calendarDayHeading(day)}
      </div>
      <div className="divide-y divide-border">
        {records.map((r) => (
          <CalendarEventCard
            key={r.id}
            record={r}
            fields={fields}
            primary={primary}
            colorFieldId={colorFieldId}
            onRecordOpen={onRecordOpen}
          />
        ))}
      </div>
    </div>
  );
}

function CalendarEventCard({
  record,
  fields,
  primary,
  colorFieldId,
  onRecordOpen,
}: {
  record: ProjectedRecord;
  fields: BaseField[];
  primary: BaseField | undefined;
  colorFieldId?: string;
  onRecordOpen?: (r: ProjectedRecord) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: record.id });
  const colour = colorFieldId
    ? (() => {
        const field = fields.find((f) => f.id === colorFieldId);
        if (!field || field.type !== "select") return undefined;
        const v = record.values[colorFieldId];
        return selectOptions(field).find((o) => o.id === v)?.color;
      })()
    : undefined;
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      className={`flex items-center px-3 py-2 text-xs text-text hover:bg-surface-2 cursor-grab ${
        isDragging ? "opacity-30" : ""
      }`}
      style={
        colour ? { borderLeft: `3px solid ${colour}`, backgroundColor: `${colour}10` } : undefined
      }
      onClick={(e) => {
        // Don't trigger open while dragging.
        if (!isDragging) {
          e.stopPropagation();
          onRecordOpen?.(record);
        }
      }}
    >
      {primary
        ? String(record.values[primary.id] ?? record.id.slice(0, 8))
        : record.id.slice(0, 8)}
    </div>
  );
}

// ─── Timeline view ─────────────────────────────────────────

function TimelineView({
  view,
  fields,
  records,
  onRecordOpen,
}: {
  view: BaseView;
  fields: BaseField[];
  records: ProjectedRecord[];
  onRecordOpen?: (r: ProjectedRecord) => void;
}) {
  const startFieldId =
    view.config.typeConfig.type === "timeline" ? view.config.typeConfig.startFieldId : null;
  const startField = fields.find((f) => f.id === startFieldId);
  const primary = fields.find((f) => f.isPrimary) ?? fields[0];

  if (!startField) {
    return (
      <div className="border border-border rounded-xl p-6 text-center text-sm text-text-muted bg-surface">
        Timeline needs a start date field.
      </div>
    );
  }

  const sorted = [...records]
    .filter((r) => typeof r.values[startField.id] === "string")
    .sort((a, b) => {
      const av = String(a.values[startField.id]);
      const bv = String(b.values[startField.id]);
      return av.localeCompare(bv);
    });

  return (
    <div className="border border-border rounded-xl bg-surface">
      <div className="p-4">
        {sorted.length === 0 ? (
          <div className="text-center text-sm text-text-muted p-6">
            No records with a {startField.name} value.
          </div>
        ) : (
          <div className="space-y-2">
            {sorted.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onRecordOpen?.(r)}
                className="w-full text-left flex items-center gap-3 px-3 py-2 border border-border rounded-md bg-bg hover:bg-surface-2"
              >
                <div className="text-[10px] text-text-muted font-mono min-w-[80px]">
                  {startField.type === "date" || startField.type === "datetime"
                    ? dateText(startField.type, r.values[startField.id])
                    : String(r.values[startField.id])}
                </div>
                <div className="flex-1 text-xs text-text truncate">
                  {primary ? String(r.values[primary.id] ?? r.id.slice(0, 8)) : r.id.slice(0, 8)}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Unused import trick — keeps CellEditor in scope for future cell-level rendering
void CellEditor;
