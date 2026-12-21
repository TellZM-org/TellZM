"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueries } from "@tanstack/react-query";
import { LayoutGrid, LayoutList } from "lucide-react";
import type { BaseField, ProjectedRecord, SpaceContentTypeDTO, SpaceDTO } from "@axon/shared-types";
import { api } from "../../lib/api-client";
import { spaceEntriesQueryKey } from "../../hooks/useSpaces";
import { resolveEntryFieldRoles } from "./entryFieldRoles";

type SpaceDetail = SpaceDTO & { fields: BaseField[] };
type RecordsPage = { items: ProjectedRecord[]; nextCursor: string | null };

// Default: most recently touched entry first — mirrors the per-space default.
const LAST_INTERACTION_SORT = JSON.stringify([{ fieldId: "__updatedAt", direction: "desc" }]);

type SelectOption = { label: string; color?: string };

function optionFor(field: BaseField | null, value: unknown): SelectOption | null {
  if (!field || field.config.type !== "select" || typeof value !== "string") return null;
  const opt = field.config.options.find((o) => o.id === value);
  return opt ? { label: opt.label, color: opt.color } : null;
}

type AggRow = {
  entryId: string;
  spaceId: string;
  spaceName: string;
  spaceColor: string | null;
  title: string;
  status: SelectOption | null;
  priority: SelectOption | null;
  typeName: string | null;
  assigneeName: string | null;
  createdByName: string | null;
  updatedAt: string;
};

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 60) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.round(months / 12)}y ago`;
}

function Chip({ option }: { option: SelectOption }) {
  return (
    <span
      className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium"
      style={{ backgroundColor: `${option.color ?? "#888884"}22`, color: option.color ?? "#888884" }}
    >
      {option.label}
    </span>
  );
}

function uniqueLabels(opts: Array<SelectOption | null>): string[] {
  return Array.from(new Set(opts.filter((o): o is SelectOption => o != null).map((o) => o.label)));
}

function Filter({
  label, value, onChange, options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  if (options.length === 0) return null;
  return (
    <label className="flex items-center gap-1.5 text-xs text-text-muted">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none"
      >
        <option value="">Any</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}

// ---- Group by -------------------------------------------------------------

type GroupDim = "none" | "space" | "status" | "priority" | "type" | "assignee" | "createdBy";

const GROUP_DIM_LABELS: Record<GroupDim, string> = {
  none: "None",
  space: "Space",
  status: "Status",
  priority: "Priority",
  type: "Type",
  assignee: "Assignee",
  createdBy: "Created by",
};

const GROUP_DIMS = Object.keys(GROUP_DIM_LABELS) as GroupDim[];

/**
 * Maps a row onto the {key,label} for a given group-by dimension. `key` is
 * used for bucketing/identity, `label` for display — they diverge only for
 * the "missing value" buckets (e.g. key `__none` vs label "No status").
 */
function groupKeyFor(row: AggRow, dim: Exclude<GroupDim, "none">): { key: string; label: string } {
  switch (dim) {
    case "space":
      return { key: row.spaceId, label: row.spaceName };
    case "status":
      return { key: row.status?.label ?? "__none", label: row.status?.label ?? "No status" };
    case "priority":
      return { key: row.priority?.label ?? "__none", label: row.priority?.label ?? "No priority" };
    case "type":
      return { key: row.typeName ?? "__none", label: row.typeName ?? "No type" };
    case "assignee":
      return { key: row.assigneeName ?? "__unassigned", label: row.assigneeName ?? "Unassigned" };
    case "createdBy":
      return { key: row.createdByName ?? "__unknown", label: row.createdByName ?? "Unknown" };
  }
}

type Group = { key: string; label: string; rows: AggRow[] };

/** Buckets rows by dimension, groups ordered by count descending (stable). */
function groupRows(rows: AggRow[], dim: Exclude<GroupDim, "none">): Group[] {
  const map = new Map<string, Group>();
  for (const row of rows) {
    const { key, label } = groupKeyFor(row, dim);
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { key, label, rows: [] };
      map.set(key, bucket);
    }
    bucket.rows.push(row);
  }
  return Array.from(map.values()).sort((a, b) => b.rows.length - a.rows.length);
}

// ---- Row / card rendering --------------------------------------------------

function EntryRow({
  row, last, onClick,
}: {
  row: AggRow;
  last: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full text-left flex items-center gap-3 px-4 py-2.5 border-b border-border hover:bg-surface-2 transition-colors ${last ? "border-b-0" : ""}`}
    >
      <span
        className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium"
        style={{ backgroundColor: `${row.spaceColor ?? "#7C6FF7"}22`, color: row.spaceColor ?? "#7C6FF7" }}
        title={`Space: ${row.spaceName}`}
      >
        {row.spaceName}
      </span>
      <span className="flex-1 min-w-0 truncate text-sm">{row.title}</span>
      {row.typeName && <span className="shrink-0 text-[11px] text-text-muted">{row.typeName}</span>}
      {row.priority && <span className="shrink-0"><Chip option={row.priority} /></span>}
      {row.status && <span className="shrink-0"><Chip option={row.status} /></span>}
      <span className="shrink-0 w-16 text-right text-[11px] text-text-muted tabular-nums">{relativeTime(row.updatedAt)}</span>
    </button>
  );
}

