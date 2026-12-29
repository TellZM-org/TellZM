"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Loader2, Settings } from "lucide-react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQueryClient } from "@tanstack/react-query";
import { personName } from "../../../../../../src/lib/person-name";
import { useSpace, useSpaceRights, useSpaceEntries, useUpdateSpace, usePatchSpaceEntry, spaceEntriesQueryKey } from "../../../../../../src/hooks/useSpaces";
import { useEntryUrlParam } from "../../../../../../src/hooks/useEntryUrlParam";
import { SpaceEntryEditDialog } from "../../../../../../src/components/spaces/SpaceEntryEditDialog";
import type { SpaceViewerAccessDTO, BaseField, FieldValue, ProjectedRecord, SelectOption, SpaceDTO } from "@axon/shared-types";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";
import { useEntryFilters, buildFilterTree } from "../../../../../../src/hooks/useEntryFilters";
import { EntryFilterBar } from "../../../../../../src/components/spaces/EntryFilterBar";
import { useWorkspaceMembers } from "../../../../../../src/hooks/useWorkspace";

const CATEGORY_GROUP_TOKEN = "__categories";
const UNGROUPED_COLUMN_ID = "__ungrouped";

export default function SpaceBoardPage() {
  const companySlug = useCompanySlug();
  const params = useParams<{ workspaceSlug: string; spaceId: string }>();
  const spaceId = params?.spaceId ?? "";
  const workspaceSlug = params?.workspaceSlug ?? "";

  const { data: space, isLoading: spaceLoading } = useSpace(spaceId || undefined);
  const rights = useSpaceRights(spaceId || undefined);
  const fields = space?.fields ?? [];
  const { data: members } = useWorkspaceMembers(space?.workspaceId);
  const memberOptions = (members ?? [])
    .filter((m) => m.isActive)
    .map((m) => ({ id: m.userId, label: personName(m.user) }));

  // Same filter state the list page reads from the query string — filters
  // travel across the list <-> board switch with no extra work, so the two
  // views never disagree about which entries are shown.
  const [filterState, setFilterState] = useEntryFilters();
  // Seed the space's configured default filters on a clean open (mirrors the
  // list view), once; an explicit deep-link with filters is respected.
  const appliedDefaultFiltersRef = useRef(false);
  useEffect(() => {
    if (appliedDefaultFiltersRef.current || !space) return;
    appliedDefaultFiltersRef.current = true;
    const df = space.behaviour.defaultFilters;
    if (!df) return;
    const fieldCount = Object.values(df.fields ?? {}).reduce((n, ids) => n + ids.length, 0);
    const dateCount = Object.values(df.dates ?? {}).filter((r) => r && (r.from || r.to)).length;
    if (fieldCount + (df.typeIds?.length ?? 0) + dateCount === 0) return;
    const p = new URLSearchParams(window.location.search);
    // Respect any explicit filter deep-link (a field `f_*`, date `d_*`, or `type`).
    for (const k of p.keys()) {
      if (k === "type" || k.startsWith("f_") || k.startsWith("d_")) return;
    }
    setFilterState({ fields: { ...(df.fields ?? {}) }, typeIds: df.typeIds ?? [], dates: { ...(df.dates ?? {}) }, negate: { ...(df.negate ?? {}) } });
  }, [space, setFilterState]);
  const filterTree = buildFilterTree(filterState);
  const filterParam = filterTree.children.length > 0 ? JSON.stringify(filterTree) : undefined;

  const { data: entriesPage, isLoading: entriesLoading } = useSpaceEntries(spaceId || undefined, {
    filter: filterParam,
  });
  const updateSpace = useUpdateSpace(spaceId);
  const patchEntry = usePatchSpaceEntry(spaceId);
  const qc = useQueryClient();
  const [editingEntryId, setEditingEntryId] = useEntryUrlParam();
  const [activeDragId, setActiveDragId] = useState<string | null>(null);

  const entries = entriesPage?.items ?? [];
  const editingEntry = editingEntryId ? entries.find((e) => e.id === editingEntryId) ?? null : null;

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  if (spaceLoading || entriesLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!space) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-text-muted">Space not found.</p>
      </div>
    );
  }

  const groupBy = space.boardGroupByFieldId;
  const isCategoryMode = groupBy === CATEGORY_GROUP_TOKEN;

  // Resolve the field that actually stores the value used for grouping.
  // In category mode, that's the "Category" select field on the table; in
  // field mode, it's whatever field the user picked.
  const groupByField: BaseField | null = isCategoryMode
    ? fields.find(
        (f) =>
          (f.type === "select" || f.type === "multi_select") &&
          f.name.toLowerCase().includes("categor"),
      ) ?? null
    : groupBy
      ? fields.find((f) => f.id === groupBy) ?? null
      : null;

  // Columns: in category mode, derived from space.categories. Otherwise
  // from the field's own select options.
  const options: SelectOption[] = isCategoryMode
    ? space.categories.map((c) => ({ id: c.id, label: c.name, color: c.color ?? "#888884" }))
    : groupByField && (groupByField.config.type === "select" || groupByField.config.type === "multi_select")
      ? groupByField.config.options
      : [];

  const canRenderBoard = isCategoryMode
    ? space.categories.length > 0
    : !!groupByField &&
      (groupByField.config.type === "select" || groupByField.config.type === "multi_select");

  if (!canRenderBoard) {
    return (
      <div className="flex flex-col h-full">
        <BoardHeader space={space} spaceId={spaceId} workspaceSlug={workspaceSlug} updateSpace={updateSpace} />
        <div className="flex flex-col items-center justify-center flex-1 text-center p-8">
          <Settings size={32} className="text-text-muted/40 mb-3" />
          <h2 className="text-sm font-medium text-text mb-1">Board view not configured</h2>
          <p className="text-xs text-text-muted mb-4 max-w-sm">
            {isCategoryMode
              ? "Add categories in Settings → Categories to use the category board view."
              : "Pick a group-by field above (or set one in Settings) — must be a select field."}
          </p>
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}/settings`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover no-underline"
          >
            <Settings size={14} /> Open Settings
          </Link>
        </div>
      </div>
    );
  }

  const primaryField = fields.find((f) => f.isPrimary);

  // Cached labels live on linked-mode select fields and let us render
  // orphan ids (e.g. ids saved before the source was switched) with the
  // label they were captured with — instead of dumping those entries into
  // "Uncategorized".
  const cachedLabels: Record<string, string> =
    (groupByField?.config as unknown as { cachedLabels?: Record<string, string> })?.cachedLabels ?? {};

  // Group entries by the field value.
  const groups: Record<string, ProjectedRecord[]> = {};
  const ungrouped: ProjectedRecord[] = [];
  // Mutable extension: any orphan ids referenced by entries become extra
  // columns appended after the active options.
  const extendedOptions: SelectOption[] = [...options];
  const orphanColors = ["#888884", "#A78BFA", "#FB923C", "#34D399", "#60A5FA"];
  const ensureColumn = (id: string) => {
    if (groups[id] !== undefined) return;
    groups[id] = [];
    extendedOptions.push({
      id,
      label: cachedLabels[id] ?? `Unknown (${id.slice(-6)})`,
      color: orphanColors[extendedOptions.length % orphanColors.length]!,
    });
  };
  for (const opt of options) groups[opt.id] = [];
  for (const entry of entries) {
    const val = groupByField ? entry.values[groupByField.id] : undefined;
    if (typeof val === "string" && val.length > 0) {
      ensureColumn(val);
      groups[val]!.push(entry);
    } else if (Array.isArray(val) && val.length > 0) {
      // multi_select: one entry can land in multiple columns
      let placed = false;
      for (const v of val) {
        if (typeof v === "string" && v.length > 0) {
          ensureColumn(v);
          groups[v]!.push(entry);
          placed = true;
        }
      }
      if (!placed) ungrouped.push(entry);
    } else {
      ungrouped.push(entry);
    }
  }

  return (
    <div className="flex flex-col h-full">
      <BoardHeader space={space} spaceId={spaceId} workspaceSlug={workspaceSlug} updateSpace={updateSpace} />

      {/* Same filter bar as the list view — filters carry across list <-> board
          via the query string and are applied server-side (filterParam above). */}
      <EntryFilterBar
        fields={fields}
        contentTypes={space.contentTypes ?? []}
        members={memberOptions}
        state={filterState}
        onChange={setFilterState}
      />

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={(e: DragStartEvent) => setActiveDragId(String(e.active.id))}
        onDragCancel={() => setActiveDragId(null)}
        onDragEnd={(event: DragEndEvent) => {
          setActiveDragId(null);
          if (!groupByField) return;
          const { active, over } = event;
          if (!over) return;
          const draggedId = String(active.id);

          // Resolve the target column id: over.id is either a column id or a card id.
          let targetColumnId: string | null = null;
          const allColumnIds = [...extendedOptions.map((o) => o.id), UNGROUPED_COLUMN_ID];
          if (allColumnIds.includes(String(over.id))) {
            targetColumnId = String(over.id);
          } else {
            // over.id is a card; figure out which column it lives in.
            for (const id of allColumnIds) {
              const list = id === UNGROUPED_COLUMN_ID ? ungrouped : groups[id] ?? [];
              if (list.some((r) => r.id === String(over.id))) {
                targetColumnId = id;
                break;
              }
            }
          }
          if (!targetColumnId) return;

          // Resolve the source column.
          let sourceColumnId: string | null = null;
          for (const id of allColumnIds) {
            const list = id === UNGROUPED_COLUMN_ID ? ungrouped : groups[id] ?? [];
            if (list.some((r) => r.id === draggedId)) {
              sourceColumnId = id;
              break;
            }
          }
          if (!sourceColumnId || sourceColumnId === targetColumnId) return;

          // Compute the new field value.
          const isMulti = groupByField.config.type === "multi_select";
          let nextValue: FieldValue;
          if (targetColumnId === UNGROUPED_COLUMN_ID) {
            nextValue = isMulti ? [] : null;
          } else {
            nextValue = isMulti ? [targetColumnId] : targetColumnId;
          }

          // Must match the query's key EXACTLY — setQueryData does no prefix
          // matching, unlike invalidateQueries. Derived from the same helper the
          // hook uses, with the same opts, so it cannot drift out of sync again.
          const queryKey = spaceEntriesQueryKey(spaceId, { filter: filterParam });
          const previous = qc.getQueryData<RecordsPage>(queryKey);

          // Optimistic cache update so the card jumps immediately.
          qc.setQueryData<RecordsPage | undefined>(queryKey, (prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              items: prev.items.map((r) =>
                r.id === draggedId
                  ? { ...r, values: { ...r.values, [groupByField.id]: nextValue } }
                  : r,
              ),
            };
          });

          patchEntry.mutate(
            { entryId: draggedId, values: { [groupByField.id]: nextValue } },
            {
              onError: () => {
                if (previous) qc.setQueryData(queryKey, previous);
              },
            },
          );
        }}
      >
        <div className="flex-1 overflow-x-auto p-4">
          <div className="flex gap-4 h-full min-h-0">
            {extendedOptions.map((opt) => (
              <BoardColumn
                key={opt.id}
                option={opt}
                entries={groups[opt.id] ?? []}
                primaryField={primaryField}
                fields={fields}
                tags={space.tags ?? []}
                onCardClick={(id) => setEditingEntryId(id)}
                canMove={rights.canEdit}
              />
            ))}
            {ungrouped.length > 0 && (
              <BoardColumn
                option={{ id: UNGROUPED_COLUMN_ID, label: "Uncategorized", color: "#888884" }}
                entries={ungrouped}
                primaryField={primaryField}
                fields={fields}
                tags={space.tags ?? []}
                onCardClick={(id) => setEditingEntryId(id)}
                canMove={rights.canEdit}
              />
            )}
          </div>
        </div>

        <DragOverlay>
          {activeDragId
            ? (() => {
                const entry = entries.find((e) => e.id === activeDragId);
                if (!entry) return null;
                const label = primaryField
                  ? (entry.values[primaryField.id] as string) ?? "Untitled"
                  : "Untitled";
                return (
                  <div className="p-3 bg-bg border border-accent rounded-md shadow-lg w-72 max-w-full">
                    <p className="text-sm text-text font-medium truncate">{label}</p>
                  </div>
                );
              })()
            : null}
        </DragOverlay>
      </DndContext>

      {editingEntry && (
        <SpaceEntryEditDialog
          spaceId={spaceId}
          workspaceId={space.workspaceId}
          entry={editingEntry}
          fields={fields}
          contentTypes={space.contentTypes ?? []}
          canEdit={rights.canEdit(editingEntry)}
          open={!!editingEntry}
          onClose={() => setEditingEntryId(null)}
        />
      )}
    </div>
  );
}

type RecordsPage = { items: ProjectedRecord[]; nextCursor: string | null };

function BoardHeader({
  space,
  spaceId,
  workspaceSlug,
  updateSpace,
}: {
  space: SpaceDTO & { fields: BaseField[]; viewerAccess?: SpaceViewerAccessDTO };
  spaceId: string;
  workspaceSlug: string;
  updateSpace: ReturnType<typeof useUpdateSpace>;
}) {
  const companySlug = useCompanySlug();
  const groupable = space.fields.filter(
    (f) => !f.deletedAt && (f.type === "select" || f.type === "multi_select"),
  );
  const value = space.boardGroupByFieldId ?? "";

  return (
    <div className="flex items-center justify-between px-6 py-4 border-b border-border">
      <div className="flex items-center gap-3 min-w-0">
        <div
          className="w-3 h-3 rounded-full flex-shrink-0"
          style={{ backgroundColor: space.color ?? "var(--color-accent)" }}
        />
        <h1 className="text-lg font-semibold text-text truncate">
          {space.icon && <span className="mr-1">{space.icon}</span>}
          {space.name}
        </h1>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-[10px] uppercase tracking-wide text-text-muted">Group by</label>
        <select
          value={value}
          disabled={!space.viewerAccess?.canManage}
          title={space.viewerAccess?.canManage ? undefined : "Only a manager of this space can change the grouping"}
          onChange={(e) => {
            const next = e.target.value || null;
            updateSpace.mutate({ boardGroupByFieldId: next });
          }}
          className="bg-surface border border-border rounded-md px-2 py-1 text-xs text-text focus:outline-none focus:border-accent"
        >
          <option value="">None</option>
          {space.categories.length > 0 && (
            <option value={CATEGORY_GROUP_TOKEN}>Category</option>
          )}
          {groupable.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
        <div className="flex items-center border border-border rounded-md overflow-hidden text-xs ml-2">
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}`}
            className="px-3 py-1.5 text-text-muted hover:text-text hover:bg-surface-2 no-underline"
          >
            List
          </Link>
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}/board`}
            className="px-3 py-1.5 bg-accent/10 text-accent font-medium no-underline"
          >
            Board
          </Link>
        </div>
        {space.viewerAccess?.canManage && (
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}/settings`}
            className="p-1.5 text-text-muted hover:text-text rounded-md hover:bg-surface-2 transition-colors"
          >
            <Settings size={16} />
          </Link>
        )}
      </div>
    </div>
  );
}

