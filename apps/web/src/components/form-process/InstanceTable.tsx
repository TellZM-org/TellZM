"use client";

/**
 * InstanceTable — cross-instance grid for FormProcessInstances (PR-O Phase C).
 *
 * Renders the flattened ?format=table response as a horizontally scrollable
 * data grid with sticky frozen leftmost columns (Master record name, Status,
 * Current stage(s), Triggered at, Time to complete) and dynamic per-stage
 * columns. Click a row's master-name cell to open the Document tab in a new
 * tab. Bulk-select rows for CSV export.
 *
 * Used by:
 *   - /processes/templates/<id>/instances/table  (single-template view)
 *   - /processes/instances/table                  (workspace-wide view)
 *
 * The two callers differ only by passing/omitting `templateId`.
 */

import { useMemo, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import * as Popover from "@radix-ui/react-popover";
import { useAuth } from "@edition/auth";
import { Loader2, Search, Download, X, FileText, Check } from "lucide-react";
import { api } from "../../lib/api-client";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { API_URL } from "../../lib/api-url";

type Props = {
  workspaceSlug: string;
  workspaceId: string;
  /** When undefined, the table spans the entire workspace and includes a Template column. */
  templateId?: string;
};

type FlatColumn = { key: string; label: string; type: string };
type FlatStageGroup = {
  stageRef: string;
  stageNumber: number;
  stageLabel: string;
  templateId?: string;
  templateName?: string;
  columns: Array<FlatColumn & { fieldKey: string }>;
};
type FlatRevisionColumn = FlatColumn & { type: "number" };

type FlattenedResponse = {
  columns: {
    frozen: FlatColumn[];
    master: Array<FlatColumn & { fieldId: string }>;
    stages: FlatStageGroup[];
    revisions: FlatRevisionColumn[];
  };
  rows: Array<{ instanceId: string; cells: Record<string, unknown> }>;
  total: number;
  truncated: boolean;
};

const STATUS_PILLS: Array<{ value: string; label: string }> = [
  { value: "ACTIVE", label: "Active" },
  { value: "COMPLETED", label: "Completed" },
  { value: "CANCELLED", label: "Cancelled" },
  { value: "BLOCKED_UNRESOLVED_OWNER", label: "Blocked (owner)" },
  { value: "BLOCKED_NO_TRANSITION", label: "Blocked (route)" },
];

export function InstanceTable({ workspaceSlug, workspaceId, templateId }: Props) {
  const companySlug = useCompanySlug();
  const [statuses, setStatuses] = useState<string[]>([]);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Debounce search input → triggers a fresh query.
  useEffect(() => {
    const handle = window.setTimeout(() => setSearch(searchInput.trim()), 200);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  // Build the URL with the flag/filters that matter to the table view.
  const queryUrl = useMemo(() => {
    const params = new URLSearchParams();
    params.set("format", "table");
    if (templateId) params.set("templateId", templateId);
    if (statuses.length > 0) params.set("statuses", statuses.join(","));
    if (search) params.set("search", search);
    return `/workspaces/${workspaceId}/form-process-instances?${params.toString()}`;
  }, [workspaceId, templateId, statuses, search]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["form-process", "instance-table", workspaceId, templateId ?? "_all", statuses.sort().join(","), search],
    queryFn: () => api.get<FlattenedResponse>(queryUrl),
    enabled: !!workspaceId,
  });

  const allColumns = useMemo<FlatColumn[]>(() => {
    if (!data) return [];
    return [
      ...data.columns.frozen,
      ...data.columns.master,
      ...data.columns.stages.flatMap((s) => s.columns),
      ...data.columns.revisions,
    ];
  }, [data]);

  // The frozen column count drives sticky positioning + the "click to open" cell.
  const frozenCount = data?.columns.frozen.length ?? 0;

  const rows = data?.rows ?? [];
  const visibleIds = rows.map((r) => r.instanceId);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  const toggleStatus = (s: string) => {
    setStatuses((prev) => prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]);
    setSelectedIds(new Set()); // Filter changes invalidate selection
  };

  const toggleAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleIds));
    }
  };

  const toggleOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* ── Filter bar ─────────────────────────────────── */}
      <div className="flex items-center gap-2 flex-wrap px-4 py-2 border-b border-border bg-surface">
        <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-border bg-surface-2">
          <Search size={12} className="text-text-muted" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search…"
            className="bg-transparent outline-none text-xs text-text placeholder:text-text-muted w-44"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => { setSearchInput(""); setSearch(""); }}
              className="text-text-muted hover:text-text"
              aria-label="Clear search"
            >
              <X size={12} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1 flex-wrap">
          {STATUS_PILLS.map((p) => {
            const active = statuses.includes(p.value);
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => toggleStatus(p.value)}
                className={`text-[11px] px-2 py-1 rounded-full border transition-colors ${
                  active
                    ? "border-accent bg-accent/10 text-accent"
                    : "border-border bg-surface-2 text-text-muted hover:text-text"
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <div className="ml-auto text-xs text-text-muted">
          {data ? (
            <span>
              {data.rows.length} {data.rows.length === 1 ? "instance" : "instances"}
              {data.truncated ? " (showing first 1000)" : ""}
            </span>
          ) : null}
        </div>
      </div>

      {/* ── Bulk action toolbar ────────────────────────── */}
      {selectedIds.size > 0 && (
        <BulkBar
          workspaceId={workspaceId}
          templateId={templateId}
          selectedIds={Array.from(selectedIds)}
          onClear={() => setSelectedIds(new Set())}
        />
      )}

      {/* ── Table viewport ─────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-auto">
        {isLoading && (
          <div className="flex items-center justify-center h-32 text-sm text-text-muted">
            <Loader2 size={16} className="animate-spin mr-2" /> Loading instances…
          </div>
        )}
        {error && (
          <div className="p-4 text-sm text-danger">Failed to load instances.</div>
        )}
        {!isLoading && !error && data && (
          <table className="instance-table border-separate border-spacing-0 text-xs min-w-full">
            <thead>
              <tr>
                <Th sticky stickyLeft={0} className="w-8 text-center">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={allVisibleSelected}
                    onChange={toggleAll}
                    className="accent-accent"
                  />
                </Th>
                {allColumns.map((c, i) => {
                  const isFrozen = i < frozenCount;
                  const isLastFrozen = isFrozen && i === frozenCount - 1;
                  return (
                    <Th
                      key={c.key}
                      sticky={isFrozen}
                      stickyLeft={isFrozen ? frozenLeftOffset(i, frozenCount) : undefined}
                      frozenSlot={isFrozen}
                      lastFrozen={isLastFrozen}
                      title={isFrozen ? c.label : undefined}
                    >
                      {c.label}
                    </Th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.instanceId} className="hover:bg-surface-2/50">
                  <Td sticky stickyLeft={0} className="w-8 text-center">
                    <input
                      type="checkbox"
                      aria-label="Select row"
                      checked={selectedIds.has(row.instanceId)}
                      onChange={() => toggleOne(row.instanceId)}
                      className="accent-accent"
                    />
                  </Td>
                  {allColumns.map((c, i) => {
                    const value = row.cells[c.key];
                    const isMasterNameCell = c.key === "_master_name";
                    const isFrozen = i < frozenCount;
                    const isLastFrozen = isFrozen && i === frozenCount - 1;
                    // Full stringified value powers the title-attribute hover
                    // for frozen cells whose content overflows the 200px slot.
                    const fullText = stringify(value);
                    return (
                      <Td
                        key={c.key}
                        sticky={isFrozen}
                        stickyLeft={isFrozen ? frozenLeftOffset(i, frozenCount) : undefined}
                        frozenSlot={isFrozen}
                        lastFrozen={isLastFrozen}
                        title={isFrozen && fullText ? fullText : undefined}
                      >
                        {isMasterNameCell ? (
                          <a
                            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/instances/${row.instanceId}?tab=document`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-accent hover:underline max-w-full"
                            title="Open document in a new tab"
                          >
                            <FileText size={11} className="opacity-70 shrink-0" />
                            <span className="truncate">{fullText}</span>
                          </a>
                        ) : (
                          <CellRenderer
                            value={value}
                            fieldType={c.type}
                            instanceId={row.instanceId}
                            stageColumn={isStageColumn(c.key) ? findStageColumn(data.columns.stages, c.key) : null}
                          />
                        )}
                      </Td>
                    );
                  })}
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={allColumns.length + 1} className="px-4 py-12 text-center text-sm text-text-muted">
                    No instances match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// ─── Cells ──────────────────────────────────────────────────

