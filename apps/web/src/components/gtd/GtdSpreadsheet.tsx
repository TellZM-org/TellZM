"use client";

import { useState, useMemo, useCallback } from "react";
import Link from "next/link";
import {
  Plus,
  ArrowUpDown,
  CheckCircle2,
  Circle,
  Clock,
  Pause,
  Archive,
  Loader2,
  Trash2,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useGtd } from "../../hooks/useGtd";
import {
  useBaseTable,
  useBaseRecords,
  useCreateBaseRecord,
  usePatchBaseRecord,
  useDeleteBaseRecord,
} from "../../hooks/useBaseTables";
import { useBuckets } from "../../hooks/useBuckets";
import { useWorkspaces } from "../../hooks/useWorkspace";
import { GtdQuickAdd } from "./GtdQuickAdd";
import { ChecklistSummary } from "./ChecklistField";
import { api } from "../../lib/api-client";
import { safeLinkHref } from "../../lib/public-page";
import type { BaseField, FieldValue, ProjectedRecord } from "@axon/shared-types";

type SortConfig = { field: string; dir: "asc" | "desc" } | null;

const STATUS_OPTIONS = [
  { value: "todo", label: "To Do", icon: Circle, color: "text-text-muted" },
  { value: "in_progress", label: "In Progress", icon: Clock, color: "text-info" },
  { value: "done", label: "Done", icon: CheckCircle2, color: "text-success" },
  { value: "waiting", label: "Waiting", icon: Pause, color: "text-warning" },
  { value: "someday", label: "Someday", icon: Archive, color: "text-text-muted" },
];

const PRIORITY_OPTIONS = [
  { value: "urgent", label: "Urgent", dot: "bg-priority-urgent" },
  { value: "high", label: "High", dot: "bg-priority-high" },
  { value: "medium", label: "Medium", dot: "bg-priority-medium" },
  { value: "low", label: "Low", dot: "bg-priority-low" },
  { value: "none", label: "None", dot: "bg-priority-none" },
];

