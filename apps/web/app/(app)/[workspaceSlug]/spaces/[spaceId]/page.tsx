"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Plus,
  Loader2,
  Settings,
  MessageSquare,
  Clock,
  X,
  Search,
  Trash2,
  Pencil,
  Globe,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";

/**
 * 062 FR-007a — read the public-submission marker off an entry.
 *
 * A guard rather than a cast: `values` is a union of every field type, and
 * asserting through it would compile while silently returning nonsense for any
 * entry that happened to hold a differently-shaped value under this key.
 * Returns null for an entry a member created.
 */
function readPublicSubmission(values: Record<string, unknown>): { formName: string | null } | null {
  const raw = values["__publicSubmission"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const formName = (raw as { formName?: unknown }).formName;
  return { formName: typeof formName === "string" ? formName : null };
}
import { personName } from "../../../../../src/lib/person-name";
import {
  useSpace,
  useSpaceRights,
  useSpaceEntries,
  useCreateSpaceEntry,
  useDeleteSpaceEntry,
  usePatchSpaceEntry,
  useSpaceComments,
  useAddSpaceComment,
  useUpdateSpaceComment,
  useDeleteSpaceComment,
  useEntryActivity,
} from "../../../../../src/hooks/useSpaces";
import type {
  BaseField,
  BaseView,
  FieldValue,
  ProjectedRecord,
  SpaceContentTypeDTO,
  SpaceCommentDTO,
} from "@axon/shared-types";
import { CellEditor } from "../../../../../src/components/base/CellEditor";
import { toAttachmentList } from "../../../../../src/components/base/MediaCell";
import { SpaceVoteButton } from "../../../../../src/components/spaces/SpaceVoteButton";
import { SpaceReactions } from "../../../../../src/components/spaces/SpaceReactions";
import { SpaceSortSelector } from "../../../../../src/components/spaces/SpaceSortSelector";
import { ShareEntryButton } from "../../../../../src/components/spaces/SpaceEntryEditDialog";
import { SpaceCommentBox } from "../../../../../src/components/spaces/SpaceCommentBox";
import { applyContentTypeOverride, visibleFieldIdsFor } from "../../../../../src/components/spaces/contentTypeOverrides";
import { useEntryUrlParam } from "../../../../../src/hooks/useEntryUrlParam";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { useMe, useWorkspaceMembers } from "../../../../../src/hooks/useWorkspace";
import { useLayoutStore } from "../../../../../src/stores/layout.store";
import { isTiptapDoc, readTiptapDoc, richTextToPlain } from "../../../../../src/lib/rich-text";
import { resolveEntryFieldRoles } from "../../../../../src/components/spaces/entryFieldRoles";
import { useEntryFilters, buildFilterTree } from "../../../../../src/hooks/useEntryFilters";
import { EntryFilterBar } from "../../../../../src/components/spaces/EntryFilterBar";
import { NO_CONTRIBUTOR } from "../../../../../src/lib/right-reasons";
import { SavedViewBar } from "../../../../../src/components/spaces/SavedViewBar";
import { ViewRenderer } from "../../../../../src/components/base/ViewRenderer";

// ─── Sort presets ──────────────────────────────────────────
// Two kinds of sort, and they travel to the API by different routes.
//
// newest/oldest are plain field sorts, expressible as a SortSpec.
// hot/most_voted/most_discussed rank on vote and comment data that lives in
// separate tables and is not a field at all, so the server ranks those.
// All three used to be mapped to the same "__createdAt desc" spec as `newest`,
// which is why picking "Most Voted" appeared to do nothing.
const SORT_PRESETS: Record<string, string> = {
  // "Last interaction" — most recently touched entry first (the entry's
  // updatedAt). This is the default sort.
  last_interaction: JSON.stringify([{ fieldId: "__updatedAt", direction: "desc" }]),
  newest: JSON.stringify([{ fieldId: "__createdAt", direction: "desc" }]),
  oldest: JSON.stringify([{ fieldId: "__createdAt", direction: "asc" }]),
};

const COMMUNITY_SORTS = new Set(["hot", "most_voted", "most_discussed"]);

export default function SpaceDetailPage() {
  const companySlug = useCompanySlug();
  const params = useParams<{ workspaceSlug: string; spaceId: string }>();
  const searchParams = useSearchParams();
  const spaceId = params?.spaceId ?? "";
  const workspaceSlug = params?.workspaceSlug ?? "";

  // Filters from URL (set by layout sidebar)
  const contentTypeFilter = searchParams.get("type");
  const categoryFilter = searchParams.get("category");

  // Local state
  const [sortKey, setSortKey] = useState("last_interaction");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEntryId, setSelectedEntryId] = useEntryUrlParam();
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Data hooks
  const { data: space, isLoading: spaceLoading } = useSpace(spaceId || undefined);
  const rights = useSpaceRights(spaceId || undefined);
  const isCommunitySort = COMMUNITY_SORTS.has(sortKey);
  const sortSpec = isCommunitySort ? undefined : (SORT_PRESETS[sortKey] ?? SORT_PRESETS.last_interaction);
  const fields = space?.fields ?? [];
  const contentTypes = space?.contentTypes ?? [];
  const { data: members } = useWorkspaceMembers(space?.workspaceId);
  const memberOptions = (members ?? [])
    .filter((m) => m.isActive)
    .map((m) => ({ id: m.userId, label: personName(m.user) }));
  const [filterState, setFilterState] = useEntryFilters();
  // Seed the space's configured default filters on a clean open (no filter in
  // the URL yet), once. An explicit deep-link with filters is respected.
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
  const roles = resolveEntryFieldRoles(fields, null, space?.boardGroupByFieldId);
  const filterTree = buildFilterTree(filterState);
  const filterParam = filterTree.children.length > 0 ? JSON.stringify(filterTree) : undefined;
  const { data: entriesPage, isLoading: entriesLoading } = useSpaceEntries(
    spaceId || undefined,
    { sort: sortSpec, communitySort: isCommunitySort ? sortKey : undefined, filter: filterParam },
  );
  const deleteEntry = useDeleteSpaceEntry(spaceId);
  const patchEntryFromView = usePatchSpaceEntry(spaceId);
  // The saved view currently applied. Only a non-list type changes rendering;
  // list views and no selection keep the hand-rolled entry list below.
  const [selectedView, setSelectedView] = useState<BaseView | null>(null);

  const categories = space?.categories ?? [];
  const entries = entriesPage?.items ?? [];
  const primaryField = fields.find((f) => f.isPrimary);

  // Filter entries client-side by type, category, and search
  const filteredEntries = useMemo(() => {
    let result = entries;

    if (contentTypeFilter) {
      result = result.filter(
        (e) => (e.values["__contentTypeId"] as string | undefined) === contentTypeFilter,
      );
    }

    if (filterState.typeIds.length > 0) {
      result = result.filter((e) =>
        filterState.typeIds.includes((e.values["__contentTypeId"] as string) ?? ""),
      );
    }

    if (categoryFilter) {
      const categoryField = fields.find(
        (f) => f.type === "select" && f.name.toLowerCase().includes("categor"),
      );
      if (categoryField) {
        result = result.filter(
          (e) => (e.values[categoryField.id] as string | undefined) === categoryFilter,
        );
      }
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((e) => {
        if (!primaryField) return true;
        const title = (e.values[primaryField.id] as string) ?? "";
        return title.toLowerCase().includes(q);
      });
    }

    return result;
  }, [entries, contentTypeFilter, filterState.typeIds, categoryFilter, searchQuery, fields, primaryField]);

  // Grouping is local presentation only — the server always returns a flat
  // page regardless of this state, so nothing here travels in the request.
  const [groupByFieldId, setGroupByFieldId] = useState<string>("");

  const groupedEntries = useMemo(() => {
    if (!groupByFieldId) return null;
    const field = fields.find((f) => f.id === groupByFieldId);
    if (!field) return null;

    const labelFor = (v: unknown): string => {
      if (v === null || v === undefined || v === "") return "None";
      if (field.config.type === "select" && typeof v === "string") {
        return field.config.options.find((o) => o.id === v)?.label ?? v;
      }
      if (typeof v === "object" && v && "userId" in v) return "Assigned";
      return String(v);
    };

    const groups = new Map<string, typeof filteredEntries>();
    for (const e of filteredEntries) {
      const key = labelFor(e.values[groupByFieldId]);
      const bucket = groups.get(key);
      if (bucket) bucket.push(e);
      else groups.set(key, [e]);
    }
    // "None" last: an empty bucket is the least interesting thing on screen.
    return [...groups.entries()].sort(([a], [b]) =>
      a === "None" ? 1 : b === "None" ? -1 : a.localeCompare(b),
    );
  }, [groupByFieldId, filteredEntries, fields]);

  // An open entry takes the whole page: the platform sidebar collapses and the
  // space sidebar hides. Cleared on unmount so navigating away never strands
  // the shell in a collapsed state.
  const setContentFocus = useLayoutStore((st) => st.setContentFocus);
  useEffect(() => {
    setContentFocus(!!selectedEntryId);
    return () => setContentFocus(false);
  }, [selectedEntryId, setContentFocus]);

  // Close detail panel on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showCreateModal) setShowCreateModal(false);
        else if (selectedEntryId) setSelectedEntryId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedEntryId, showCreateModal]);

  // Resolve filter labels for chips
  const activeContentTypeName = contentTypeFilter
    ? contentTypes.find((ct) => ct.id === contentTypeFilter)?.name
    : null;
  const activeCategoryName = categoryFilter
    ? categories.find((c) => c.id === categoryFilter)?.name
    : null;

  if (spaceLoading) {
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

  // Per-space terminology. Placed AFTER the !space guard so `space` is narrowed
  // to non-null. Total after resolveSpaceBehaviour, so no fallback is needed.
  // Only user-visible copy uses these — identifiers, query keys and the
  // ?entry= param keep their names.
  const { itemNoun, itemNounPlural } = space.behaviour;
  const itemNounLower = itemNoun.toLowerCase();
  const itemNounPluralLower = itemNounPlural.toLowerCase();

  const currentEntry = selectedEntryId
    ? entries.find((e) => e.id === selectedEntryId)
    : null;

  return (
    <div className="flex h-full relative">
      {/* Main column */}
      <div
        className={`flex flex-col h-full min-w-0 transition-all duration-200 ${
          // An open entry owns the page, so the list is hidden at every width.
          // Escape or the panel's close button brings it back.
          currentEntry ? "hidden" : "w-full"
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-3 border-b border-border bg-bg">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-3 h-3 rounded-full flex-shrink-0"
              style={{ backgroundColor: space.color ?? "var(--color-accent)" }}
            />
            <div className="min-w-0">
              <h1 className="text-lg font-semibold text-text truncate">
                {space.icon && <span className="mr-1">{space.icon}</span>}
                {space.name}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* View tabs */}
            <div className="flex items-center border border-border rounded-md overflow-hidden text-xs">
              <Link
                href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}`}
                className="px-3 py-1.5 bg-accent/10 text-accent font-medium no-underline"
              >
                List
              </Link>
              <Link
                href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}/board`}
                className="px-3 py-1.5 text-text-muted hover:text-text hover:bg-surface-2 no-underline"
              >
                Board
              </Link>
            </div>

            {rights.canContribute && (
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md transition-colors"
              >
                <Plus size={14} /> New {itemNoun}
              </button>
            )}

            {rights.canManage && (
              <Link
                href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}/settings`}
                className="p-1.5 text-text-muted hover:text-text rounded-md hover:bg-surface-2 transition-colors"
              >
                <Settings size={16} />
              </Link>
            )}
          </div>
        </div>

        {/* Saved views — BaseView rows over the space's table */}
        <SavedViewBar
          workspaceId={space.workspaceId}
          tableId={space.tableId}
          fields={fields}
          enabledViewTypes={space.behaviour.enabledViewTypes}
          contentTypes={contentTypes}
          publishRefusal={rights.canContribute ? undefined : NO_CONTRIBUTOR}
          onSelectedViewChange={setSelectedView}
          filterState={filterState}
          onFilterStateChange={setFilterState}
          sortKey={sortKey}
          onSortKeyChange={setSortKey}
          groupByFieldId={groupByFieldId}
          onGroupByFieldIdChange={setGroupByFieldId}
        />

        {/* Filter bar */}
        <EntryFilterBar
          fields={fields}
          contentTypes={contentTypes}
          members={memberOptions}
          state={filterState}
          onChange={setFilterState}
        />

        {/* Toolbar: Search + Sort */}
        <div className="flex items-center gap-3 px-6 py-2 border-b border-border bg-bg">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 max-w-sm">
              <Search
                size={14}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
              />
              <input
                type="text"
                placeholder="Search entries..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 text-sm bg-surface border border-border rounded-md text-text placeholder:text-text-muted outline-none focus:border-accent/50 transition-colors"
              />
            </div>
          </div>
          <select
            value={groupByFieldId}
            onChange={(e) => setGroupByFieldId(e.target.value)}
            className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none"
          >
            <option value="">No grouping</option>
            {roles.status && <option value={roles.status.id}>Group by {roles.status.name}</option>}
            {roles.priority && <option value={roles.priority.id}>Group by {roles.priority.name}</option>}
            {roles.assignee && <option value={roles.assignee.id}>Group by {roles.assignee.name}</option>}
          </select>
          <SpaceSortSelector value={sortKey} onChange={setSortKey} />
          <span className="text-xs text-text-muted tabular-nums">
            {filteredEntries.length}{" "}
            {filteredEntries.length === 1 ? itemNounLower : itemNounPluralLower}
          </span>
        </div>

        {/* Active filter chips */}
        {(activeContentTypeName || activeCategoryName) && (
          <div className="flex items-center gap-2 px-6 py-2 border-b border-border bg-surface/30">
            <span className="text-xs text-text-muted">Filters:</span>
            {activeContentTypeName && (
              <FilterChip
                label={`Type: ${activeContentTypeName}`}
                onClear={() => {
                  const p = new URLSearchParams(searchParams.toString());
                  p.delete("type");
                  window.history.replaceState(null, "", `?${p.toString()}`);
                  // Force re-render by clearing — the layout handles the real state
                  window.location.search = p.toString();
                }}
              />
            )}
            {activeCategoryName && (
              <FilterChip
                label={`Category: ${activeCategoryName}`}
                onClear={() => {
                  const p = new URLSearchParams(searchParams.toString());
                  p.delete("category");
                  window.location.search = p.toString();
                }}
              />
            )}
          </div>
        )}

        {/* Entry list */}
        <div className="flex-1 overflow-y-auto">
          {entriesLoading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="animate-spin text-text-muted" />
            </div>
          ) : selectedView && selectedView.type !== "list" ? (
            // A typed view renders through the same engine the data tables use.
            // filteredEntries is passed rather than raw entries because the
            // page applies the content-type filter, which keys on
            // __contentTypeId — not a BaseField, so it cannot live in
            // view.config.filter. ViewRenderer then applies the view's own
            // filter on top; the two compose.
            <ViewRenderer
              view={selectedView}
              fields={fields}
              records={filteredEntries}
              workspaceId={space.workspaceId}
              searchQuery={searchQuery}
              onRecordOpen={(record) => setSelectedEntryId(record.id)}
              onRecordPatch={(recordId, values) =>
                patchEntryFromView.mutate({ entryId: recordId, values })
              }
              onRecordDelete={(recordId) => {
                if (selectedEntryId === recordId) setSelectedEntryId(null);
                deleteEntry.mutate(recordId);
              }}
            />
          ) : filteredEntries.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 text-center">
              <MessageSquare size={48} className="text-text-muted/30 mb-4" />
              <h2 className="text-lg font-medium text-text mb-1">
                {entries.length === 0
                  ? `No ${itemNounPluralLower} yet`
                  : `No matching ${itemNounPluralLower}`}
              </h2>
              <p className="text-sm text-text-muted mb-4">
                {entries.length === 0
                  ? `Add your first ${itemNounLower} to this space.`
                  : "Try adjusting your filters or search."}
              </p>
              {entries.length === 0 && rights.canContribute && (
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="flex items-center gap-1.5 px-4 py-2 text-sm bg-accent hover:bg-accent-hover text-white rounded-md transition-colors"
                >
                  <Plus size={14} /> New {itemNoun}
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {groupedEntries
                ? groupedEntries.map(([label, items]) => (
                    <div key={label}>
                      <div className="sticky top-0 z-10 px-6 py-1.5 bg-surface-2/80 backdrop-blur text-[11px] font-medium text-text-muted flex items-center gap-2">
                        {label}
                        <span className="text-text-muted/70">{items.length}</span>
                      </div>
                      {items.map((entry) => (
                        <EntryRow
                          key={entry.id}
                          entry={entry}
                          fields={fields}
                          contentTypes={contentTypes}
                          categories={categories}
                          spaceId={spaceId}
                          primaryField={primaryField ?? null}
                          statusFieldId={space?.boardGroupByFieldId ?? null}
                          isSelected={selectedEntryId === entry.id}
                          onClick={() =>
                            setSelectedEntryId(selectedEntryId === entry.id ? null : entry.id)
                          }
                          canDelete={rights.canDelete(entry)}
                          onDelete={() => {
                            if (selectedEntryId === entry.id) setSelectedEntryId(null);
                            deleteEntry.mutate(entry.id);
                          }}
                        />
                      ))}
                    </div>
                  ))
                : filteredEntries.map((entry) => (
                    <EntryRow
                      key={entry.id}
                      entry={entry}
                      fields={fields}
                      contentTypes={contentTypes}
                      categories={categories}
                      spaceId={spaceId}
                      primaryField={primaryField ?? null}
                      statusFieldId={space?.boardGroupByFieldId ?? null}
                      isSelected={selectedEntryId === entry.id}
                      onClick={() =>
                        setSelectedEntryId(selectedEntryId === entry.id ? null : entry.id)
                      }
                      canDelete={rights.canDelete(entry)}
                      onDelete={() => {
                        if (selectedEntryId === entry.id) setSelectedEntryId(null);
                        deleteEntry.mutate(entry.id);
                      }}
                    />
                  ))}
            </div>
          )}
        </div>
      </div>

      {/* Right-side detail panel */}
      {currentEntry && (
        <EntryDetailPanel
          entry={currentEntry}
          fields={fields}
          contentTypes={contentTypes}
          categories={categories}
          spaceId={spaceId}
          workspaceId={space.workspaceId}
          primaryField={primaryField ?? null}
          canEdit={rights.canEdit(currentEntry)}
          canComment={rights.canContribute}
          onClose={() => setSelectedEntryId(null)}
        />
      )}

      {/* Create modal */}
      {showCreateModal && (
        <CreateEntryModal
          itemNoun={itemNoun}
          spaceId={spaceId}
          workspaceId={space.workspaceId}
          fields={fields}
          contentTypes={contentTypes}
          onClose={() => setShowCreateModal(false)}
        />
      )}
    </div>
  );
}