function GroupHeader({ label, count }: { label: string; count: number }) {
  return (
    <div className="sticky top-0 z-10 px-4 py-1.5 bg-surface-2/90 backdrop-blur border-b border-border text-[11px] flex items-center gap-1.5">
      <span className="font-medium text-text">{label}</span>
      <span className="text-text-muted tabular-nums">· {count}</span>
    </div>
  );
}

function EntryCard({ row, onClick }: { row: AggRow; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left p-2.5 bg-bg border border-border rounded-md hover:border-accent/40 hover:bg-surface-2/40 transition-colors"
    >
      <div className="flex items-center gap-1.5 mb-1.5">
        <span
          className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium"
          style={{ backgroundColor: `${row.spaceColor ?? "#7C6FF7"}22`, color: row.spaceColor ?? "#7C6FF7" }}
          title={`Space: ${row.spaceName}`}
        >
          {row.spaceName}
        </span>
        {row.typeName && <span className="shrink-0 text-[10px] text-text-muted truncate">{row.typeName}</span>}
      </div>
      <p className="text-sm text-text font-medium truncate mb-1.5">{row.title}</p>
      <div className="flex items-center gap-1.5 flex-wrap">
        {row.priority && <Chip option={row.priority} />}
        {row.status && <Chip option={row.status} />}
        <span className="ml-auto shrink-0 text-[10px] text-text-muted tabular-nums">{relativeTime(row.updatedAt)}</span>
      </div>
    </button>
  );
}

function BoardColumn({
  group, onOpen,
}: {
  group: Group;
  onOpen: (spaceId: string, entryId: string) => void;
}) {
  return (
    <div className="w-72 shrink-0 flex flex-col bg-surface rounded-lg border border-border max-h-full">
      <div className="px-3 py-2 border-b border-border flex items-center gap-2 shrink-0">
        <span className="text-xs font-semibold text-text truncate">{group.label}</span>
        <span className="text-[10px] text-text-muted ml-auto tabular-nums">{group.rows.length}</span>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-2 min-h-[60px]">
        {group.rows.map((r) => (
          <EntryCard key={`${r.spaceId}:${r.entryId}`} row={r} onClick={() => onOpen(r.spaceId, r.entryId)} />
        ))}
      </div>
    </div>
  );
}

/**
 * Aggregated list of entries across every space in the workspace, with
 * filters, group-by (with per-group counts), and a read-only Board (kanban)
 * view alongside the flat/grouped List view.
 *
 * Fetches each space's schema (for role/option resolution) and entries via
 * useQueries, tags each row with its space, and sorts by last interaction.
 */