function BoardColumn({
  option,
  entries,
  primaryField,
  fields,
  tags,
  onCardClick,
  canMove,
}: {
  option: SelectOption;
  entries: ProjectedRecord[];
  primaryField: BaseField | undefined;
  fields: BaseField[];
  tags: Array<{ id: string; name: string; color: string | null }>;
  onCardClick: (entryId: string) => void;
  canMove: (entry: ProjectedRecord) => boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: option.id });
  const tagField = fields.find((f) => f.type === "multi_select" && f.name.toLowerCase().includes("tag"));

  return (
    <div
      ref={setNodeRef}
      className={`w-72 flex-shrink-0 flex flex-col bg-surface rounded-lg border transition-colors ${
        isOver ? "border-accent" : "border-border"
      }`}
    >
      <div className="px-3 py-2 border-b border-border flex items-center gap-2">
        <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: option.color }} />
        <span className="text-xs font-semibold text-text">{option.label}</span>
        <span className="text-[10px] text-text-muted ml-auto">{entries.length}</span>
      </div>
      <SortableContext items={entries.map((e) => e.id)} strategy={verticalListSortingStrategy}>
        <div className="flex-1 overflow-y-auto p-2 space-y-2 min-h-[60px]">
          {entries.map((entry) => {
            const title = primaryField
              ? (entry.values[primaryField.id] as string) ?? "Untitled"
              : "Untitled";
            const tagValues = tagField
              ? (entry.values[tagField.id] as string[] | null) ?? []
              : [];
            return (
              <SortableCard
                key={entry.id}
                id={entry.id}
                title={title}
                tagValues={tagValues}
                tags={tags}
                onClick={() => onCardClick(entry.id)}
                canMove={canMove(entry)}
              />
            );
          })}
        </div>
      </SortableContext>
    </div>
  );
}

function SortableCard({
  id,
  title,
  tagValues,
  tags,
  onClick,
  canMove,
}: {
  id: string;
  title: string;
  tagValues: string[];
  tags: Array<{ id: string; name: string; color: string | null }>;
  onClick: () => void;
  canMove: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: !canMove });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
  };
  // Distinguish click from drag using a tiny movement threshold.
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
      className={`p-3 bg-bg border border-border rounded-md hover:border-accent/40 hover:bg-surface-2/30 transition-colors select-none ${canMove ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"}`}
    >
      <p className="text-sm text-text font-medium truncate">{title}</p>
      {tagValues.length > 0 && (
        <div className="flex items-center gap-1 mt-1.5 flex-wrap">
          {tagValues.slice(0, 3).map((tv) => {
            const tag = tags.find((t) => t.id === tv || t.name === tv);
            return (
              <span key={tv} className="text-[10px] px-1 py-0.5 bg-surface-2 rounded text-text-muted">
                {tag?.name ?? tv}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
