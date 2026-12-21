"use client";

import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Loader2, ChevronDown, ChevronRight, ListChecks, Database, AlertTriangle, Plus, Trash2 } from "lucide-react";
import { useUpdateSpaceContentType } from "../../hooks/useSpaces";
import { useBaseTables, useBaseTable } from "../../hooks/useBaseTables";
import { isDefaultSpaceField } from "./contentTypeOverrides";
import type { BaseField, SelectOption, SpaceContentTypeDTO, ContentTypeFieldOverride } from "@axon/shared-types";

type Props = {
  workspaceId: string;
  spaceId: string;
  contentType: SpaceContentTypeDTO;
  fields: BaseField[];
  open: boolean;
  onClose: () => void;
};

const COLORS = [
  "#7C6FF7", "#F87171", "#34D399", "#FBBF24", "#60A5FA",
  "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8", "#888884",
];

export function ContentTypeEditDialog({ workspaceId, spaceId, contentType, fields, open, onClose }: Props) {
  const updateMut = useUpdateSpaceContentType(spaceId);
  const liveFields = fields.filter((f) => !f.deletedAt);

  const [name, setName] = useState(contentType.name);
  const [icon, setIcon] = useState<string>(contentType.icon ?? "");
  const [color, setColor] = useState(contentType.color ?? COLORS[0]!);
  const [includedFieldIds, setIncludedFieldIds] = useState<string[]>(contentType.fieldIds);
  const [overrides, setOverrides] = useState<Record<string, ContentTypeFieldOverride>>(contentType.fieldOverrides ?? {});
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName(contentType.name);
      setIcon(contentType.icon ?? "");
      setColor(contentType.color ?? COLORS[0]!);
      setIncludedFieldIds(contentType.fieldIds);
      setOverrides(contentType.fieldOverrides ?? {});
      setErr(null);
    }
  }, [open, contentType]);

  const toggleField = (fieldId: string) => {
    setIncludedFieldIds((prev) =>
      prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : [...prev, fieldId],
    );
  };

  const save = async () => {
    if (!name.trim()) {
      setErr("Name is required.");
      return;
    }
    setErr(null);
    // Drop overrides for fields no longer included so they don't accumulate.
    const cleanOverrides: Record<string, ContentTypeFieldOverride> = {};
    for (const [fid, ov] of Object.entries(overrides)) {
      if (includedFieldIds.includes(fid)) cleanOverrides[fid] = ov;
    }
    try {
      await updateMut.mutateAsync({
        contentTypeId: contentType.id,
        patch: {
          name: name.trim(),
          icon: icon.trim() || null,
          color,
          fieldIds: includedFieldIds,
          fieldOverrides: cleanOverrides,
        },
      });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to save");
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && !updateMut.isPending && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl max-h-[88vh] bg-surface border border-border rounded-lg shadow-2xl z-50 flex flex-col">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-text">Edit post type</Dialog.Title>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-5">
            {err && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{err}</span>
              </div>
            )}

            {/* Basics */}
            <section className="space-y-3">
              <h3 className="text-[10px] uppercase tracking-wide text-text-muted font-medium">Basics</h3>
              <div className="grid grid-cols-[1fr_64px] gap-2">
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
                  <label className="text-xs text-text-muted block mb-1">Icon</label>
                  <input
                    type="text"
                    value={icon}
                    onChange={(e) => setIcon(e.target.value)}
                    placeholder="🐛"
                    maxLength={4}
                    className="w-full bg-bg border border-border rounded-md px-2 py-1.5 text-center text-sm text-text focus:outline-none focus:border-accent"
                  />
                </div>
              </div>
              <div>
                <label className="text-xs text-text-muted block mb-1">Color</label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      className={`w-5 h-5 rounded-full border-2 transition-all ${color === c ? "border-text scale-110" : "border-transparent"}`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
            </section>

            {/* Fields */}
            <section className="space-y-2">
              <h3 className="text-[10px] uppercase tracking-wide text-text-muted font-medium">
                Fields on the entry form ({includedFieldIds.length} / {liveFields.length})
              </h3>
              <div className="space-y-1 border border-border rounded-md bg-bg p-1.5">
                {liveFields.length === 0 && (
                  <p className="text-[10px] text-text-muted italic px-2 py-1">No fields on this space yet.</p>
                )}
                {liveFields.map((f) => {
                  const locked = isDefaultSpaceField(f);
                  const included = locked || includedFieldIds.includes(f.id);
                  return (
                    <label
                      key={f.id}
                      className={`flex items-center gap-2 px-2 py-1.5 rounded-md ${
                        locked ? "" : "hover:bg-surface-2 cursor-pointer"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={included}
                        disabled={locked}
                        onChange={() => toggleField(f.id)}
                        className="accent-accent"
                      />
                      <span className="text-xs text-text flex-1 truncate">{f.name}</span>
                      <span className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded">{f.type}</span>
                      {f.isPrimary && (
                        <span className="text-[10px] text-accent bg-accent/10 px-1.5 py-0.5 rounded">primary</span>
                      )}
                      {locked && !f.isPrimary && (
                        <span className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded">always</span>
                      )}
                    </label>
                  );
                })}
              </div>
              <p className="text-[10px] text-text-muted">
                Primary field, category, and tag fields are always included on every entry form.
              </p>
            </section>

            {/* Per-field overrides */}
            <section className="space-y-2">
              <h3 className="text-[10px] uppercase tracking-wide text-text-muted font-medium">Per-type overrides</h3>
              <p className="text-[10px] text-text-muted">
                Select / multi-select fields can use a different option list for this post type. Leave the toggle off
                to share the field&apos;s default settings.
              </p>
              <div className="space-y-1.5">
                {liveFields
                  .filter((f) => (f.type === "select" || f.type === "multi_select") && includedFieldIds.includes(f.id))
                  .map((f) => (
                    <OverrideRow
                      key={f.id}
                      workspaceId={workspaceId}
                      field={f}
                      override={overrides[f.id]}
                      onChange={(ov) =>
                        setOverrides((prev) => {
                          if (!ov) {
                            const next = { ...prev };
                            delete next[f.id];
                            return next;
                          }
                          return { ...prev, [f.id]: ov };
                        })
                      }
                    />
                  ))}
                {liveFields.filter((f) => (f.type === "select" || f.type === "multi_select") && includedFieldIds.includes(f.id)).length === 0 && (
                  <p className="text-[10px] text-text-muted italic">No selectable fields included in this type.</p>
                )}
              </div>
            </section>
          </div>

          <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              disabled={updateMut.isPending}
              className="px-3 py-1.5 text-xs text-text-muted hover:text-text"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={updateMut.isPending}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50"
            >
              {updateMut.isPending && <Loader2 size={12} className="animate-spin" />}
              Save
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function OverrideRow({
  workspaceId,
  field,
  override,
  onChange,
}: {
  workspaceId: string;
  field: BaseField;
  override: ContentTypeFieldOverride | undefined;
  onChange: (ov: ContentTypeFieldOverride | null) => void;
}) {
  const [open, setOpen] = useState(!!override);
  const enabled = !!override;
  const mode: "inline" | "linked" = override?.optionsMode ?? (override?.sourceTableId ? "linked" : "inline");

  return (
    <div className="border border-border rounded-md bg-bg">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-2 py-1.5 text-left"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="text-xs text-text flex-1 truncate">{field.name}</span>
        {enabled ? (
          <span className="text-[10px] text-accent bg-accent/10 px-1.5 py-0.5 rounded">overridden</span>
        ) : (
          <span className="text-[10px] text-text-muted">default</span>
        )}
      </button>
      {open && (
        <div className="border-t border-border p-2.5 space-y-2">
          <label className="flex items-center gap-2 text-xs text-text cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => onChange(e.target.checked ? { optionsMode: "inline", options: [] } : null)}
              className="accent-accent"
            />
            Override for this post type
          </label>
          {enabled && override && (
            <OverrideEditor
              workspaceId={workspaceId}
              mode={mode}
              override={override}
              onChange={onChange}
            />
          )}
        </div>
      )}
    </div>
  );
}

function OverrideEditor({
  workspaceId,
  mode,
  override,
  onChange,
}: {
  workspaceId: string;
  mode: "inline" | "linked";
  override: ContentTypeFieldOverride;
  onChange: (ov: ContentTypeFieldOverride) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <ModePill
          active={mode === "inline"}
          onClick={() => onChange({ optionsMode: "inline", options: override.options ?? [] })}
          icon={<ListChecks size={11} />}
          label="Inline list"
        />
        <ModePill
          active={mode === "linked"}
          onClick={() =>
            onChange({
              optionsMode: "linked",
              options: override.options ?? [],
              sourceTableId: override.sourceTableId,
              sourceLabelFieldId: override.sourceLabelFieldId,
            })
          }
          icon={<Database size={11} />}
          label="Linked table"
        />
      </div>
      {mode === "inline" ? (
        <InlineOptionsEditor
          options={override.options ?? []}
          onChange={(opts) => onChange({ ...override, optionsMode: "inline", options: opts })}
        />
      ) : (
        <LinkedPicker
          workspaceId={workspaceId}
          tableId={override.sourceTableId ?? ""}
          labelFieldId={override.sourceLabelFieldId ?? ""}
          onTableChange={(id) =>
            onChange({ ...override, optionsMode: "linked", sourceTableId: id, sourceLabelFieldId: undefined })
          }
          onLabelChange={(id) => onChange({ ...override, optionsMode: "linked", sourceLabelFieldId: id })}
        />
      )}
    </div>
  );
}

function ModePill({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] rounded-md border transition-colors ${
        active ? "border-accent text-accent bg-accent/10" : "border-border text-text-muted hover:text-text"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function InlineOptionsEditor({
  options,
  onChange,
}: {
  options: SelectOption[];
  onChange: (opts: SelectOption[]) => void;
}) {
  const COLORS_LOCAL = ["#7C6FF7", "#F87171", "#34D399", "#FBBF24", "#60A5FA", "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8", "#888884"];
  const addOption = () => {
    const color = COLORS_LOCAL[options.length % COLORS_LOCAL.length]!;
    onChange([...options, { id: crypto.randomUUID(), label: "New option", color }]);
  };
  return (
    <div className="space-y-1">
      {options.length === 0 && (
        <p className="text-[10px] text-text-muted italic">No override options yet.</p>
      )}
      {options.map((opt, idx) => (
        <div key={opt.id} className="flex items-center gap-1.5">
          <div
            className="w-4 h-4 rounded-full border border-border shrink-0"
            style={{ backgroundColor: opt.color }}
          />
          <input
            type="text"
            value={opt.label}
            onChange={(e) => {
              const next = [...options];
              next[idx] = { ...opt, label: e.target.value };
              onChange(next);
            }}
            className="flex-1 bg-surface border border-border rounded-md px-2 py-0.5 text-[11px] text-text focus:outline-none focus:border-accent"
          />
          <button
            type="button"
            onClick={() => onChange(options.filter((_, i) => i !== idx))}
            className="p-0.5 text-text-muted hover:text-danger"
          >
            <Trash2 size={10} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={addOption}
        className="inline-flex items-center gap-1 text-[10px] text-accent hover:text-accent-hover mt-1"
      >
        <Plus size={10} /> Add option
      </button>
    </div>
  );
}

function LinkedPicker({
  workspaceId,
  tableId,
  labelFieldId,
  onTableChange,
  onLabelChange,
}: {
  workspaceId: string;
  tableId: string;
  labelFieldId: string;
  onTableChange: (id: string) => void;
  onLabelChange: (id: string) => void;
}) {
  const { data: tables } = useBaseTables(workspaceId);
  const { data: table } = useBaseTable(tableId || undefined);
  const targetFields = useMemo(() => (table?.fields ?? []).filter((f) => !f.deletedAt), [table]);

  return (
    <div className="grid grid-cols-2 gap-2">
      <div>
        <label className="text-[10px] text-text-muted block mb-1">Table</label>
        <select
          value={tableId}
          onChange={(e) => onTableChange(e.target.value)}
          className="w-full bg-surface border border-border rounded-md px-2 py-1 text-[11px] text-text focus:outline-none focus:border-accent"
        >
          <option value="">Select a table</option>
          {(tables ?? []).map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="text-[10px] text-text-muted block mb-1">Label column</label>
        <select
          value={labelFieldId}
          onChange={(e) => onLabelChange(e.target.value)}
          disabled={!tableId}
          className="w-full bg-surface border border-border rounded-md px-2 py-1 text-[11px] text-text focus:outline-none focus:border-accent disabled:opacity-50"
        >
          <option value="">Use primary</option>
          {targetFields.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>
    </div>
  );
}