// ─── Filter Chip ──────────────────────────────────────────

function FilterChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-accent/10 text-accent rounded-full border border-accent/20">
      {label}
      <button
        type="button"
        onClick={onClear}
        className="hover:text-accent-hover transition-colors"
      >
        <X size={12} />
      </button>
    </span>
  );
}

// ─── Entry Row ────────────────────────────────────────────

function EntryRow({
  entry,
  fields,
  contentTypes,
  categories,
  spaceId,
  primaryField,
  statusFieldId,
  isSelected,
  onClick,
  onDelete,
  canDelete,
}: {
  entry: ProjectedRecord;
  fields: BaseField[];
  contentTypes: SpaceContentTypeDTO[];
  categories: Array<{ id: string; name: string; color?: string }>;
  spaceId: string;
  primaryField: BaseField | null;
  statusFieldId: string | null;
  isSelected: boolean;
  onClick: () => void;
  onDelete: () => void;
  canDelete: boolean;
}) {
  const title = primaryField
    ? (entry.values[primaryField.id] as string) ?? "Untitled"
    : "Untitled";
  const entryTypeId = entry.values["__contentTypeId"] as string | undefined;
  const entryType = entryTypeId
    ? contentTypes.find((ct) => ct.id === entryTypeId)
    : null;

  const roles = resolveEntryFieldRoles(fields, entryType ?? null, statusFieldId);

  const statusOption = (() => {
    if (!roles.status || roles.status.config.type !== "select") return null;
    const raw = entry.values[roles.status.id];
    if (typeof raw !== "string") return null;
    return roles.status.config.options.find((o) => o.id === raw) ?? null;
  })();

  const assigneeUserId = (() => {
    if (!roles.assignee) return null;
    const raw = entry.values[roles.assignee.id];
    if (raw && typeof raw === "object" && "userId" in raw) {
      const v = (raw as { userId?: unknown }).userId;
      return typeof v === "string" ? v : null;
    }
    return null;
  })();
  // Server enrichment resolves the assigned user's real name; fall back to
  // an id-derived letter for a record the enrichment missed (e.g. a page
  // fetched before this rolled out, or a deleted user).
  const assigneeName = entry.values["__assigneeName"] as string | undefined;
  const createdByName = entry.values["__createdByName"] as string | undefined;
  // 062 FR-007a — a public submission is stored against the PUBLISHER, so the
  // creator alone reads as "my colleague wrote this". This marker is the only
  // thing that says a stranger filed it, which is why it renders in the same
  // place as the creator rather than somewhere quieter.
  const publicSubmission = readPublicSubmission(entry.values);

  // Category
  const categoryField = fields.find(
    (f) => f.type === "select" && f.name.toLowerCase().includes("categor"),
  );
  const categoryValue = categoryField
    ? (entry.values[categoryField.id] as string)
    : null;
  const category = categoryValue
    ? categories.find((c) => c.id === categoryValue || c.name === categoryValue)
    : null;

  // Description preview (find first long_text or text field that isn't primary)
  const descField = fields.find(
    (f) =>
      !f.isPrimary &&
      (f.type === "long_text" || f.type === "text") &&
      !f.deletedAt,
  );
  // 120 chars was sized for a single clipped line. The preview now wraps to
  // three, so cut at a length that can actually fill them and mark the cut
  // with an ellipsis — otherwise the text simply stopped mid-word with no
  // indication there was more.
  const descPreview = (() => {
    const raw = descField ? entry.values[descField.id] : null;
    const text = richTextToPlain(raw).trim();
    if (!text) return null;
    return text.length > 280 ? `${text.slice(0, 280)}…` : text;
  })();

  // First image across the entry's media fields — shown as a list thumbnail.
  const mediaThumb = (() => {
    for (const f of fields) {
      if (f.type !== "attachment" || f.deletedAt) continue;
      const item = toAttachmentList(entry.values[f.id] ?? null).find(
        (a) => a.mimeType?.startsWith("image/") ?? /\.(png|jpe?g|gif|webp)$/i.test(a.filename),
      );
      if (item) return item;
    }
    return null;
  })();

  // Vote data from entry values (if populated by server)
  const score = (entry.values["__voteScore"] as number) ?? 0;
  const userVote = (entry.values["__userVote"] as "up" | "down" | null) ?? null;

  // Reaction data
  const reactionCounts =
    ((entry.values["__reactionCounts"] as unknown) as Record<string, number>) ?? {};
  const userReactions =
    ((entry.values["__userReactions"] as unknown) as string[]) ?? [];

  // Comment count
  const commentCount = (entry.values["__commentCount"] as unknown as number) ?? 0;

  return (
    <div
      onClick={onClick}
      className={`group flex items-start gap-3 px-6 py-3 cursor-pointer transition-colors ${
        isSelected
          ? "bg-accent/5 border-l-2 border-l-accent"
          : "hover:bg-surface-2/50 border-l-2 border-l-transparent"
      }`}
    >
      {/* Vote column */}
      <div
        className="flex-shrink-0 pt-0.5"
        onClick={(e) => e.stopPropagation()}
      >
        <SpaceVoteButton
          spaceId={spaceId}
          entryId={entry.id}
          score={score}
          userVote={userVote}
        />
      </div>

      {/* Media thumbnail */}
      {mediaThumb && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={mediaThumb.url}
          alt=""
          className="flex-shrink-0 w-12 h-12 rounded-md object-cover border border-border"
        />
      )}

      {/* Content column */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <span className="text-sm font-medium text-text truncate">{title}</span>
          {entryType && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded font-medium border flex-shrink-0"
              style={{
                borderColor: entryType.color
                  ? `${entryType.color}40`
                  : "var(--color-border)",
                color: entryType.color ?? "var(--color-text-muted)",
              }}
            >
              {entryType.name}
            </span>
          )}
          {category && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded font-medium flex-shrink-0"
              style={{
                backgroundColor: category.color
                  ? `${category.color}20`
                  : "var(--color-surface-2)",
                color: category.color ?? "var(--color-text-muted)",
              }}
            >
              {category.name}
            </span>
          )}
        </div>

        {descPreview && (
          // Wraps rather than clipping to one line. `line-clamp-3` bounds the
          // row so a long entry cannot dominate the list, and `break-words`
          // makes an unbroken run (a pasted URL) wrap instead of overflowing
          // the card — `truncate` used to hide that by clipping everything.
          <p className="text-xs text-text-muted line-clamp-3 break-words mb-1">
            {descPreview}
          </p>
        )}

        {/* Meta row: reactions, comments, time */}
        <div className="flex items-center gap-3 text-[11px] text-text-muted">
          {Object.keys(reactionCounts).length > 0 && (
            <div
              className="flex items-center gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <SpaceReactions
                spaceId={spaceId}
                entryId={entry.id}
                counts={reactionCounts}
                userReactions={userReactions}
              />
            </div>
          )}

          {statusOption && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded font-medium"
              style={{
                backgroundColor: statusOption.color ? `${statusOption.color}22` : "transparent",
                color: statusOption.color ?? "var(--color-text-muted)",
              }}
            >
              {statusOption.label}
            </span>
          )}
          {assigneeUserId && (
            <span
              className="w-4 h-4 rounded-full bg-accent/20 text-accent text-[9px] font-semibold flex items-center justify-center"
              title={assigneeName ?? "Assignee"}
            >
              {(assigneeName ?? assigneeUserId).slice(0, 1).toUpperCase()}
            </span>
          )}
          {commentCount > 0 && (
            <span className="flex items-center gap-1">
              <MessageSquare size={11} />
              {commentCount} {commentCount === 1 ? "comment" : "comments"}
            </span>
          )}

          <span className="flex items-center gap-1">
            <Clock size={11} />
            {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
            {/* Resolved server-side in the same batch as the assignee name.
                Omitted rather than guessed at when the creator can't be
                resolved (e.g. a deleted user). */}
            {createdByName && (
              <span className="text-text-muted">by {createdByName}</span>
            )}
            {publicSubmission && (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-px rounded bg-info/15 text-info text-[10px] font-medium"
                title={
                  publicSubmission.formName
                    ? `Submitted through the public form "${publicSubmission.formName}"`
                    : "Submitted through a public form"
                }
              >
                <Globe size={9} />
                Public form
              </span>
            )}
          </span>
        </div>
      </div>

      {canDelete && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="flex-shrink-0 p-1 text-text-muted hover:text-danger opacity-0 group-hover:opacity-100 transition-opacity rounded hover:bg-surface-2"
          title="Delete entry"
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}

// ─── Entry Detail Panel (right side, 50% width) ──────────

/**
 * A field that is not permanently in edit state.
 *
 * Every field used to render a live CellEditor inside a bordered box, so an
 * entry never looked saved — the description sat in an editor with its toolbar
 * showing from the moment the panel opened. This renders the saved value and
 * switches to the editor only when the field is actually being edited.
 *
 * Two activation styles, because the two kinds of field want different things:
 *  - Rich text takes an explicit Edit, and a Done that puts the toolbar away.
 *    Long-form prose should not flip into an editor because a click landed on it.
 *  - Everything else activates on click or keyboard focus and returns to the
 *    saved view once committed, which is the quickest path for a one-value edit.
 */
function EditableFieldRow({
  field,
  label,
  value,
  readOnly,
  workspaceId,
  recordId,
  onCommit,
}: {
  field: BaseField;
  label: string;
  value: FieldValue;
  readOnly: boolean;
  // Optional to match CellEditor, which treats it as optional context.
  workspaceId: string | undefined;
  recordId: string;
  onCommit: (v: FieldValue) => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const isRichText = field.type === "rich_text";
  // Rich-text edits are buffered here and only committed (which persists AND
  // records one history entry) when the user clicks Done — committing on every
  // keystroke would otherwise spam the entry's change history.
  const draftRef = useRef<FieldValue>(value);

  // Move focus into the editor when it appears, so a click that opened the
  // field also lands the caret in it rather than costing a second click.
  useEffect(() => {
    if (!isEditing) return;
    const el = boxRef.current?.querySelector<HTMLElement>(
      "input, textarea, select, [contenteditable='true']",
    );
    el?.focus();
  }, [isEditing]);

  const stopEditing = useCallback(() => setIsEditing(false), []);

  const handleCommit = useCallback(
    (v: FieldValue) => {
      if (isRichText) {
        // Buffer only — the actual save (and its history entry) happens on Done.
        draftRef.current = v;
        return;
      }
      onCommit(v);
      setIsEditing(false);
    },
    [onCommit, isRichText],
  );

  const activate = () => {
    if (readOnly || isRichText) return;
    setIsEditing(true);
  };

  return (
    <div className="flex items-start gap-3 group/field">
      <label className="text-xs text-text-muted w-28 flex-shrink-0 pt-2 truncate">
        {label}
      </label>

      <div className="flex-1 min-w-0">
        {isRichText && !readOnly && (
          <div className="flex justify-end mb-1">
            <button
              type="button"
              onClick={() => {
                if (isEditing) {
                  // Done → commit the buffered draft as a single change. Skip
                  // when untouched (no onUpdate fired, so the ref is still the
                  // saved value) to avoid a no-op history entry.
                  if (draftRef.current !== value) onCommit(draftRef.current);
                  setIsEditing(false);
                } else {
                  draftRef.current = value; // start a fresh draft from the saved value
                  setIsEditing(true);
                }
              }}
              className="text-[11px] px-2 py-0.5 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
            >
              {isEditing ? "Done" : "Edit"}
            </button>
          </div>
        )}

        <div
          ref={boxRef}
          // Only the active editor carries a border. A saved field reads as
          // content, not as an input box waiting to be filled in.
          className={
            isEditing
              ? "border border-accent/50 rounded-md overflow-hidden bg-bg"
              : `rounded-md overflow-hidden ${
                  readOnly || isRichText
                    ? ""
                    : "cursor-text hover:bg-surface-2/40 focus-within:bg-surface-2/40"
                }`
          }
          onClick={activate}
          onFocus={activate}
          // Reachable without a mouse: Enter or Space opens the editor.
          tabIndex={readOnly || isRichText || isEditing ? -1 : 0}
          role={readOnly || isRichText || isEditing ? undefined : "button"}
          onKeyDown={(e) => {
            if (isEditing) {
              if (e.key === "Escape") stopEditing();
              return;
            }
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              activate();
            }
          }}
        >
          <CellEditor
            field={field}
            value={value}
            readOnly={readOnly || !isEditing}
            workspaceId={workspaceId}
            recordId={recordId}
            onCommit={handleCommit}
          />
        </div>
      </div>
    </div>
  );
}

/** One line of an entry's change history. */
const HISTORY_VERB_LABEL: Record<string, string> = {
  "record.created": "created this entry",
  "record.field_updated": "edited",
  "record.deleted": "deleted this entry",
  "record.restored": "restored this entry",
  "record.bulk_imported": "imported this entry",
};

/**
 * Render a field value for the history log.
 * Rich text goes through the shared reader rather than String(value), which
 * would print "[object Object]" for a Tiptap document.
 */
function historyValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "empty";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.length === 0 ? "empty" : v.map((x) => historyValue(x)).join(", ");
  if (typeof v === "object") {
    const asRich = richTextToPlain(v);
    if (asRich) return asRich.length > 80 ? `${asRich.slice(0, 80)}…` : asRich;
    const asUser = (v as { userId?: unknown }).userId;
    if (typeof asUser === "string") return "a user";
    return "…";
  }
  return String(v);
}

