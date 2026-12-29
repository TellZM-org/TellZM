"use client";

import { useMemo, useRef, useState } from "react";
import { Bookmark, Check, Lock, Settings2, Users, X } from "lucide-react";
import type {
  BaseField,
  BaseView,
  BaseViewConfig,
  BaseViewPrivacy,
  BaseViewType,
  FilterLeaf,
  FilterTree,
  GroupBy,
  SortSpec,
  SpaceContentTypeDTO,
} from "@axon/shared-types";
import { useBaseViews, useCreateBaseView, useUpdateBaseView } from "../../hooks/useBaseViews";
import {
  buildFilterTree,
  type EntryFilterState,
} from "../../hooks/useEntryFilters";
import { offeredViewTypes, typeConfigFor } from "./savedViewTypes";
import { useFormPublishing } from "../../hooks/usePublishedForms";
import { useIsGuest, useMe } from "../../hooks/useWorkspace";
import { errorText } from "../../lib/api-client";
import { ViewSettingsPanel } from "../base/ViewSettingsPanel";

/**
 * A saved view for a space is an ordinary `BaseView` row over the space's
 * table — no new storage. `privacy` gives personal vs shared views for free.
 *
 * Two parts of the list's state deliberately do not travel in a saved view:
 *  - the content-type filter, because `__contentTypeId` is not a BaseField and
 *    so cannot be a FilterTree leaf (see useEntryFilters);
 *  - the community sorts (hot / most_voted / most_discussed), which rank on
 *    vote and comment tables rather than on a field and have no SortSpec.
 * Both are left untouched when a view is applied rather than being faked.
 */

/** Field sorts the entry list can express as a SortSpec, mirroring the page's
 *  SORT_PRESETS. Any other sort key stores as an empty spec. */
const SORT_SPECS: Record<string, SortSpec> = {
  newest: [{ fieldId: "__createdAt", direction: "desc" }],
  oldest: [{ fieldId: "__createdAt", direction: "asc" }],
};

function sortSpecFor(sortKey: string): SortSpec {
  return SORT_SPECS[sortKey] ?? [];
}

function sortKeyFor(spec: SortSpec | null | undefined): string | null {
  const encoded = JSON.stringify(spec ?? []);
  for (const [key, candidate] of Object.entries(SORT_SPECS)) {
    if (JSON.stringify(candidate) === encoded) return key;
  }
  return null;
}

/** Ids carried by a filter leaf. Stored config is unvalidated JSON, so every
 *  shape other than a string or an array of strings yields nothing. */
function idsOf(value: FilterLeaf["value"]): string[] {
  if (typeof value === "string") return value ? [value] : [];
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string" && v !== "");
  return [];
}

/** Ops whose value is a set of option ids — the only ones an EntryFilterState
 *  bucket can hold. A leaf using anything else is not restorable. */
const RESTORABLE_OPS = new Set<string>(["is_any_of", "is", "is_none_of"]);

/**
 * Map a saved FilterTree back onto field-keyed filter state.
 *
 * Each restorable leaf restores directly onto its own `fieldId`, so a view
 * always reapplies to exactly the fields it was saved against — no role
 * resolution, no chance of a stale view landing on the wrong field. A leaf for
 * a field that no longer exists is harmless: the filter bar only renders
 * filters for live fields, so an orphaned entry is simply never shown.
 */
export function filterStateFromTree(
  tree: FilterTree | null | undefined,
  current: EntryFilterState,
): EntryFilterState {
  // typeIds is preserved, not cleared: the content type filter is not part of
  // the tree and is also driven by the space sidebar's ?type= param.
  const next: EntryFilterState = { fields: {}, typeIds: current.typeIds, dates: {}, negate: {} };
  const children = Array.isArray(tree?.children) ? tree.children : [];
  for (const leaf of children) {
    if (!leaf || !leaf.fieldId) continue;
    // Date-range leaf → dates bucket.
    if (leaf.op === "in_range" && leaf.value && typeof leaf.value === "object" && !Array.isArray(leaf.value)) {
      const { from, to } = leaf.value as { from?: string; to?: string };
      if (from || to) next.dates[leaf.fieldId] = { from: from || undefined, to: to || undefined };
      continue;
    }
    if (!RESTORABLE_OPS.has(leaf.op)) continue;
    const ids = idsOf(leaf.value);
    if (ids.length === 0) continue;
    next.fields[leaf.fieldId] = ids;
    if (leaf.op === "is_none_of") next.negate[leaf.fieldId] = true;
  }
  return next;
}