function CellRenderer({
  value,
  fieldType,
  instanceId,
  stageColumn,
}: {
  value: unknown;
  fieldType: string;
  instanceId: string;
  stageColumn: { stageRef: string; fieldKey: string } | null;
}) {
  // table_group: row count + popover with the rows inline.
  if (fieldType === "table_group" && stageColumn && typeof value === "number" && value > 0) {
    return (
      <TableGroupPopover
        instanceId={instanceId}
        stageRef={stageColumn.stageRef}
        fieldKey={stageColumn.fieldKey}
        rowCount={value}
      />
    );
  }

  if (value === "(skipped)") {
    return <span className="text-warning text-[10px] uppercase tracking-wide">(skipped)</span>;
  }

  if (typeof value === "boolean") {
    return value ? <Check size={12} className="text-success" /> : <span className="text-text-muted">—</span>;
  }

  if (value === "" || value === null || value === undefined) {
    return <span className="text-text-muted/40">—</span>;
  }

  // Trim long strings so cells stay scannable.
  const s = stringify(value);
  if (s.length > 120) {
    return <span title={s} className="truncate inline-block max-w-[260px]">{s.slice(0, 117)}…</span>;
  }
  return <span className="truncate inline-block max-w-[260px]">{s}</span>;
}

function TableGroupPopover({
  instanceId,
  stageRef,
  fieldKey,
  rowCount,
}: {
  instanceId: string;
  stageRef: string;
  fieldKey: string;
  rowCount: number;
}) {
  const [open, setOpen] = useState(false);
  // Lazy-fetch only when the popover opens — table-group rows can be heavy.
  const { data, isLoading } = useQuery({
    queryKey: ["form-process", "instance-table-group", instanceId, stageRef, fieldKey],
    queryFn: () => api.get<{
      submissionsById: Record<string, { values: Record<string, unknown> }>;
      nodeStates: Array<{ ref: string; submissions: Array<{ submissionId: string; revisionNumber: number }> }>;
      formsById: Record<string, { fields: Array<{ key: string; label: string; type: string; tableGroupConfig?: { subFields?: Array<{ key: string; label: string }> } }> }>;
      nodes: Array<{ ref: string; formId: string }>;
    }>(`/form-process-instances/${instanceId}`),
    enabled: open,
  });

  // Resolve the latest submission's values for this stage's field.
  const { rows, columns } = useMemo(() => {
    if (!data) return { rows: [] as Array<Record<string, unknown>>, columns: [] as Array<{ key: string; label: string }> };
    const node = data.nodes.find((n) => n.ref === stageRef);
    const state = data.nodeStates.find((s) => s.ref === stageRef);
    if (!node || !state) return { rows: [], columns: [] };
    const latest = state.submissions.length > 0
      ? state.submissions.reduce((a, b) => (b.revisionNumber > a.revisionNumber ? b : a))
      : null;
    if (!latest) return { rows: [], columns: [] };
    const sub = data.submissionsById[latest.submissionId];
    if (!sub) return { rows: [], columns: [] };
    const form = data.formsById[node.formId];
    const ff = form?.fields.find((f) => f.key === fieldKey);
    const subFields = ff?.tableGroupConfig?.subFields ?? [];
    const raw = sub.values[fieldKey];
    const arr = Array.isArray(raw) ? raw : [];
    return {
      rows: arr as Array<Record<string, unknown>>,
      columns: subFields.map((f) => ({ key: f.key, label: f.label })),
    };
  }, [data, stageRef, fieldKey]);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="text-[11px] inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border bg-surface-2 text-text hover:bg-surface-2/80 hover:border-accent/40"
        >
          {rowCount} {rowCount === 1 ? "row" : "rows"} ↗
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-50 max-w-[640px] max-h-[60vh] overflow-auto rounded-lg border border-border bg-surface shadow-lg p-3"
        >
          {isLoading && (
            <div className="text-xs text-text-muted inline-flex items-center gap-2">
              <Loader2 size={12} className="animate-spin" /> Loading rows…
            </div>
          )}
          {!isLoading && rows.length === 0 && (
            <div className="text-xs text-text-muted">No rows.</div>
          )}
          {!isLoading && rows.length > 0 && (
            <table className="text-[11px] border-separate border-spacing-0 w-full">
              <thead>
                <tr>
                  {columns.map((c) => (
                    <th key={c.key} className="px-2 py-1 text-left font-medium text-text-muted border-b border-border">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    {columns.map((c) => (
                      <td key={c.key} className="px-2 py-1 border-b border-border/50 text-text align-top">
                        <span className="line-clamp-3">{stringify(r[c.key] ?? "")}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ─── Bulk actions ───────────────────────────────────────────

function BulkBar({
  workspaceId,
  templateId,
  selectedIds,
  onClear,
}: {
  workspaceId: string;
  templateId?: string;
  selectedIds: string[];
  onClear: () => void;
}) {
  const { getToken } = useAuth();
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      const token = await getToken();
      const params = new URLSearchParams();
      if (templateId) params.set("templateId", templateId);
      params.set("ids", selectedIds.join(","));
      const apiUrl = API_URL;
      const url = `${apiUrl}/workspaces/${workspaceId}/form-process-instances/export.csv?${params.toString()}`;
      const resp = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) {
        // eslint-disable-next-line no-alert
        alert(`CSV download failed (${resp.status})`);
        return;
      }
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = `instances-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex items-center gap-2 px-4 py-2 border-b border-border bg-accent/5">
      <span className="text-xs text-text">
        {selectedIds.length} {selectedIds.length === 1 ? "instance" : "instances"} selected
      </span>
      <button
        type="button"
        onClick={download}
        disabled={downloading}
        className="inline-flex items-center gap-1.5 px-2 py-1 text-xs rounded-md border border-border bg-surface text-text hover:bg-surface-2 disabled:opacity-60"
      >
        {downloading ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
        Export selected to CSV
      </button>
      <button
        type="button"
        onClick={onClear}
        className="ml-auto text-xs text-text-muted hover:text-text inline-flex items-center gap-1"
      >
        <X size={12} /> Clear
      </button>
    </div>
  );
}

// ─── Sticky-cell helpers ────────────────────────────────────

/**
 * Compute the cumulative `left` offset (in px) for a frozen column at `index`.
 * The first frozen position is the row-checkbox column (32px); subsequent ones
 * use a fixed-width-per-column slot so the sticky overlay doesn't flicker.
 *
 * The row checkbox is rendered separately at left: 0 (32px wide), so the first
 * frozen *data* column starts at left: 32. Each frozen data column is locked
 * to FROZEN_COL_W via min-width/max-width on the Th/Td (see `frozenSlotStyle`),
 * so this offset math stays accurate even when content is wider than the slot
 * (it gets ellipsised; the next sticky column can never overlap).
 */
const FROZEN_COL_W = 200;
function frozenLeftOffset(columnIndex: number, _frozenCount: number): number {
  // Checkbox occupies left: 0 (32px). Each frozen column adds a fixed slot.
  const CHECKBOX_W = 32;
  return CHECKBOX_W + columnIndex * FROZEN_COL_W;
}

// ─── Stage column lookup helpers ────────────────────────────

function isStageColumn(key: string): boolean {
  return key.startsWith("stage.");
}

function findStageColumn(
  stages: FlatStageGroup[],
  key: string,
): { stageRef: string; fieldKey: string } | null {
  for (const s of stages) {
    const col = s.columns.find((c) => c.key === key);
    if (col) return { stageRef: s.stageRef, fieldKey: col.fieldKey };
  }
  return null;
}

// ─── Tiny presentational primitives ─────────────────────────

function Th({
  children,
  sticky,
  stickyLeft,
  className = "",
  frozenSlot = false,
  lastFrozen = false,
  title,
}: {
  children: React.ReactNode;
  sticky?: boolean;
  stickyLeft?: number;
  className?: string;
  /** When true, lock to FROZEN_COL_W with overflow ellipsis (data-column slot). */
  frozenSlot?: boolean;
  /** When true, render a stronger right-shadow to mark the boundary. */
  lastFrozen?: boolean;
  title?: string;
}) {
  const style: React.CSSProperties = {};
  if (sticky) {
    style.position = "sticky";
    style.left = `${stickyLeft ?? 0}px`;
    style.zIndex = 3;
  }
  if (frozenSlot) {
    style.minWidth = `${FROZEN_COL_W}px`;
    style.maxWidth = `${FROZEN_COL_W}px`;
    style.overflow = "hidden";
    style.textOverflow = "ellipsis";
  }
  if (lastFrozen) {
    // Visible divider between the last frozen column and the first scrolling
    // column so the sticky boundary is obvious as users scroll horizontally.
    style.boxShadow = "2px 0 4px rgba(0,0,0,0.06)";
  }
  return (
    <th
      className={`px-3 py-2 text-left font-medium text-text-muted border-b border-border bg-surface whitespace-nowrap ${className}`}
      style={style}
      title={title}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  sticky,
  stickyLeft,
  className = "",
  frozenSlot = false,
  lastFrozen = false,
  title,
}: {
  children: React.ReactNode;
  sticky?: boolean;
  stickyLeft?: number;
  className?: string;
  /** When true, lock to FROZEN_COL_W with overflow ellipsis (data-column slot). */
  frozenSlot?: boolean;
  /** When true, render a stronger right-shadow to mark the boundary. */
  lastFrozen?: boolean;
  title?: string;
}) {
  const style: React.CSSProperties = {};
  if (sticky) {
    style.position = "sticky";
    style.left = `${stickyLeft ?? 0}px`;
    style.zIndex = 1;
  }
  if (frozenSlot) {
    style.minWidth = `${FROZEN_COL_W}px`;
    style.maxWidth = `${FROZEN_COL_W}px`;
    style.overflow = "hidden";
    style.textOverflow = "ellipsis";
  }
  if (lastFrozen) {
    // Visible divider between the last frozen column and the first scrolling
    // column so the sticky boundary is obvious as users scroll horizontally.
    style.boxShadow = "2px 0 4px rgba(0,0,0,0.06)";
  }
  return (
    <td
      className={`px-3 py-2 border-b border-border/40 align-middle whitespace-nowrap text-text bg-surface ${className}`}
      style={style}
      title={title}
    >
      {children}
    </td>
  );
}

function stringify(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