function EntryHistory({
  workspaceId,
  recordId,
}: {
  workspaceId: string | undefined;
  recordId: string;
}) {
  const { data, isLoading } = useEntryActivity(workspaceId, recordId);
  const items = data?.items ?? [];

  if (isLoading) {
    return <p className="text-xs text-text-muted">Loading history…</p>;
  }
  if (items.length === 0) {
    return <p className="text-xs text-text-muted">No changes recorded yet.</p>;
  }

  return (
    <ol className="space-y-2.5 list-none p-0 m-0">
      {items.map((item) => (
        <li key={item.id} className="flex gap-2">
          <Clock size={12} className="text-text-muted mt-0.5 flex-shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-text-muted">
              <span className="text-text font-medium">
                {item.actor?.name ?? "Someone"}
              </span>{" "}
              {HISTORY_VERB_LABEL[item.verb] ?? item.verb}
              {item.source === "csv_import" && " (CSV import)"}
              {" · "}
              {formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })}
            </p>

            {item.fieldChanges && item.fieldChanges.length > 0 && (
              <ul className="mt-1 space-y-0.5 list-none p-0">
                {item.fieldChanges.map((c) => (
                  <li key={c.fieldId} className="text-[11px] text-text-muted">
                    <span className="text-text">{c.fieldName}</span>{" "}
                    <span className="line-through opacity-70">{historyValue(c.from)}</span>
                    {" → "}
                    <span className="text-text">{historyValue(c.to)}</span>
                  </li>
                ))}
              </ul>
            )}
            {item.truncated && (
              <p className="text-[11px] text-text-muted italic mt-0.5">
                …more fields changed than are recorded here
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function EntryDetailPanel({
  entry,
  fields,
  contentTypes,
  categories,
  spaceId,
  workspaceId,
  primaryField,
  canEdit,
  canComment,
  onClose,
}: {
  entry: ProjectedRecord;
  fields: BaseField[];
  contentTypes: SpaceContentTypeDTO[];
  categories: Array<{ id: string; name: string; color?: string }>;
  spaceId: string;
  workspaceId: string | undefined;
  primaryField: BaseField | null;
  canEdit: boolean;
  canComment: boolean;
  onClose: () => void;
}) {
  const patchEntry = usePatchSpaceEntry(spaceId);
  const { data: comments } = useSpaceComments(spaceId, entry.id);
  const addComment = useAddSpaceComment(spaceId, entry.id);
  // Comments and History share one tabbed panel below the description.
  const [detailTab, setDetailTab] = useState<"comments" | "history">("comments");

  const title = primaryField
    ? (entry.values[primaryField.id] as string) ?? "Untitled"
    : "Untitled";
  const entryTypeId = entry.values["__contentTypeId"] as string | undefined;
  const entryType = entryTypeId
    ? contentTypes.find((ct) => ct.id === entryTypeId)
    : null;

  // The description belongs with the content, not in the options column: it is
  // long-form and wants the wide side. Taken as the first rich-text field on the
  // content type, which is what "description" means in practice here — a space
  // may name it anything.
  const activeCt = entryType ?? null;
  const visibleIds = visibleFieldIdsFor(activeCt, fields);
  const panelFields = fields.filter(
    (f) => !f.deletedAt && (!visibleIds || visibleIds.has(f.id)),
  );
  const descriptionField = panelFields.find((f) => f.type === "rich_text") ?? null;
  const optionFields = panelFields.filter((f) => f.id !== descriptionField?.id);

  const score = (entry.values["__voteScore"] as number) ?? 0;
  const userVote = (entry.values["__userVote"] as "up" | "down" | null) ?? null;
  const reactionCounts =
    ((entry.values["__reactionCounts"] as unknown) as Record<string, number>) ?? {};
  const userReactions =
    ((entry.values["__userReactions"] as unknown) as string[]) ?? [];

  return (
    <div className="w-full h-full bg-surface flex flex-col">
      {/* Panel header */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-border">
        <div className="flex items-center gap-2 min-w-0">
          {entryType && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded font-medium border flex-shrink-0"
              style={{
                borderColor: entryType.color
                  ? `${entryType.color}40`
                  : "var(--color-border)",
                color: entryType.color ?? "var(--color-text-muted)",
              }}
            >
              {entryType.name}
            </span>
          )}
          <h2 className="text-base font-semibold text-text truncate">{title}</h2>
        </div>
        <div className="flex items-center gap-2">
          <ShareEntryButton entryId={entry.id} />
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-text-muted hover:text-text rounded hover:bg-surface-2 transition-colors"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Panel body: content 2/3, entry fields 1/3.
          Stacks on narrow screens, where side-by-side thirds would leave both
          columns too cramped to read. */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
      <div className="flex-1 lg:w-2/3 min-w-0 overflow-y-auto">
        {/* Reactions stay with the content; priority (the vote control) lives in
            the field column, since it is an attribute of the entry rather than
            part of reading it. */}
        <div className="px-6 py-3 border-b border-border flex items-center gap-4">
          <SpaceReactions
            spaceId={spaceId}
            entryId={entry.id}
            counts={reactionCounts}
            userReactions={userReactions}
          />
        </div>

        {/* Field editors */}
        {descriptionField && (
          <div className="px-6 py-4 border-t border-border">
            <EditableFieldRow
              field={applyContentTypeOverride(descriptionField, activeCt?.fieldOverrides)}
              label={descriptionField.name}
              value={entry.values[descriptionField.id] ?? null}
              readOnly={!canEdit}
              workspaceId={workspaceId}
              recordId={entry.id}
              onCommit={(v) =>
                patchEntry.mutate({ entryId: entry.id, values: { [descriptionField.id]: v } })
              }
            />
          </div>
        )}

        {/* Comments + History as tabs. */}
        <div className="px-6 py-4 border-t border-border">
          <div className="flex items-center gap-1 mb-3 border-b border-border">
            {([
              { id: "comments", label: `Comments${comments && comments.length > 0 ? ` (${comments.length})` : ""}` },
              { id: "history", label: "History" },
            ] as const).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setDetailTab(t.id)}
                className={`px-3 py-1.5 text-xs font-semibold uppercase tracking-wider -mb-px border-b-2 transition-colors ${
                  detailTab === t.id
                    ? "border-accent text-text"
                    : "border-transparent text-text-muted hover:text-text"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {detailTab === "comments" ? (
            <>
              {/* Composer first: writing a comment is the action people come
                  here for, so it should not be below an unbounded list they
                  must scroll past. */}
              {canComment && (
                <div className="mb-4">
                  <SpaceCommentBox
                    workspaceId={workspaceId}
                    isPending={addComment.isPending}
                    onSubmit={({ text, mentionedUserIds }) =>
                      addComment.mutate({ content: text, mentionedUserIds })
                    }
                  />
                </div>
              )}

              {comments && comments.length > 0 ? (
                <div className="space-y-3">
                  {comments.map((comment) => (
                    <CommentItem
                      key={comment.id}
                      comment={comment}
                      spaceId={spaceId}
                      entryId={entry.id}
                      canEdit={canComment}
                    />
                  ))}
                </div>
              ) : (
                <p className="text-xs text-text-muted">No comments yet.</p>
              )}
            </>
          ) : (
            /* Change history — recorded on every write (per-field before/after). */
            <EntryHistory workspaceId={workspaceId} recordId={entry.id} />
          )}
        </div>
      </div>

      {/* Entry fields: a third of the width, scrolling independently so a
          long description never pushes the fields out of reach. */}
      <aside className="lg:w-1/3 lg:max-w-sm w-full shrink-0 border-t lg:border-t-0 lg:border-l border-border overflow-y-auto">
        <div className="px-6 py-4 space-y-3" data-entry-fields>
          <div className="flex items-center gap-3 pb-3 mb-1 border-b border-border">
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">
              Priority
            </span>
            <SpaceVoteButton
              spaceId={spaceId}
              entryId={entry.id}
              score={score}
              userVote={userVote}
            />
          </div>

          <h3 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
            Fields
          </h3>
          {optionFields.map((field) => {
                const effective = applyContentTypeOverride(field, activeCt?.fieldOverrides);
                return (
                  <EditableFieldRow
                    key={field.id}
                    field={effective}
                    label={field.name}
                    value={entry.values[field.id] ?? null}
                    readOnly={!canEdit}
                    workspaceId={workspaceId}
                    recordId={entry.id}
                    onCommit={(v) =>
                      patchEntry.mutate({ entryId: entry.id, values: { [field.id]: v } })
                    }
                  />
                );
          })}
          {optionFields.length === 0 && (
            <p className="text-xs text-text-muted">No other fields on this type.</p>
          )}
        </div>
      </aside>
      </div>

      {/* Panel footer: timestamps */}
      <div className="px-6 py-2 border-t border-border text-[11px] text-text-muted flex items-center gap-4">
        <span>
          Created{" "}
          {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
          {/* Only when the creator resolved — an entry whose author was
              deleted shows the timestamp alone rather than a raw id. */}
          {typeof entry.values["__createdByName"] === "string" &&
            ` by ${entry.values["__createdByName"] as string}`}
        </span>
        {(() => {
          const marker = readPublicSubmission(entry.values);
          if (!marker) return null;
          return (
            <span className="inline-flex items-center gap-1 text-info">
              <Globe size={11} />
              via public form
              {marker.formName ? ` "${marker.formName}"` : ""}
            </span>
          );
        })()}
        <span>
          Updated{" "}
          {formatDistanceToNow(new Date(entry.updatedAt), { addSuffix: true })}
        </span>
      </div>
    </div>
  );
}

// ─── Comment Item ─────────────────────────────────────────

/** Comments are stored either as a bare string (legacy) or as
 *  `{ text, mentions }` once someone is @-mentioned. Read both. */
function readCommentContent(content: unknown): { text: string; mentions: string[] } {
  if (typeof content === "string") return { text: content, mentions: [] };

  // Tiptap document JSON. Comments created through the MCP tools and the rich
  // editor arrive in this shape, which has no top-level `text` key — so it used
  // to fall through to the JSON.stringify branch below and render the entire
  // document object as the comment body.
  if (isTiptapDoc(content)) return readTiptapDoc(content);

  if (content && typeof content === "object" && "text" in content) {
    const obj = content as { text?: unknown; mentions?: unknown };
    const text = typeof obj.text === "string" ? obj.text : "";
    const mentions = Array.isArray(obj.mentions)
      ? obj.mentions
          .map((m) =>
            m && typeof m === "object" && typeof (m as { name?: unknown }).name === "string"
              ? (m as { name: string }).name
              : null,
          )
          .filter((n): n is string => !!n)
      : [];
    return { text, mentions };
  }
  // Deliberately not JSON.stringify: an unrecognised shape is a rendering bug,
  // and showing the reader a wall of JSON is worse than showing nothing.
  return { text: "", mentions: [] };
}

/** Highlight `@Name` runs that match a recorded mention. */
function CommentBody({ content }: { content: unknown }) {
  const { text, mentions } = readCommentContent(content);
  if (mentions.length === 0) {
    return <p className="text-xs text-text-muted whitespace-pre-wrap">{text}</p>;
  }
  // Longest name first so "@Ann Lee" wins over "@Ann".
  const ordered = [...mentions].sort((a, b) => b.length - a.length);
  const parts: Array<{ text: string; isMention: boolean }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    const at = text.indexOf("@", cursor);
    if (at === -1) break;
    const hit = ordered.find(
      (n) => text.slice(at + 1, at + 1 + n.length).toLowerCase() === n.toLowerCase(),
    );
    if (!hit) {
      cursor = at + 1;
      continue;
    }
    if (at > cursor) parts.push({ text: text.slice(cursor, at), isMention: false });
    parts.push({ text: text.slice(at, at + 1 + hit.length), isMention: true });
    cursor = at + 1 + hit.length;
  }
  if (cursor === 0) return <p className="text-xs text-text-muted whitespace-pre-wrap">{text}</p>;
  if (cursor < text.length) parts.push({ text: text.slice(cursor), isMention: false });

  return (
    <p className="text-xs text-text-muted whitespace-pre-wrap">
      {parts.map((p, i) =>
        p.isMention ? (
          <span key={i} className="text-accent font-medium">
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
}

function CommentItem({
  comment,
  spaceId,
  entryId,
  canEdit,
}: {
  comment: SpaceCommentDTO;
  spaceId: string;
  entryId: string;
  canEdit: boolean;
}) {
  const { data: me } = useMe();
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const updateComment = useUpdateSpaceComment(spaceId, entryId);
  const deleteComment = useDeleteSpaceComment(spaceId, entryId);

  // Only the author may edit. Deleting is also allowed for space managers,
  // but the UI cannot tell here whether the viewer is one, so it shows the
  // control to the author and lets the server refuse anyone else.
  const isAuthor = !!me && me.id === comment.authorId;

  const startEditing = () => {
    setDraft(plainTextOf(comment.content));
    setIsEditing(true);
  };

  const save = () => {
    const text = draft.trim();
    if (!text) return;
    updateComment.mutate(
      { commentId: comment.id, content: text },
      { onSuccess: () => setIsEditing(false) },
    );
  };

  return (
    <div className="flex gap-2 group/comment">
      <div className="w-6 h-6 rounded-full bg-accent/20 text-accent text-[10px] font-semibold flex items-center justify-center flex-shrink-0 mt-0.5">
        {(comment.authorName ?? comment.authorEmail)?.[0]?.toUpperCase() ?? "?"}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <span className="text-xs font-medium text-text">
            {comment.authorName ?? comment.authorEmail}
          </span>
          <span className="text-[10px] text-text-muted">
            {formatDistanceToNow(new Date(comment.createdAt), { addSuffix: true })}
          </span>
          {isAuthor && canEdit && !isEditing && (
            <div className="ml-auto flex items-center gap-1 opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100 transition-opacity">
              <button
                type="button"
                onClick={startEditing}
                className="p-0.5 text-text-muted hover:text-text rounded"
                aria-label="Edit comment"
              >
                <Pencil size={12} />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm("Delete this comment?")) deleteComment.mutate(comment.id);
                }}
                disabled={deleteComment.isPending}
                className="p-0.5 text-text-muted hover:text-danger rounded disabled:opacity-50"
                aria-label="Delete comment"
              >
                <Trash2 size={12} />
              </button>
            </div>
          )}
        </div>

        {isEditing ? (
          <div className="space-y-1.5">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={3}
              autoFocus
              className="w-full px-2 py-1.5 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent/50"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={save}
                disabled={!draft.trim() || updateComment.isPending}
                className="px-2 py-1 text-[11px] rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="px-2 py-1 text-[11px] text-text-muted hover:text-text"
              >
                Cancel
              </button>
              {updateComment.isError && (
                <span className="text-[11px] text-danger">Couldn&apos;t save — try again.</span>
              )}
            </div>
          </div>
        ) : (
          <CommentBody content={comment.content} />
        )}

        {comment.replies && comment.replies.length > 0 && (
          <div className="mt-2 ml-2 pl-2 border-l border-border space-y-2">
            {comment.replies.map((reply) => (
              <CommentItem
                key={reply.id}
                comment={reply}
                spaceId={spaceId}
                entryId={entryId}
                canEdit={canEdit}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Flatten a comment body to plain text for the edit box. Comments are stored as
 * either a plain string or Tiptap JSON; the editor here is a plain textarea, so
 * a rich comment is edited as its text content.
 */
function plainTextOf(content: unknown): string {
  // Same reader the display path uses, so what you edit is what you were shown.
  return readCommentContent(content).text;
}

// ─── Create Entry Modal ───────────────────────────────────

function CreateEntryModal({
  itemNoun,
  spaceId,
  workspaceId,
  fields,
  contentTypes,
  onClose,
}: {
  /** The space's own name for one item — "Campaign", "Feature". */
  itemNoun: string;
  spaceId: string;
  workspaceId: string | undefined;
  fields: BaseField[];
  contentTypes: SpaceContentTypeDTO[];
  onClose: () => void;
}) {
  const createEntry = useCreateSpaceEntry(spaceId);
  const [selectedContentType, setSelectedContentType] = useState<string | null>(
    contentTypes.length === 1 ? contentTypes[0]!.id : null,
  );
  const [formValues, setFormValues] = useState<Record<string, FieldValue>>({});

  const primaryField = fields.find((f) => f.isPrimary);
  const activeContentType = contentTypes.find(
    (ct) => ct.id === selectedContentType,
  );
  const visibleFieldIds = visibleFieldIdsFor(activeContentType, fields);
  const formFields = fields.filter((f) => !f.deletedAt && (!visibleFieldIds || visibleFieldIds.has(f.id)));

  const showTypePicker =
    !selectedContentType && contentTypes.length > 1;

  const handleCreate = async () => {
    if (!primaryField) return;
    const title = formValues[primaryField.id];
    if (!title) return;
    // Submit only what this content type actually rendered. Values left over
    // from a previously-selected type would otherwise ride along and be
    // rejected server-side as not belonging to the content type.
    const values: Record<string, FieldValue> = {};
    for (const field of formFields) {
      const v = formValues[field.id];
      if (v !== undefined) values[field.id] = v;
    }
    if (selectedContentType) values["__contentTypeId"] = selectedContentType;
    await createEntry.mutateAsync({ values });
    onClose();
  };

  const handleFieldChange = (fieldId: string, value: FieldValue) => {
    setFormValues((prev) => ({ ...prev, [fieldId]: value }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/60"
        onClick={onClose}
      />

      {/* Modal */}
      <div className="relative w-full max-w-lg mx-4 bg-surface border border-border rounded-xl shadow-2xl max-h-[80vh] flex flex-col">
        {/* Modal header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="text-base font-semibold text-text">
            {activeContentType
              ? `New ${activeContentType.name}`
              : `Create New ${itemNoun}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-text-muted hover:text-text rounded hover:bg-surface-2 transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal body */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {/* Type picker */}
          {showTypePicker ? (
            <div>
              <p className="text-sm text-text-muted mb-3">
                What would you like to create?
              </p>
              <div className="grid grid-cols-2 gap-2">
                {contentTypes.map((ct) => (
                  <button
                    key={ct.id}
                    type="button"
                    onClick={() => setSelectedContentType(ct.id)}
                    className="flex items-center gap-3 p-3 border border-border rounded-lg hover:border-accent/50 hover:bg-accent/5 transition-all text-left group"
                  >
                    <div
                      className="w-8 h-8 rounded-md flex items-center justify-center text-white text-sm font-bold shrink-0"
                      style={{
                        backgroundColor:
                          ct.color ?? "var(--color-accent)",
                      }}
                    >
                      {ct.name[0]?.toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-text group-hover:text-accent transition-colors">
                        {ct.name}
                      </div>
                      <div className="text-[10px] text-text-muted">
                        {ct.fieldIds.length} fields
                      </div>
                    </div>
                  </button>
                ))}
              </div>
              {contentTypes.length === 0 && (
                <div className="text-center py-6">
                  <p className="text-sm text-text-muted">
                    No post types configured. You can still create an entry with
                    all fields.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Show selected type badge + change button */}
              {activeContentType && contentTypes.length > 1 && (
                <div className="flex items-center gap-2 mb-2">
                  <div
                    className="w-6 h-6 rounded flex items-center justify-center text-white text-xs font-bold"
                    style={{
                      backgroundColor:
                        activeContentType.color ?? "var(--color-accent)",
                    }}
                  >
                    {activeContentType.name[0]?.toUpperCase()}
                  </div>
                  <span className="text-sm font-medium text-text">
                    {activeContentType.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedContentType(null);
                      setFormValues({});
                    }}
                    className="text-[10px] text-accent hover:text-accent-hover ml-1"
                  >
                    (change)
                  </button>
                </div>
              )}

              {formFields.map((field) => {
                const effective = applyContentTypeOverride(field, activeContentType?.fieldOverrides);
                return (
                  <div key={field.id}>
                    <label className="text-xs text-text-muted mb-1 block">
                      {field.name}
                      {field.isPrimary && (
                        <span className="text-danger ml-1">*</span>
                      )}
                    </label>
                    <div className="border border-border rounded-md overflow-hidden bg-bg">
                      <CellEditor
                        field={effective}
                        value={formValues[field.id] ?? null}
                        workspaceId={workspaceId}
                        onCommit={(v) => handleFieldChange(field.id, v)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Modal footer */}
        {!showTypePicker && (
          <div className="flex items-center justify-end gap-2 px-6 py-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-text-muted hover:text-text transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={
                createEntry.isPending ||
                !primaryField ||
                !formValues[primaryField.id]
              }
              className="px-4 py-2 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50 transition-colors font-medium"
            >
              {createEntry.isPending
                ? "Creating..."
                : `Create ${activeContentType?.name ?? itemNoun}`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