/** Order-insensitive signature of the parts of a config this bar owns, so
 *  "has the state diverged from the saved view" is a string comparison. */
function canonicalOf(
  filter: FilterTree | null | undefined,
  sort: SortSpec | null | undefined,
  groupBy: GroupBy,
): string {
  const children = Array.isArray(filter?.children) ? filter.children : [];
  const leaves = children
    .map((l) => ({ fieldId: l.fieldId, op: l.op, value: [...idsOf(l.value)].sort() }))
    .filter((l) => l.value.length > 0)
    .sort((a, b) => a.fieldId.localeCompare(b.fieldId));
  return JSON.stringify({ leaves, sort: sort ?? [], groupBy: groupBy?.fieldId ?? null });
}

type Props = {
  workspaceId: string;
  /** The space's BaseTable — a saved view's `source`. */
  tableId: string;
  /** Live fields of that table. A typed view needs one to build its config —
   *  kanban needs a select, calendar a date — so the picker offers only the
   *  types these fields can actually support. */
  fields: BaseField[];
  /** The space's configured view types (space.behaviour.enabledViewTypes).
   *  Intersected with what the fields support, so a type must be both allowed
   *  by config AND buildable to appear. */
  enabledViewTypes: BaseViewType[];
  filterState: EntryFilterState;
  onFilterStateChange: (next: EntryFilterState) => void;
  sortKey: string;
  onSortKeyChange: (next: string) => void;
  groupByFieldId: string;
  onGroupByFieldIdChange: (next: string) => void;
  /** Fires whenever the selection changes, including on clear (null). The page
   *  needs the selected view to decide whether to render through ViewRenderer. */
  onSelectedViewChange?: (view: BaseView | null) => void;
  /** 062 FR-008 — the space's content types, so a form view can declare which
   *  kind of entry it files. Forwarded straight to the settings panel. */
  contentTypes?: SpaceContentTypeDTO[];
  /** Why this person may not make a form of the space public or change a public one. */
  publishRefusal?: string;
};

