"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import { ChevronLeft, ChevronRight, Filter, X, Eye, EyeOff, Plus, Trash2, Download } from "lucide-react";
import { InlineCellEditor } from "./InlineCellEditor";
import { usePatchBaseRecord, useCreateBaseRecord, useDeleteBaseRecord } from "../../../hooks/useBaseTables";
import { csvCell, type FieldValue } from "@axon/shared-types";

type Field = { id: string; name: string; type: string; options?: string[] };

type Props = {
  fields: Field[];
  records: Array<Record<string, unknown>>;
  aggregations: Record<string, unknown>;
  editMode?: string;
  sourceId?: string;
};

const PAGE_SIZE = 25;

function renderCellValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    if (Array.isArray(value)) return value.map(renderCellValue).join(", ");
    return JSON.stringify(value);
  }
  return String(value);
}

export function EmbedTableView({ fields, records, aggregations, editMode = "readonly", sourceId }: Props) {
  const [currentPage, setCurrentPage] = useState(0);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [showColumnFilter, setShowColumnFilter] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; fieldId: string } | null>(null);
  const [localRecords, setLocalRecords] = useState<Array<Record<string, unknown>> | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const patchRecord = usePatchBaseRecord(sourceId ?? "");
  const createRecord = useCreateBaseRecord(sourceId ?? "");
  const deleteRecord = useDeleteBaseRecord(sourceId ?? "");

  const isEditable = editMode !== "readonly" && !!sourceId;
  const isFull = editMode === "full" && !!sourceId;

  // Use localRecords if we have optimistic updates, otherwise use props
  const effectiveRecords = localRecords ?? records;

  // Reset localRecords when upstream records change
  const recordsRef = useMemo(() => JSON.stringify(records.map(r => (r as Record<string, unknown>).id)), [records]);
  useEffect(() => { setLocalRecords(null); }, [recordsRef]);

  const handleCellClick = useCallback((rowIdx: number, fieldId: string) => {
    if (!isEditable) return;
    setEditingCell({ rowIdx, fieldId });
  }, [isEditable]);

  const handleCellCommit = useCallback((rowIdx: number, fieldId: string, newValue: unknown) => {
    const record = effectiveRecords[currentPage * PAGE_SIZE + rowIdx];
    if (!record) return;
    const recordId = record.id as string;
    if (!recordId) return;

    // Optimistic local update
    setLocalRecords(prev => {
      const arr = prev ?? [...records];
      const absIdx = currentPage * PAGE_SIZE + rowIdx;
      const updated = { ...arr[absIdx] };
      const vals = { ...((updated.values ?? updated) as Record<string, unknown>) };
      vals[fieldId] = newValue;
      updated.values = vals;
      const next = [...arr];
      next[absIdx] = updated;
      return next;
    });

    patchRecord.mutate({ recordId, values: { [fieldId]: newValue as FieldValue } });
    setEditingCell(null);
  }, [effectiveRecords, currentPage, records, patchRecord]);

  const handleAddRow = useCallback(() => {
    if (!sourceId) return;
    createRecord.mutate({});
  }, [sourceId, createRecord]);

  const handleDeleteRow = useCallback((recordId: string) => {
    if (!sourceId) return;
    // Optimistic removal
    setLocalRecords(prev => {
      const arr = prev ?? [...records];
      return arr.filter(r => (r as Record<string, unknown>).id !== recordId);
    });
    deleteRecord.mutate(recordId);
    setConfirmDeleteId(null);
  }, [sourceId, records, deleteRecord]);

  const visibleFields = useMemo(
    () => fields.filter(f => !hiddenColumns.has(f.id)),
    [fields, hiddenColumns],
  );

  const filteredRecords = useMemo(() => {
    if (!searchFilter) return effectiveRecords;
    const q = searchFilter.toLowerCase();
    return effectiveRecords.filter(record => {
      const values = (record.values ?? record) as Record<string, unknown>;
      return Object.values(values).some(v => renderCellValue(v).toLowerCase().includes(q));
    });
  }, [effectiveRecords, searchFilter]);

  const totalPages = Math.ceil(filteredRecords.length / PAGE_SIZE);
  const pageRecords = filteredRecords.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const hasAggregations = Object.keys(aggregations).length > 0;

  const toggleColumn = (fieldId: string) => {
    setHiddenColumns(prev => {
      const next = new Set(prev);
      if (next.has(fieldId)) next.delete(fieldId);
      else next.add(fieldId);
      return next;
    });
  };

  const handleExportCsv = useCallback(() => {
    const header = visibleFields.map(f => csvCell(f.name)).join(",");
    const rows = filteredRecords.map(record => {
      const values = (record.values ?? record) as Record<string, unknown>;
      return visibleFields.map(f => csvCell(renderCellValue(values[f.id]))).join(",");
    });
    const csv = [header, ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "export.csv";
    a.click();
    URL.revokeObjectURL(url);
  }, [visibleFields, filteredRecords]);

  if (fields.length === 0) {
    return <p className="text-sm text-text-muted text-center py-6">No fields to display</p>;
  }

  return (
    <div className="flex flex-col" style={{ height: "60vh" }}>
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-surface-2 rounded-t-md flex-shrink-0">
        <div className="relative flex-1">
          <input
            type="text"
            value={searchFilter}
            onChange={e => { setSearchFilter(e.target.value); setCurrentPage(0); }}
            placeholder="Filter records..."
            className="w-full text-xs bg-bg border border-border rounded px-2.5 py-1.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
          {searchFilter && (
            <button type="button" onClick={() => setSearchFilter("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text">
              <X size={12} />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowColumnFilter(!showColumnFilter)}
          className={`flex items-center gap-1 px-2 py-1.5 text-xs rounded border transition-colors ${showColumnFilter ? "border-accent text-accent bg-accent/10" : "border-border text-text-muted hover:text-text hover:bg-surface"}`}
        >
          <Filter size={12} />
          Columns
          {hiddenColumns.size > 0 && <span className="bg-accent text-white text-[10px] px-1 rounded-full">{hiddenColumns.size}</span>}
        </button>
        <button
          type="button"
          onClick={handleExportCsv}
          className="flex items-center gap-1 px-2 py-1.5 text-xs rounded border border-border text-text-muted hover:text-text hover:bg-surface transition-colors"
        >
          <Download size={12} />
          Export
        </button>
        <span className="text-[10px] text-text-muted">
          {filteredRecords.length} record{filteredRecords.length !== 1 ? "s" : ""}
        </span>
      </div>

      {/* Column filter dropdown */}
      {showColumnFilter && (
        <div className="px-3 py-2 border-b border-border bg-surface flex-shrink-0">
          <div className="flex flex-wrap gap-1.5">
            {fields.map(field => {
              const hidden = hiddenColumns.has(field.id);
              return (
                <button
                  key={field.id}
                  type="button"
                  onClick={() => toggleColumn(field.id)}
                  className={`flex items-center gap-1 px-2 py-1 text-[11px] rounded-full border transition-colors ${hidden ? "border-border text-text-muted bg-surface-2 line-through" : "border-accent/30 text-text bg-accent/5"}`}
                >
                  {hidden ? <EyeOff size={10} /> : <Eye size={10} />}
                  {field.name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Table */}
      <div className="flex-1 overflow-auto min-h-0">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-surface-2 z-10">
            <tr>
              {visibleFields.map(field => (
                <th key={field.id} className="text-left px-3 py-2 text-xs font-medium text-text-muted border-b border-border whitespace-nowrap">
                  {field.name}
                  <span className="ml-1 text-[10px] text-text-muted/50">{field.type}</span>
                </th>
              ))}
              {isFull && <th className="w-10 border-b border-border" />}
            </tr>
          </thead>
          <tbody>
            {pageRecords.length === 0 ? (
              <tr>
                <td colSpan={visibleFields.length + (isFull ? 1 : 0)} className="text-center text-text-muted py-8 text-xs">
                  {searchFilter ? "No matching records" : "No records"}
                </td>
              </tr>
            ) : (
              pageRecords.map((record, rowIdx) => {
                const values = (record.values ?? record) as Record<string, unknown>;
                const recordId = record.id as string;
                return (
                  <tr key={recordId ?? rowIdx} className="group border-b border-border last:border-b-0 hover:bg-surface-2/50 transition-colors">
                    {visibleFields.map(field => {
                      const isEditing = editingCell?.rowIdx === rowIdx && editingCell?.fieldId === field.id;
                      return (
                        <td
                          key={field.id}
                          onClick={() => handleCellClick(rowIdx, field.id)}
                          className={`px-3 py-2 text-text max-w-[200px] ${isEditable ? "cursor-pointer hover:bg-surface-2" : ""} ${isEditing ? "p-0" : "truncate"}`}
                        >
                          {isEditing ? (
                            <InlineCellEditor
                              field={field}
                              value={values[field.id]}
                              onCommit={(v) => handleCellCommit(rowIdx, field.id, v)}
                              onCancel={() => setEditingCell(null)}
                            />
                          ) : (
                            renderCellValue(values[field.id])
                          )}
                        </td>
                      );
                    })}
                    {isFull && (
                      <td className="w-10 px-2 py-2 text-center">
                        {confirmDeleteId === recordId ? (
                          <div className="flex items-center gap-1">
                            <button type="button" onClick={() => handleDeleteRow(recordId)} className="text-[10px] text-danger hover:underline">Yes</button>
                            <button type="button" onClick={() => setConfirmDeleteId(null)} className="text-[10px] text-text-muted hover:underline">No</button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(recordId)}
                            className="opacity-0 group-hover:opacity-100 p-1 rounded text-text-muted hover:text-danger hover:bg-danger/10 transition-all"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
          {hasAggregations && (
            <tfoot className="sticky bottom-0 bg-surface-2 z-10">
              <tr>
                {visibleFields.map(field => (
                  <td key={field.id} className="px-3 py-2 text-xs font-medium text-text-muted border-t border-border">
                    {aggregations[field.id] !== undefined ? renderCellValue(aggregations[field.id]) : ""}
                  </td>
                ))}
                {isFull && <td className="border-t border-border" />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Add row */}
      {isEditable && (
        <div className="px-3 py-2 border-t border-border bg-surface flex-shrink-0">
          <button
            type="button"
            onClick={handleAddRow}
            disabled={createRecord.isPending}
            className="flex items-center gap-1.5 text-xs text-text-muted hover:text-accent transition-colors disabled:opacity-50"
          >
            <Plus size={13} />
            {createRecord.isPending ? "Adding..." : "Add row"}
          </button>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between px-3 py-2 border-t border-border bg-surface-2 rounded-b-md flex-shrink-0">
          <span className="text-[11px] text-text-muted">
            {currentPage * PAGE_SIZE + 1}–{Math.min((currentPage + 1) * PAGE_SIZE, filteredRecords.length)} of {filteredRecords.length}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.max(0, p - 1))}
              disabled={currentPage === 0}
              className="p-1 rounded text-text-muted hover:text-text hover:bg-surface disabled:opacity-30"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="text-[11px] text-text-muted px-2">
              {currentPage + 1} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.min(totalPages - 1, p + 1))}
              disabled={currentPage >= totalPages - 1}
              className="p-1 rounded text-text-muted hover:text-text hover:bg-surface disabled:opacity-30"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