export function AllSpacesEntriesView({
  spaces, workspaceSlug, companySlug,
}: {
  spaces: SpaceDTO[];
  workspaceSlug: string;
  companySlug: string | null;
}) {
  const router = useRouter();

  const detailQueries = useQueries({
    queries: spaces.map((s) => ({
      queryKey: ["space", s.id],
      queryFn: () => api.get<SpaceDetail>(`/spaces/${s.id}`),
      enabled: !!s.id,
    })),
  });
  const entryQueries = useQueries({
    queries: spaces.map((s) => ({
      queryKey: spaceEntriesQueryKey(s.id, { sort: LAST_INTERACTION_SORT }),
      queryFn: () =>
        api.get<RecordsPage>(`/spaces/${s.id}/entries?limit=200&sort=${encodeURIComponent(LAST_INTERACTION_SORT)}`),
      enabled: !!s.id,
    })),
  });

  const loading = detailQueries.some((q) => q.isLoading) || entryQueries.some((q) => q.isLoading);

  const [viewMode, setViewMode] = useState<"list" | "board">("list");
  const [groupDim, setGroupDim] = useState<GroupDim>("none");

  const [spaceFilter, setSpaceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [createdByFilter, setCreatedByFilter] = useState("");
  const [search, setSearch] = useState("");

  const rows = useMemo<AggRow[]>(() => {
    const out: AggRow[] = [];
    spaces.forEach((space, i) => {
      const detail = detailQueries[i]?.data;
      const entries = entryQueries[i]?.data?.items;
      if (!detail || !entries) return;
      const fields = detail.fields ?? [];
      const primaryField = fields.find((f) => f.isPrimary) ?? null;
      for (const entry of entries) {
        const typeId = entry.values["__contentTypeId"];
        const contentType: SpaceContentTypeDTO | null =
          typeof typeId === "string" ? detail.contentTypes.find((ct) => ct.id === typeId) ?? null : null;
        const roles = resolveEntryFieldRoles(fields, contentType, detail.boardGroupByFieldId);
        const rawTitle = primaryField ? entry.values[primaryField.id] : null;
        const assigneeName = entry.values["__assigneeName"];
        const createdByName = entry.values["__createdByName"];
        out.push({
          entryId: entry.id,
          spaceId: space.id,
          spaceName: space.name,
          spaceColor: space.color,
          title: typeof rawTitle === "string" && rawTitle.length > 0 ? rawTitle : "Untitled",
          status: optionFor(roles.status, roles.status ? entry.values[roles.status.id] : null),
          priority: optionFor(roles.priority, roles.priority ? entry.values[roles.priority.id] : null),
          typeName: contentType?.name ?? null,
          assigneeName: typeof assigneeName === "string" ? assigneeName : null,
          createdByName: typeof createdByName === "string" ? createdByName : null,
          updatedAt: entry.updatedAt,
        });
      }
    });
    out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return out;
  }, [spaces, detailQueries, entryQueries]);

  const statusOptions = useMemo(() => uniqueLabels(rows.map((r) => r.status)), [rows]);
  const priorityOptions = useMemo(() => uniqueLabels(rows.map((r) => r.priority)), [rows]);
  const typeOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.typeName).filter((t): t is string => !!t))),
    [rows],
  );
  const assigneeOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.assigneeName ?? "Unassigned"))),
    [rows],
  );
  const createdByOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.createdByName ?? "Unknown"))),
    [rows],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (spaceFilter && r.spaceId !== spaceFilter) return false;
      if (statusFilter && r.status?.label !== statusFilter) return false;
      if (priorityFilter && r.priority?.label !== priorityFilter) return false;
      if (typeFilter && r.typeName !== typeFilter) return false;
      if (assigneeFilter && (r.assigneeName ?? "Unassigned") !== assigneeFilter) return false;
      if (createdByFilter && (r.createdByName ?? "Unknown") !== createdByFilter) return false;
      if (q && !r.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, spaceFilter, statusFilter, priorityFilter, typeFilter, assigneeFilter, createdByFilter, search]);

  // List view: grouped sections when a dimension is picked, flat list otherwise.
  const listGroups = useMemo(
    () => (groupDim === "none" ? null : groupRows(filtered, groupDim)),
    [filtered, groupDim],
  );

  // Board view always groups — defaults to Status when no dimension is picked,
  // so entries without a status land in a "No status" column rather than the
  // board rendering as a single undifferentiated column.
  const boardDim: Exclude<GroupDim, "none"> = groupDim === "none" ? "status" : groupDim;
  const boardGroups = useMemo(
    () => (viewMode === "board" ? groupRows(filtered, boardDim) : []),
    [viewMode, filtered, boardDim],
  );

  const openEntry = (spaceId: string, entryId: string) => {
    const base = `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${spaceId}`;
    router.push(`${base}?entry=${entryId}`);
  };

  return (
    <div className="border border-border rounded-lg overflow-hidden bg-bg flex flex-col">
      <div className="flex items-center gap-3 flex-wrap px-4 py-2 border-b border-border">
        <div className="flex items-center border border-border rounded-md overflow-hidden text-xs shrink-0">
          <button
            type="button"
            onClick={() => setViewMode("list")}
            className={`flex items-center gap-1 px-2.5 py-1 transition-colors ${
              viewMode === "list" ? "bg-accent/10 text-accent font-medium" : "text-text-muted hover:text-text hover:bg-surface-2"
            }`}
          >
            <LayoutList size={13} /> List
          </button>
          <button
            type="button"
            onClick={() => setViewMode("board")}
            className={`flex items-center gap-1 px-2.5 py-1 transition-colors ${
              viewMode === "board" ? "bg-accent/10 text-accent font-medium" : "text-text-muted hover:text-text hover:bg-surface-2"
            }`}
          >
            <LayoutGrid size={13} /> Board
          </button>
        </div>

        <label className="flex items-center gap-1.5 text-xs text-text-muted shrink-0">
          Group by
          <select
            value={groupDim}
            onChange={(e) => setGroupDim(e.target.value as GroupDim)}
            className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none"
          >
            {GROUP_DIMS.map((d) => (
              <option key={d} value={d}>{GROUP_DIM_LABELS[d]}</option>
            ))}
          </select>
        </label>

        <Filter label="Space" value={spaceFilter} onChange={setSpaceFilter}
          options={spaces.map((s) => ({ value: s.id, label: s.name }))} />
        <Filter label="Status" value={statusFilter} onChange={setStatusFilter}
          options={statusOptions.map((l) => ({ value: l, label: l }))} />
        <Filter label="Priority" value={priorityFilter} onChange={setPriorityFilter}
          options={priorityOptions.map((l) => ({ value: l, label: l }))} />
        <Filter label="Type" value={typeFilter} onChange={setTypeFilter}
          options={typeOptions.map((l) => ({ value: l, label: l }))} />
        <Filter label="Assignee" value={assigneeFilter} onChange={setAssigneeFilter}
          options={assigneeOptions.map((l) => ({ value: l, label: l }))} />
        <Filter label="Created by" value={createdByFilter} onChange={setCreatedByFilter}
          options={createdByOptions.map((l) => ({ value: l, label: l }))} />

        <input
          type="text"
          placeholder="Search entries…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="ml-auto px-2.5 py-1 text-xs bg-surface border border-border rounded-md text-text placeholder:text-text-muted outline-none focus:border-accent/50"
        />
        <span className="text-xs text-text-muted tabular-nums shrink-0">{filtered.length}</span>
      </div>

      {viewMode === "list" ? (
        <div className="max-h-[calc(100vh-16rem)] overflow-auto">
          {loading ? (
            <div className="px-4 py-12 text-center text-sm text-text-muted">Loading entries…</div>
          ) : filtered.length === 0 ? (
            <div className="px-4 py-12 text-center text-sm text-text-muted">No entries match your filters.</div>
          ) : listGroups ? (
            listGroups.map((g) => (
              <div key={g.key}>
                <GroupHeader label={g.label} count={g.rows.length} />
                {g.rows.map((r, i) => (
                  <EntryRow
                    key={`${r.spaceId}:${r.entryId}`}
                    row={r}
                    last={i === g.rows.length - 1}
                    onClick={() => openEntry(r.spaceId, r.entryId)}
                  />
                ))}
              </div>
            ))
          ) : (
            filtered.map((r, i) => (
              <EntryRow
                key={`${r.spaceId}:${r.entryId}`}
                row={r}
                last={i === filtered.length - 1}
                onClick={() => openEntry(r.spaceId, r.entryId)}
              />
            ))
          )}
        </div>
      ) : (
        <div className="h-[calc(100vh-16rem)] overflow-x-auto overflow-y-hidden p-3">
          {loading ? (
            <div className="px-4 py-12 text-center text-sm text-text-muted">Loading entries…</div>
          ) : filtered.length === 0 ? (
            <div className="px-4 py-12 text-center text-sm text-text-muted">No entries match your filters.</div>
          ) : (
            <div className="flex gap-3 h-full min-w-min">
              {boardGroups.map((g) => (
                <BoardColumn key={g.key} group={g} onOpen={openEntry} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