export function SavedViewBar({
  workspaceId,
  tableId,
  fields,
  enabledViewTypes,
  filterState,
  onFilterStateChange,
  sortKey,
  onSortKeyChange,
  groupByFieldId,
  onGroupByFieldIdChange,
  onSelectedViewChange,
  contentTypes,
  publishRefusal,
}: Props) {
  // 062 — a space's saved views had no settings affordance at all: the panel
  // existed only on the /data route, so a space manager could create a form
  // view but never configure or publish it. FR-001 was unreachable from the
  // place the spec describes it happening.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const viewSettingsButtonRef = useRef<HTMLButtonElement>(null);

  const { data: allViews = [] } = useBaseViews(workspaceId, {
    sourceKind: "custom",
    sourceId: tableId,
  });
  const createView = useCreateBaseView(workspaceId);
  const updateView = useUpdateBaseView(workspaceId);

  const [selectedViewId, setSelectedViewId] = useState<string | null>(null);
  const [isNaming, setIsNaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftPrivacy, setDraftPrivacy] = useState<BaseViewPrivacy>("private");
  const [draftType, setDraftType] = useState<BaseViewType>("list");

  // Every type the engine renders. The bespoke /board route reads
  // space.boardGroupByFieldId directly and persists no BaseView, so a kanban
  // view here collides with nothing.
  const views = allViews;
  // Both gates apply: config says what this space offers, the fields say what
  // is actually constructible. A calendar the config allows but which has no
  // date field to plot would create a view that cannot render.
  const offeredTypes = useMemo(
    () => offeredViewTypes(fields, enabledViewTypes),
    [fields, enabledViewTypes],
  );
  // Keeps the select's value inside its option list. A space whose config
  // excludes "list" would otherwise leave draftType on an unoffered default.
  const effectiveDraftType = offeredTypes.includes(draftType)
    ? draftType
    : offeredTypes[0] ?? "list";
  const selected = views.find((v) => v.id === selectedViewId) ?? null;
  const publishing = useFormPublishing(workspaceId, selected?.id, publishRefusal);
  const isGuest = useIsGuest(workspaceId);
  const { data: me } = useMe();
  const maySetPrivacy = selected !== null && selected.createdById === me?.id;
  const form = selected?.config.typeConfig.type === "form" ? selected.config.typeConfig : null;
  /** A public form is changed only by somebody who may write into the space. */
  const updateRefusal = form?.requiresAuth === false ? publishRefusal : undefined;

  const currentFilter = buildFilterTree(filterState);
  const currentSort = sortSpecFor(sortKey);
  const currentGroupBy: GroupBy = groupByFieldId ? { fieldId: groupByFieldId } : null;
  const currentSignature = canonicalOf(currentFilter, currentSort, currentGroupBy);

  const diverged =
    !!selected &&
    canonicalOf(selected.config.filter, selected.config.sort, selected.config.groupBy) !==
      currentSignature;

  const applyView = (view: BaseView) => {
    setSelectedViewId(view.id);
    onSelectedViewChange?.(view);
    setIsNaming(false);
    onFilterStateChange(filterStateFromTree(view.config.filter, filterState));
    // An unrepresentable sort (a community sort was active when the view was
    // saved) leaves the current sort alone rather than resetting it.
    const key = sortKeyFor(view.config.sort);
    if (key) onSortKeyChange(key);
    onGroupByFieldIdChange(view.config.groupBy?.fieldId ?? "");
  };

  const handleCreate = () => {
    const name = draftName.trim();
    if (!name || createView.isPending) return;
    // Null only if the space lacks the field this type requires, and the
    // picker does not offer those — so this is a guard, not a path.
    const typeConfig = typeConfigFor(effectiveDraftType, fields);
    if (!typeConfig) return;
    const config: BaseViewConfig = {
      filter: currentFilter,
      sort: currentSort,
      groupBy: currentGroupBy,
      visibleFieldIds: [],
      typeConfig,
    };
    createView.mutate(
      { source: { kind: "custom", id: tableId }, name, type: effectiveDraftType, config },
      {
        onSuccess: (view) => {
          setSelectedViewId(view.id);
          setIsNaming(false);
          setDraftName("");
          // Views are created private; sharing is a separate patch, which is
          // the only route the API exposes for privacy.
          if (draftPrivacy === "workspace") {
            updateView.mutate({ viewId: view.id, patch: { privacy: "workspace" } });
          }
          setDraftPrivacy("private");
          setDraftType("list");
        },
      },
    );
  };

  const handleUpdate = () => {
    if (!selected || updateView.isPending) return;
    updateView.mutate({
      viewId: selected.id,
      // Spread the stored config so anything this bar does not own —
      // visibleFieldIds, typeConfig — survives the update.
      patch: {
        config: {
          ...selected.config,
          filter: currentFilter,
          sort: currentSort,
          groupBy: currentGroupBy,
        },
      },
    });
  };

  const togglePrivacy = () => {
    if (!selected || updateView.isPending) return;
    updateView.mutate({
      viewId: selected.id,
      patch: { privacy: selected.privacy === "workspace" ? "private" : "workspace" },
    });
  };

  return (
    <div className="flex items-center gap-2 flex-wrap px-6 py-2 border-b border-border bg-bg">
      <Bookmark size={13} className="text-text-muted flex-shrink-0" />

      {views.length === 0 && !isNaming && (
        <span className="text-xs text-text-muted">No saved views yet.</span>
      )}

      {views.map((view) => {
        const isSelected = view.id === selectedViewId;
        return (
          <span
            key={view.id}
            className={`inline-flex items-center gap-1 pl-2 pr-1 py-0.5 text-xs rounded-full border transition-colors ${
              isSelected
                ? "bg-accent/10 text-accent border-accent/20"
                : "text-text-muted border-border hover:text-text hover:bg-surface-2"
            }`}
          >
            <button
              type="button"
              onClick={() => applyView(view)}
              aria-pressed={isSelected}
              title={isSelected ? "Reset to the saved view" : `Apply "${view.name}"`}
              className="flex items-center gap-1 bg-transparent border-0 p-0 text-inherit cursor-pointer"
            >
              {view.privacy === "workspace" ? <Users size={11} /> : <Lock size={11} />}
              {view.name}
              {/* With mixed types in one bar, the name alone is ambiguous. */}
              {view.type !== "list" && (
                <span className="text-[9px] uppercase tracking-wide opacity-70">
                  {view.type}
                </span>
              )}
            </button>
            {isSelected && (
              <button
                type="button"
                onClick={() => {
                  setSelectedViewId(null);
                  onSelectedViewChange?.(null);
                }}
                aria-label={`Deselect ${view.name}`}
                className="hover:text-accent-hover transition-colors"
              >
                <X size={11} />
              </button>
            )}
          </span>
        );
      })}

      <div className="flex items-center gap-2 ml-auto">
        {selected && (
          <button
            type="button"
            onClick={togglePrivacy}
            disabled={updateView.isPending || !maySetPrivacy}
            className="flex items-center gap-1 text-xs text-text-muted hover:text-text disabled:opacity-50 transition-colors"
            title={
              !maySetPrivacy
                ? "Only the person who made this view can share it or make it private"
                : selected.privacy === "workspace"
                ? "Shared with the workspace — make it private"
                : "Private to you — share with the workspace"
            }
          >
            {selected.privacy === "workspace" ? <Users size={12} /> : <Lock size={12} />}
            {selected.privacy === "workspace" ? "Shared" : "Private"}
          </button>
        )}

        {isGuest ? null : isNaming ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleCreate();
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setIsNaming(false);
              }}
              placeholder="View name"
              autoFocus
              className="px-2 py-1 text-xs bg-surface border border-border rounded text-text placeholder:text-text-muted outline-none focus:border-accent/50"
            />
            <select
              value={effectiveDraftType}
              onChange={(e) => setDraftType(e.target.value as BaseViewType)}
              className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none"
              aria-label="View type"
            >
              {/* Only types this space's fields can support — a kanban with no
                  select field to group by is not a valid view. */}
              {offeredTypes.map((t) => (
                <option key={t} value={t}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </option>
              ))}
            </select>
            <select
              value={draftPrivacy}
              onChange={(e) =>
                setDraftPrivacy(e.target.value === "workspace" ? "workspace" : "private")
              }
              className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none"
              aria-label="View visibility"
            >
              <option value="private">Only me</option>
              <option value="workspace">Workspace</option>
            </select>
            <button
              type="submit"
              disabled={!draftName.trim() || createView.isPending}
              className="flex items-center gap-1 px-2 py-1 text-xs bg-accent hover:bg-accent-hover text-white rounded disabled:opacity-50 transition-colors"
            >
              <Check size={12} /> {createView.isPending ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              onClick={() => setIsNaming(false)}
              className="px-2 py-1 text-xs text-text-muted hover:text-text"
            >
              Cancel
            </button>
          </form>
        ) : selected && !diverged ? (
          <button
            ref={viewSettingsButtonRef}
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="View settings — fields, form, publishing"
            aria-label="View settings"
            className="px-2 py-1 text-xs text-text-muted hover:text-text inline-flex items-center gap-1"
          >
            <Settings2 size={12} />
            Settings
          </button>
        ) : selected && diverged ? (
          <>
            <button
              type="button"
              onClick={handleUpdate}
              disabled={updateView.isPending || updateRefusal !== undefined}
              title={updateRefusal}
              className="px-2 py-1 text-xs bg-accent hover:bg-accent-hover text-white rounded disabled:opacity-50 transition-colors"
            >
              {updateView.isPending ? "Updating…" : "Update view"}
            </button>
            <button
              type="button"
              onClick={() => {
                setDraftName("");
                setIsNaming(true);
              }}
              className="text-xs text-text-muted hover:text-text transition-colors"
            >
              Save as new
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraftName("");
              setIsNaming(true);
            }}
            className="px-2 py-1 text-xs text-text-muted border border-border rounded hover:text-text hover:bg-surface-2 transition-colors"
          >
            Save view
          </button>
        )}

        {(createView.isError || updateView.isError) && (
          <span role="alert" className="text-xs text-danger">
            {errorText(createView.error ?? updateView.error, "Couldn't save — try again.")}
          </span>
        )}
      </div>

      {selected && (
        <ViewSettingsPanel
          view={selected}
          fields={fields}
          workspaceId={workspaceId}
          contentTypes={contentTypes}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          restoreFocusFallbackRef={viewSettingsButtonRef}
          onSave={async ({ config }) => {
            await updateView.mutateAsync({ viewId: selected.id, patch: { config } });
          }}
          publishing={publishing}
        />
      )}
    </div>
  );
}