export function GtdSpreadsheet() {
  const { data: gtd, isLoading: gtdLoading } = useGtd();
  const tableId = gtd?.tableId;
  const { data: table } = useBaseTable(tableId);
  const { data: recordsPage } = useBaseRecords(tableId);

  const createRecord = useCreateBaseRecord(tableId ?? "");
  const patchRecord = usePatchBaseRecord(tableId ?? "");
  const deleteRecord = useDeleteBaseRecord(tableId ?? "");

  // Resolve entity names for relation fields
  const { data: buckets = [] } = useBuckets();
  const { data: workspaces = [] } = useWorkspaces();
  const allProjects = useMemo(() => {
    const projects: Array<{ id: string; name: string }> = [];
    for (const ws of workspaces) {
      // We'll resolve project names from a simple cache
    }
    return projects;
  }, [workspaces]);

  // Fetch projects across all workspaces for name resolution
  const { data: projectsForLookup = [] } = useQuery({
    queryKey: ["allProjectsLookup", workspaces.map((w) => w.id).join(",")],
    queryFn: async () => {
      const results: Array<{ id: string; name: string; color: string | null }> = [];
      for (const ws of workspaces) {
        try {
          const projects = await api.get<Array<{ id: string; name: string; color: string | null }>>(`/workspaces/${ws.id}/projects`);
          results.push(...projects);
        } catch { /* ignore */ }
      }
      return results;
    },
    enabled: workspaces.length > 0,
    staleTime: 60_000,
  });

  const bucketMap = useMemo(() => new Map(buckets.map((b) => [b.id, b])), [buckets]);
  const workspaceMap = useMemo(() => new Map(workspaces.map((w) => [w.id, w])), [workspaces]);
  const projectMap = useMemo(() => new Map(projectsForLookup.map((p) => [p.id, p])), [projectsForLookup]);

  const entityLookup = useMemo(() => ({
    bucket: (id: string) => bucketMap.get(id),
    workspace: (id: string) => workspaceMap.get(id),
    project: (id: string) => projectMap.get(id),
  }), [bucketMap, workspaceMap, projectMap]);

  const [sort, setSort] = useState<SortConfig>(null);
  const [editingCell, setEditingCell] = useState<{ recordId: string; fieldId: string } | null>(null);
  const [editValue, setEditValue] = useState<string>("");
  const [newTitle, setNewTitle] = useState("");

  const fields = useMemo(() =>
    (table?.fields ?? []).filter((f: BaseField) => !f.deletedAt),
    [table],
  );
  const records = recordsPage?.items ?? [];

  const fieldByName = useMemo(() => new Map(fields.map((f: BaseField) => [f.name, f])), [fields]);

  const titleField = fieldByName.get("Title");
  const statusField = fieldByName.get("Status");
  const priorityField = fieldByName.get("Priority");
  const dueDateField = fieldByName.get("Due Date");
  const startDateField = fieldByName.get("Start Date");
  const checklistField = fieldByName.get("Checklist");
  const notesField = fieldByName.get("Notes");
  const bucketField = fieldByName.get("Bucket");
  const workspaceField = fieldByName.get("Workspace");
  const projectField = fieldByName.get("Project");
  const tagsField = fieldByName.get("Tags");

  const columns = useMemo(() => {
    const cols: Array<{ field: BaseField; width: string }> = [];
    if (titleField) cols.push({ field: titleField, width: "min-w-[240px] flex-1" });
    if (statusField) cols.push({ field: statusField, width: "w-[130px]" });
    if (priorityField) cols.push({ field: priorityField, width: "w-[110px]" });
    if (dueDateField) cols.push({ field: dueDateField, width: "w-[120px]" });
    if (startDateField) cols.push({ field: startDateField, width: "w-[120px]" });
    if (checklistField) cols.push({ field: checklistField, width: "w-[100px]" });
    if (bucketField) cols.push({ field: bucketField, width: "w-[130px]" });
    if (projectField) cols.push({ field: projectField, width: "w-[150px]" });
    if (workspaceField) cols.push({ field: workspaceField, width: "w-[130px]" });
    if (tagsField) cols.push({ field: tagsField, width: "w-[130px]" });
    if (notesField) cols.push({ field: notesField, width: "w-[150px]" });
    // Add custom (non-system) fields
    for (const f of fields) {
      if (f.isSystem) continue;
      if (cols.some((c) => c.field.id === f.id)) continue;
      cols.push({ field: f, width: "w-[130px]" });
    }
    return cols;
  }, [fields, titleField, statusField, priorityField, dueDateField, startDateField, checklistField]);

  const sorted = useMemo(() => {
    if (!sort) return records;
    return [...records].sort((a, b) => {
      const aVal = a.values[sort.field];
      const bVal = b.values[sort.field];
      const aStr = String(aVal ?? "");
      const bStr = String(bVal ?? "");
      const cmp = aStr.localeCompare(bStr);
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [records, sort]);

  const toggleSort = (fieldId: string) => {
    if (sort?.field === fieldId) {
      setSort(sort.dir === "asc" ? { field: fieldId, dir: "desc" } : null);
    } else {
      setSort({ field: fieldId, dir: "asc" });
    }
  };

  const startEdit = (recordId: string, fieldId: string, currentValue: unknown) => {
    setEditingCell({ recordId, fieldId });
    setEditValue(currentValue != null ? String(currentValue) : "");
  };

  const commitEdit = () => {
    if (!editingCell) return;
    patchRecord.mutate({
      recordId: editingCell.recordId,
      values: { [editingCell.fieldId]: editValue || null },
    });
    setEditingCell(null);
  };

  const updateFieldValue = (recordId: string, fieldId: string, value: FieldValue) => {
    patchRecord.mutate({ recordId, values: { [fieldId]: value } });
  };

  const handleAddRow = () => {
    if (!newTitle.trim() || !titleField || !statusField) return;
    const values: Record<string, FieldValue> = {
      [titleField.id]: newTitle.trim(),
      [statusField.id]: "todo",
    };
    if (priorityField) values[priorityField.id] = "none";
    createRecord.mutate(values, { onSuccess: () => setNewTitle("") });
  };

  if (gtdLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!gtd || !tableId) {
    return (
      <div className="p-8 text-center text-sm text-text-muted">
        GTD table not available. Please try refreshing.
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border">
        <span className="text-xs text-text-muted tabular-nums">
          {records.length} item{records.length === 1 ? "" : "s"}
        </span>
        <GtdQuickAdd variant="button" />
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto">
        <table className="w-full border-collapse">
          {/* Header */}
          <thead className="sticky top-0 z-10 bg-surface">
            <tr className="border-b border-border">
              <th className="w-8 px-2 py-2" />
              {columns.map((col) => {
                const isActive = sort?.field === col.field.id;
                return (
                  <th
                    key={col.field.id}
                    className={`px-3 py-2 text-left ${col.width}`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(col.field.id)}
                      className={`flex items-center gap-1 text-xs font-medium uppercase tracking-wider transition-colors ${
                        isActive ? "text-accent" : "text-text-muted hover:text-text"
                      }`}
                    >
                      {col.field.name}
                      <ArrowUpDown size={10} className={isActive ? "text-accent" : "text-text-muted/40"} />
                      {isActive && <span className="text-[9px]">{sort?.dir === "asc" ? "↑" : "↓"}</span>}
                    </button>
                  </th>
                );
              })}
              <th className="w-10" />
            </tr>
          </thead>

          {/* Body */}
          <tbody>
            {sorted.map((record) => (
              <tr
                key={record.id}
                className="border-b border-border/40 hover:bg-surface-2/30 transition-colors group"
              >
                {/* Row number */}
                <td className="px-2 py-1.5 text-[10px] text-text-muted/40 text-center tabular-nums">
                  {sorted.indexOf(record) + 1}
                </td>

                {/* Cells */}
                {columns.map((col) => {
                  const val = record.values[col.field.id];
                  const isEditing = editingCell?.recordId === record.id && editingCell?.fieldId === col.field.id;
                  const cfg = col.field.config as Record<string, unknown> | undefined;
                  const targetType = cfg?.targetType as string | undefined;

                  // Relation fields get special rendering
                  if (col.field.type === "relation" && targetType) {
                    return (
                      <td key={col.field.id} className={`px-3 py-1.5 ${col.width}`}>
                        <RelationCell
                          targetType={targetType}
                          value={(val as string) ?? null}
                          options={
                            targetType === "bucket" ? buckets.map((b) => ({ id: b.id, name: b.name, color: (b as Record<string, unknown>).color as string | null ?? null }))
                            : targetType === "workspace" ? workspaces.map((w) => ({ id: w.id, name: w.name, color: null }))
                            : projectsForLookup.map((p) => ({ id: p.id, name: p.name, color: p.color }))
                          }
                          entityLookup={entityLookup}
                          onUpdate={(v) => updateFieldValue(record.id, col.field.id, v)}
                        />
                      </td>
                    );
                  }

                  // Multi-select (Tags)
                  if (col.field.type === "multi_select") {
                    const selected = Array.isArray(val) ? (val as string[]) : [];
                    const fieldCfg = col.field.config?.type === "multi_select" ? col.field.config : null;
                    return (
                      <td key={col.field.id} className={`px-3 py-1.5 ${col.width}`}>
                        <div className="flex flex-wrap gap-0.5">
                          {selected.length === 0 && <span className="text-xs text-text-muted/30">—</span>}
                          {selected.map((s) => {
                            const opt = fieldCfg?.options?.find((o) => o.id === s);
                            return (
                              <span key={s} className="text-[10px] px-1.5 py-0 rounded bg-surface-2 text-text-muted">
                                {opt?.label ?? s}
                              </span>
                            );
                          })}
                        </div>
                      </td>
                    );
                  }

                  return (
                    <td
                      key={col.field.id}
                      className={`px-3 py-1.5 ${col.width}`}
                    >
                      <CellRenderer
                        field={col.field}
                        value={val}
                        isEditing={isEditing}
                        editValue={editValue}
                        onEditValueChange={setEditValue}
                        onStartEdit={() => startEdit(record.id, col.field.id, val)}
                        onCommitEdit={commitEdit}
                        onCancelEdit={() => setEditingCell(null)}
                        onDirectUpdate={(v) => updateFieldValue(record.id, col.field.id, v)}
                      />
                    </td>
                  );
                })}

                {/* Delete */}
                <td className="px-2 py-1.5">
                  <button
                    type="button"
                    onClick={() => deleteRecord.mutate(record.id)}
                    className="opacity-0 group-hover:opacity-100 p-1 text-text-muted hover:text-danger rounded transition-all"
                  >
                    <Trash2 size={12} />
                  </button>
                </td>
              </tr>
            ))}

            {/* Add row */}
            <tr className="border-b border-border/20">
              <td className="px-2 py-1.5 text-center">
                <Plus size={12} className="text-text-muted/40" />
              </td>
              <td className="px-3 py-1.5" colSpan={columns.length}>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") handleAddRow(); }}
                  placeholder="Add new item..."
                  className="w-full bg-transparent text-sm text-text placeholder-text-muted/40 outline-none"
                />
              </td>
              <td />
            </tr>
          </tbody>
        </table>

        {records.length === 0 && !newTitle && (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <p className="text-sm text-text-muted mb-2">No items yet</p>
            <p className="text-xs text-text-muted/60">Type in the row above or click "Quick GTD" to add your first item</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Cell renderer with inline editing ────────────────────

function RelationCell({
  targetType,
  value,
  options,
  entityLookup,
  onUpdate,
}: {
  targetType: string;
  value: string | null;
  options: Array<{ id: string; name: string; color: string | null }>;
  entityLookup: { bucket: (id: string) => unknown; workspace: (id: string) => unknown; project: (id: string) => unknown };
  onUpdate: (v: FieldValue) => void;
}) {
  const resolved = value
    ? (entityLookup[targetType as keyof typeof entityLookup]?.(value) as { name?: string; color?: string | null } | undefined)
    : null;

  return (
    <div className="flex items-center gap-1.5">
      {resolved?.color && <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: resolved.color }} />}
      <select
        value={value ?? ""}
        onChange={(e) => onUpdate(e.target.value || null)}
        className="w-full bg-transparent text-xs text-text outline-none cursor-pointer appearance-none truncate"
      >
        <option value="">—</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>{o.name}</option>
        ))}
      </select>
    </div>
  );
}

export function CellRenderer({
  field,
  value,
  isEditing,
  editValue,
  onEditValueChange,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onDirectUpdate,
}: {
  field: BaseField;
  value: unknown;
  isEditing: boolean;
  editValue: string;
  onEditValueChange: (v: string) => void;
  onStartEdit: () => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onDirectUpdate: (v: FieldValue) => void;
}) {
  switch (field.type) {
    case "text":
    case "long_text": {
      if (isEditing) {
        return (
          <input
            type="text"
            value={editValue}
            onChange={(e) => onEditValueChange(e.target.value)}
            onBlur={onCommitEdit}
            onKeyDown={(e) => { if (e.key === "Enter") onCommitEdit(); if (e.key === "Escape") onCancelEdit(); }}
            autoFocus
            className={`w-full bg-surface-2 border border-accent/40 rounded px-2 py-0.5 text-sm text-text outline-none ${
              field.name === "Title" ? "font-medium" : ""
            }`}
          />
        );
      }
      return (
        <span
          onClick={onStartEdit}
          className={`text-sm cursor-text truncate block ${
            field.name === "Title" ? "text-text font-medium hover:text-accent" : "text-text"
          } ${!value ? "text-text-muted/30 italic" : ""}`}
        >
          {(value as string) || (field.name === "Title" ? "Untitled" : "—")}
        </span>
      );
    }

    case "select": {
      const cfg = field.config?.type === "select" ? field.config : null;
      if (!cfg) return <span className="text-xs text-text-muted">—</span>;

      if (field.name === "Status") {
        const opt = STATUS_OPTIONS.find((o) => o.value === value);
        const Icon = opt?.icon ?? Circle;
        return (
          <select
            value={(value as string) ?? ""}
            onChange={(e) => onDirectUpdate(e.target.value || null)}
            className="w-full bg-transparent text-xs text-text outline-none cursor-pointer appearance-none"
          >
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        );
      }

      if (field.name === "Priority") {
        const opt = PRIORITY_OPTIONS.find((o) => o.value === value);
        return (
          <div className="flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${opt?.dot ?? "bg-priority-none"}`} />
            <select
              value={(value as string) ?? "none"}
              onChange={(e) => onDirectUpdate(e.target.value || null)}
              className="bg-transparent text-xs text-text outline-none cursor-pointer appearance-none"
            >
              {PRIORITY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
        );
      }

      // Generic select
      return (
        <select
          value={(value as string) ?? ""}
          onChange={(e) => onDirectUpdate(e.target.value || null)}
          className="w-full bg-transparent text-xs text-text outline-none cursor-pointer"
        >
          <option value="">—</option>
          {cfg.options.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>
      );
    }

    case "date":
    case "datetime": {
      const dateVal = typeof value === "string" ? value.slice(0, 10) : "";
      const isOverdue = dateVal && new Date(dateVal) < new Date(new Date().toISOString().slice(0, 10));
      return (
        <input
          type="date"
          value={dateVal}
          onChange={(e) => onDirectUpdate(e.target.value ? new Date(e.target.value).toISOString() : null)}
          className={`w-full bg-transparent text-xs outline-none cursor-pointer ${
            isOverdue ? "text-danger" : "text-text"
          }`}
        />
      );
    }

    case "checklist": {
      const items = Array.isArray(value) ? (value as Array<{ text: string; checked: boolean }>) : [];
      const done = items.filter((i) => i.checked).length;
      return (
        <span className="text-xs text-text-muted">
          {items.length > 0 ? `${done}/${items.length}` : "—"}
        </span>
      );
    }

    case "checkbox": {
      return (
        <input
          type="checkbox"
          checked={value === true}
          onChange={(e) => onDirectUpdate(e.target.checked)}
          className="accent-accent cursor-pointer"
        />
      );
    }

    case "number": {
      if (isEditing) {
        return (
          <input
            type="number"
            value={editValue}
            onChange={(e) => onEditValueChange(e.target.value)}
            onBlur={onCommitEdit}
            onKeyDown={(e) => { if (e.key === "Enter") onCommitEdit(); if (e.key === "Escape") onCancelEdit(); }}
            autoFocus
            className="w-full bg-surface-2 border border-accent/40 rounded px-2 py-0.5 text-sm text-text outline-none tabular-nums"
          />
        );
      }
      return (
        <span onClick={onStartEdit} className="text-sm text-text cursor-text tabular-nums">
          {value != null ? String(value) : "—"}
        </span>
      );
    }

    case "url": {
      if (isEditing) {
        return (
          <input
            type="url"
            value={editValue}
            onChange={(e) => onEditValueChange(e.target.value)}
            onBlur={onCommitEdit}
            onKeyDown={(e) => { if (e.key === "Enter") onCommitEdit(); if (e.key === "Escape") onCancelEdit(); }}
            autoFocus
            placeholder="https://"
            className="w-full bg-surface-2 border border-accent/40 rounded px-2 py-0.5 text-sm text-text outline-none"
          />
        );
      }
      if (!value) {
        return <span onClick={onStartEdit} className="text-xs text-text-muted/30 cursor-text">—</span>;
      }
      const href = safeLinkHref(value);
      // A stored address that is not safe to open is shown as text and opens
      // the editor instead, so it can be corrected.
      return href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-xs text-accent hover:underline truncate block">
          {String(value).replace(/^https?:\/\//, "")}
        </a>
      ) : (
        <span onClick={onStartEdit} className="text-xs text-text truncate block cursor-text">
          {String(value)}
        </span>
      );
    }

    case "relation": {
      // Handled by parent via entityLookup — this won't be called directly
      return (
        <span className="text-xs text-text-muted truncate">
          {value ? String(value).slice(0, 8) + "…" : "—"}
        </span>
      );
    }

    default: {
      if (isEditing) {
        return (
          <input
            type="text"
            value={editValue}
            onChange={(e) => onEditValueChange(e.target.value)}
            onBlur={onCommitEdit}
            onKeyDown={(e) => { if (e.key === "Enter") onCommitEdit(); if (e.key === "Escape") onCancelEdit(); }}
            autoFocus
            className="w-full bg-surface-2 border border-accent/40 rounded px-2 py-0.5 text-sm text-text outline-none"
          />
        );
      }
      return (
        <span onClick={onStartEdit} className="text-sm text-text cursor-text truncate block">
          {value != null ? String(value) : "—"}
        </span>
      );
    }
  }
}
