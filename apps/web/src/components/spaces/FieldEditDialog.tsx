"use client";

import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Plus, Trash2, Database, ListChecks, AlertTriangle, Loader2 } from "lucide-react";
import { useUpdateBaseField, useBaseTables, useBaseTable, useBaseRecords } from "../../hooks/useBaseTables";
import type { BaseField, SelectOption, FieldTypeConfig } from "@axon/shared-types";
import { OPTION_COLORS, newSelectOption } from "@axon/shared-types";

type Props = {
  workspaceId: string;
  tableId: string;
  field: BaseField;
  open: boolean;
  onClose: () => void;
};

type SourceMode = "inline" | "linked";

export function FieldEditDialog({ workspaceId, tableId, field, open, onClose }: Props) {
  const updateField = useUpdateBaseField(tableId);
  const isSelect = field.type === "select" || field.type === "multi_select";

  const seed = useMemo(() => {
    const cfg = (field.config ?? {}) as {
      options?: SelectOption[];
      inlineOptions?: SelectOption[];
      sourceTableId?: string;
      sourceLabelFieldId?: string;
      optionsMode?: SourceMode;
    };
    const mode: SourceMode = cfg.optionsMode ?? (cfg.sourceTableId ? "linked" : "inline");
    // The API exposes the pure stored inline list under `inlineOptions` in
    // both modes (in linked mode `options` is the live-resolved list, in
    // inline mode `options` already equals inlineOptions).
    const storedInline = cfg.inlineOptions ?? cfg.options ?? [];
    return {
      mode,
      inlineOptions: storedInline,
      sourceTableId: cfg.sourceTableId ?? "",
      sourceLabelFieldId: cfg.sourceLabelFieldId ?? "",
    };
  }, [field]);

  const [name, setName] = useState(field.name);
  const [options, setOptions] = useState<SelectOption[]>(isSelect ? seed.inlineOptions : []);
  const [mode, setMode] = useState<SourceMode>(seed.mode);
  const [sourceTableId, setSourceTableId] = useState(seed.sourceTableId);
  const [sourceLabelFieldId, setSourceLabelFieldId] = useState(seed.sourceLabelFieldId);
  const [err, setErr] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);

  useEffect(() => {
    if (open) {
      setName(field.name);
      setOptions(isSelect ? seed.inlineOptions : []);
      setMode(seed.mode);
      setSourceTableId(seed.sourceTableId);
      setSourceLabelFieldId(seed.sourceLabelFieldId);
      setErr(null);
      setShowImport(false);
    }
  }, [open, field.name, isSelect, seed]);

  const addOption = () => {
    setOptions((prev) => [...prev, newSelectOption("New option", prev.length)]);
  };
  const removeOption = (id: string) => setOptions((prev) => prev.filter((o) => o.id !== id));
  const patchOption = (id: string, patch: Partial<SelectOption>) =>
    setOptions((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setErr("Name is required.");
      return;
    }
    setErr(null);

    const patch: { name?: string; config?: FieldTypeConfig; confirm?: boolean } = {};
    if (trimmed !== field.name) patch.name = trimmed;

    if (isSelect) {
      const type = field.type as "select" | "multi_select";
      if (mode === "linked" && !sourceTableId) {
        setErr("Pick a source table.");
        return;
      }
      // Always persist BOTH the inline list and the link config so the user
      // can switch modes without losing either. `optionsMode` decides which
      // one is active for display.
      const cleanInline = options
        .map((o) => ({ ...o, label: o.label.trim() }))
        .filter((o) => o.label.length > 0);
      patch.config = {
        type,
        options: cleanInline,
        ...(sourceTableId ? { sourceTableId } : {}),
        ...(sourceLabelFieldId ? { sourceLabelFieldId } : {}),
        optionsMode: mode,
      };
      patch.confirm = true;
    }

    if (!patch.name && !patch.config) {
      onClose();
      return;
    }
    try {
      await updateField.mutateAsync({ fieldId: field.id, patch });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to save");
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && !updateField.isPending && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg max-h-[85vh] bg-surface border border-border rounded-lg shadow-2xl z-50 flex flex-col">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-text">Edit field</Dialog.Title>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {err && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{err}</span>
              </div>
            )}

            <div>
              <label className="text-xs text-text-muted block mb-1">Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
              />
            </div>

            <div>
              <label className="text-xs text-text-muted block mb-1">Type</label>
              <div className="text-xs text-text-muted bg-surface-2 border border-border rounded-md px-3 py-1.5">
                {field.type} <span className="text-text-muted/60">(read-only)</span>
              </div>
            </div>

            {isSelect && (
              <div>
                <label className="text-xs text-text-muted block mb-2">Options source</label>
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <ModeCard
                    active={mode === "inline"}
                    icon={<ListChecks size={14} />}
                    title="Inline list"
                    description="Define options here"
                    onClick={() => setMode("inline")}
                  />
                  <ModeCard
                    active={mode === "linked"}
                    icon={<Database size={14} />}
                    title="Linked table"
                    description="Pull live from a data table"
                    onClick={() => setMode("linked")}
                  />
                </div>

                {mode === "linked" ? (
                  <LinkedTablePicker
                    workspaceId={workspaceId}
                    excludeTableId={tableId}
                    tableId={sourceTableId}
                    labelFieldId={sourceLabelFieldId}
                    onTableChange={(id) => {
                      setSourceTableId(id);
                      setSourceLabelFieldId("");
                    }}
                    onLabelChange={setSourceLabelFieldId}
                  />
                ) : (
                  <div>
                    <div className="space-y-1.5">
                      {options.length === 0 && (
                        <p className="text-[10px] text-text-muted italic">No options yet.</p>
                      )}
                      {options.map((opt) => (
                        <div key={opt.id} className="flex items-center gap-2">
                          <ColorSwatch
                            color={opt.color}
                            onChange={(c) => patchOption(opt.id, { color: c })}
                          />
                          <input
                            type="text"
                            value={opt.label}
                            onChange={(e) => patchOption(opt.id, { label: e.target.value })}
                            className="flex-1 bg-bg border border-border rounded-md px-2 py-1 text-xs text-text focus:outline-none focus:border-accent"
                          />
                          <button
                            type="button"
                            onClick={() => removeOption(opt.id)}
                            className="p-1 text-text-muted hover:text-danger"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={addOption}
                        className="inline-flex items-center gap-1 text-xs text-accent hover:text-accent-hover"
                      >
                        <Plus size={12} /> Add option
                      </button>
                      <span className="text-text-muted text-[10px]">·</span>
                      <button
                        type="button"
                        onClick={() => setShowImport((v) => !v)}
                        className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-accent"
                      >
                        <Database size={11} /> Import from table
                      </button>
                    </div>
                    {showImport && (
                      <ImportFromTablePanel
                        workspaceId={workspaceId}
                        excludeTableId={tableId}
                        existing={options}
                        onCancel={() => setShowImport(false)}
                        onImport={(items) => {
                          const existingLabels = new Set(options.map((o) => o.label.toLowerCase()));
                          const startColor = options.length;
                          const additions = items
                            .filter((i) => !existingLabels.has(i.label.toLowerCase()))
                            .map((a, idx) => ({
                              id: crypto.randomUUID(),
                              label: a.label,
                              color: OPTION_COLORS[(startColor + idx) % OPTION_COLORS.length]!,
                            }));
                          setOptions((prev) => [...prev, ...additions]);
                          setShowImport(false);
                        }}
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              disabled={updateField.isPending}
              className="px-3 py-1.5 text-xs text-text-muted hover:text-text"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={updateField.isPending}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50"
            >
              {updateField.isPending && <Loader2 size={12} className="animate-spin" />}
              Save
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ModeCard({
  active,
  icon,
  title,
  description,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-col items-start gap-1 p-2.5 rounded-md border text-left transition-colors ${
        active
          ? "border-accent bg-accent/5"
          : "border-border bg-bg hover:border-accent/40"
      }`}
    >
      <div className={`flex items-center gap-1.5 text-xs font-medium ${active ? "text-accent" : "text-text"}`}>
        {icon}
        {title}
      </div>
      <div className="text-[10px] text-text-muted leading-tight">{description}</div>
    </button>
  );
}

function ColorSwatch({ color, onChange }: { color: string; onChange: (color: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-5 h-5 rounded-full border-2 border-border hover:border-text"
        style={{ backgroundColor: color }}
      />
      {open && (
        <div className="absolute z-10 top-6 left-0 bg-surface border border-border rounded-md shadow-lg p-1.5 grid grid-cols-6 gap-1">
          {OPTION_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => {
                onChange(c);
                setOpen(false);
              }}
              className="w-4 h-4 rounded-full border border-border hover:border-text"
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ImportFromTablePanel({
  workspaceId,
  excludeTableId,
  existing,
  onImport,
  onCancel,
}: {
  workspaceId: string;
  excludeTableId: string;
  existing: SelectOption[];
  onImport: (items: Array<{ id: string; label: string }>) => void;
  onCancel: () => void;
}) {
  const { data: tables, isLoading: tablesLoading } = useBaseTables(workspaceId);
  const filteredTables = (tables ?? []).filter((t) => t.id !== excludeTableId);
  const [tableId, setTableId] = useState<string>("");
  const { data: records, isLoading: recordsLoading } = useBaseRecords(tableId || undefined);
  const { data: table } = useBaseTable(tableId || undefined);
  const [labelFieldId, setLabelFieldId] = useState<string>("");

  useEffect(() => {
    if (table && !labelFieldId) {
      const primary = table.fields.find((f) => f.isPrimary) ?? table.fields[0];
      if (primary) setLabelFieldId(primary.id);
    }
  }, [table, labelFieldId]);

  const items = useMemo(() => {
    if (!records || !labelFieldId) return [];
    return records.items
      .map((r) => {
        const raw = r.values[labelFieldId];
        return { id: r.id, label: typeof raw === "string" ? raw : String(raw ?? "") };
      })
      .filter((i) => i.label.length > 0);
  }, [records, labelFieldId]);

  const existingLabels = useMemo(
    () => new Set(existing.map((o) => o.label.toLowerCase())),
    [existing],
  );
  const newCount = items.filter((i) => !existingLabels.has(i.label.toLowerCase())).length;

  return (
    <div className="border border-border rounded-md bg-bg p-3 mt-2 space-y-2">
      <p className="text-[10px] text-text-muted">
        One-shot import. Each record below becomes an editable option in the inline list — they are
        not kept in sync with the source after import.
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-[10px] text-text-muted block mb-1">Table</label>
          <select
            value={tableId}
            onChange={(e) => {
              setTableId(e.target.value);
              setLabelFieldId("");
            }}
            disabled={tablesLoading}
            className="w-full bg-surface border border-border rounded-md px-2 py-1 text-xs text-text focus:outline-none focus:border-accent"
          >
            <option value="">{tablesLoading ? "Loading..." : "Select a table"}</option>
            {filteredTables.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-1">Label column</label>
          <select
            value={labelFieldId}
            onChange={(e) => setLabelFieldId(e.target.value)}
            disabled={!tableId || !table}
            className="w-full bg-surface border border-border rounded-md px-2 py-1 text-xs text-text focus:outline-none focus:border-accent disabled:opacity-50"
          >
            <option value="">{!tableId ? "Pick table first" : "Use primary"}</option>
            {table?.fields
              .filter((f) => !f.deletedAt)
              .map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
          </select>
        </div>
      </div>
      <div className="text-[10px] text-text-muted">
        {tableId
          ? recordsLoading
            ? "Loading records..."
            : `${newCount} new, ${items.length - newCount} already present`
          : null}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-2 py-1 text-[10px] text-text-muted hover:text-text"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onImport(items)}
          disabled={newCount === 0}
          className="px-2 py-1 text-[10px] bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50"
        >
          Import {newCount > 0 ? `(${newCount})` : ""}
        </button>
      </div>
    </div>
  );
}

function LinkedTablePicker({
  workspaceId,
  excludeTableId,
  tableId,
  labelFieldId,
  onTableChange,
  onLabelChange,
}: {
  workspaceId: string;
  excludeTableId: string;
  tableId: string;
  labelFieldId: string;
  onTableChange: (tableId: string) => void;
  onLabelChange: (fieldId: string) => void;
}) {
  const { data: tables, isLoading: tablesLoading } = useBaseTables(workspaceId);
  const filteredTables = (tables ?? []).filter((t) => t.id !== excludeTableId);
  const { data: table } = useBaseTable(tableId || undefined);

  // Default to the primary field if no label is set yet.
  useEffect(() => {
    if (table && !labelFieldId) {
      const primary = table.fields.find((f) => f.isPrimary) ?? table.fields[0];
      if (primary) onLabelChange(primary.id);
    }
  }, [table, labelFieldId, onLabelChange]);

  return (
    <div className="border border-border rounded-md bg-bg p-3 space-y-2">
      <p className="text-[10px] text-text-muted">
        Options stay in sync with this table&apos;s records. Adding, renaming, or removing a record
        updates the options automatically.
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-[10px] text-text-muted block mb-1">Table</label>
          <select
            value={tableId}
            onChange={(e) => onTableChange(e.target.value)}
            disabled={tablesLoading}
            className="w-full bg-surface border border-border rounded-md px-2 py-1 text-xs text-text focus:outline-none focus:border-accent"
          >
            <option value="">{tablesLoading ? "Loading..." : "Select a table"}</option>
            {filteredTables.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-1">Label column</label>
          <select
            value={labelFieldId}
            onChange={(e) => onLabelChange(e.target.value)}
            disabled={!tableId || !table}
            className="w-full bg-surface border border-border rounded-md px-2 py-1 text-xs text-text focus:outline-none focus:border-accent disabled:opacity-50"
          >
            <option value="">{!tableId ? "Pick table first" : "Use primary"}</option>
            {table?.fields
              .filter((f) => !f.deletedAt)
              .map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
          </select>
        </div>
      </div>
    </div>
  );
}
