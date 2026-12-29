"use client";

import { useState, useMemo } from "react";
import { useParams } from "next/navigation";
import { X, Search, Plus, Trash2, GripVertical } from "lucide-react";
import { useWorkspaceBySlug } from "../../../hooks/useWorkspace";
import { useBaseTables, useBaseTable, useCreateBaseTable, useCreateBaseField } from "../../../hooks/useBaseTables";
import { errorText } from "../../../lib/api-client";
import { newSelectOption, type FieldTypeConfig, type FormFieldType, type FormFieldDef } from "@axon/shared-types";

type FieldMapping = { formFieldKey: string; targetFieldId: string; required: boolean; label: string };
type Props = {
  currentTarget?: { tableId: string; fieldMappings: { formFieldKey: string; targetFieldId: string }[] };
  onSave: (config: { targetType: string; targetId: string; fields: FormFieldDef[]; fieldMappings: { formFieldKey: string; targetFieldId: string }[] }) => void;
  onClose: () => void;
};

const FIELD_TYPES: { value: FormFieldType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "textarea", label: "Long text" },
  { value: "number", label: "Number" },
  { value: "email", label: "Email" },
  { value: "date", label: "Date" },
  { value: "url", label: "URL" },
  { value: "phone", label: "Phone" },
  { value: "select", label: "Single select" },
  { value: "multi_select", label: "Multi select" },
  { value: "checkbox", label: "Checkbox" },
];

/** The column for a new field of one of FIELD_TYPES. */
function columnOf(type: FormFieldType, options: string[]): FieldTypeConfig {
  switch (type) {
    case "number": case "date": case "url": case "checkbox":
      return { type };
    case "select": case "multi_select":
      return { type, options: options.filter((o) => o.trim()).map((o, i) => newSelectOption(o.trim(), i)) };
    case "textarea":
      return { type: "long_text" };
    default:
      return { type: "text" };
  }
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const inp = "text-sm bg-bg border border-border rounded px-2 py-1.5 text-text focus:outline-none focus:border-accent";
const btn = "text-sm px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50";

type NewField = { name: string; type: FormFieldType; placeholder: string; required: boolean; options: string[] };

export function FormConfigPanel({ currentTarget, onSave, onClose }: Props) {
  const params = useParams();
  const { data: ws } = useWorkspaceBySlug(params?.workspaceSlug as string | undefined);
  const { data: tables } = useBaseTables(ws?.id);
  const createTable = useCreateBaseTable(ws?.id ?? "");
  const [step, setStep] = useState<1 | 2>(currentTarget ? 2 : 1);
  const [tableId, setTableId] = useState(currentTarget?.tableId ?? "");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newFields, setNewFields] = useState<NewField[]>([
    { name: "", type: "text", placeholder: "", required: false, options: [] },
  ]);
  const [mappings, setMappings] = useState<FieldMapping[]>([]);
  const { data: td } = useBaseTable(tableId || undefined);
  const createField = useCreateBaseField(tableId);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (!tables) return [];
    const q = search.toLowerCase();
    return q ? tables.filter((t) => t.name.toLowerCase().includes(q)) : tables;
  }, [tables, search]);

  // Auto-populate mappings when table data loads
  if (tableId && td?.fields && mappings.length === 0) {
    const prev = currentTarget?.fieldMappings ?? [];
    setMappings((td.fields as { id: string; name: string }[]).map((f) => {
      const m = prev.find((p) => p.targetFieldId === f.id);
      return { formFieldKey: m?.formFieldKey ?? slugify(f.name), targetFieldId: f.id, required: false, label: f.name };
    }));
    setStep(2);
  }

  const handleCreate = async () => {
    if (!newName.trim() || saving) return;
    setSaving(true);
    setFailure(null);
    try {
      const validFields = newFields.filter((f) => f.name.trim());
      const t = await createTable.mutateAsync({ name: newName.trim() });

      const createdFields: { fieldId: string; field: NewField }[] = [];
      for (let i = 0; i < validFields.length; i++) {
        const f = validFields[i]!;
        const config = columnOf(f.type, f.options);
        // A new table has a text column "Name" already.
        if (t.primaryFieldId && config.type === "text" && f.name.trim().toLowerCase() === "name") {
          createdFields.push({ fieldId: t.primaryFieldId, field: f });
          continue;
        }
        const created = await createField.mutateAsync({ tableId: t.id, name: f.name.trim(), type: config.type, config });
        createdFields.push({ fieldId: created.id, field: f });
      }

      // Build fields + mappings from created columns
      const fields: FormFieldDef[] = createdFields.map(({ field }) => ({
        key: slugify(field.name),
        type: field.type,
        label: field.name.trim(),
        required: field.required,
        placeholder: field.placeholder || undefined,
        options: (field.type === "select" || field.type === "multi_select")
          ? field.options.filter(o => o.trim())
          : undefined,
      }));

      const fieldMappings = createdFields.map(({ fieldId, field }) => ({
        formFieldKey: slugify(field.name),
        targetFieldId: fieldId,
      }));

      onSave({ targetType: "base_table", targetId: t.id, fields, fieldMappings });
    } catch (err) {
      setFailure(errorText(err, "The table could not be made. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => onSave({
    targetType: "base_table", targetId: tableId,
    fields: mappings.map((m) => ({
      key: m.formFieldKey,
      type: "text" as FormFieldType,
      label: m.label,
      required: m.required,
    })),
    fieldMappings: mappings.map((m) => ({ formFieldKey: m.formFieldKey, targetFieldId: m.targetFieldId })),
  });

  const updField = (i: number, patch: Partial<NewField>) =>
    setNewFields((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const updMapping = (i: number, patch: Partial<FieldMapping>) =>
    setMappings((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const title = creating ? "Create New Table for Form" : step === 1 ? "Select a Table" : "Configure Fields";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-surface rounded-lg border border-border shadow-xl w-[600px] max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="text-sm font-medium text-text">{title}</h2>
          <button type="button" onClick={onClose} className="text-text-muted hover:text-text p-1 rounded hover:bg-surface-2"><X size={16} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3">
          {creating ? (
            <div className="space-y-3">
              <input type="text" placeholder="Table name (e.g., Client Intake)" value={newName} onChange={(e) => setNewName(e.target.value)}
                className={`w-full ${inp} px-3 py-2 placeholder:text-text-muted`} />

              <div className="text-xs text-text-muted font-medium mt-3 mb-1">Fields</div>
              {newFields.map((f, i) => (
                <div key={i} className="border border-border rounded-lg p-3 space-y-2">
                  <div className="flex gap-2 items-center">
                    <GripVertical size={14} className="text-text-muted flex-shrink-0" />
                    <input type="text" placeholder="Field name" value={f.name} className={`flex-1 ${inp}`}
                      onChange={(e) => updField(i, { name: e.target.value })} />
                    <select value={f.type} className={`${inp} bg-bg w-[120px]`}
                      onChange={(e) => updField(i, { type: e.target.value as FormFieldType })}>
                      {FIELD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                    {newFields.length > 1 && (
                      <button type="button" onClick={() => setNewFields(p => p.filter((_, j) => j !== i))}
                        className="p-1 text-text-muted hover:text-danger rounded hover:bg-surface-2">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  <div className="flex gap-2 items-center ml-6">
                    <input type="text" placeholder="Placeholder text" value={f.placeholder}
                      className={`flex-1 ${inp} text-xs`}
                      onChange={(e) => updField(i, { placeholder: e.target.value })} />
                    <label className="flex items-center gap-1 text-xs text-text-muted whitespace-nowrap">
                      <input type="checkbox" checked={f.required} onChange={(e) => updField(i, { required: e.target.checked })} className="accent-accent" />
                      Required
                    </label>
                  </div>
                  {(f.type === "select" || f.type === "multi_select") && (
                    <div className="ml-6 space-y-1">
                      <div className="text-[10px] text-text-muted uppercase">Options</div>
                      {f.options.map((opt, oi) => (
                        <div key={oi} className="flex gap-1 items-center">
                          <input type="text" value={opt} placeholder={`Option ${oi + 1}`}
                            className={`flex-1 ${inp} text-xs`}
                            onChange={(e) => {
                              const opts = [...f.options];
                              opts[oi] = e.target.value;
                              updField(i, { options: opts });
                            }} />
                          <button type="button" onClick={() => updField(i, { options: f.options.filter((_, k) => k !== oi) })}
                            className="p-0.5 text-text-muted hover:text-danger"><Trash2 size={12} /></button>
                        </div>
                      ))}
                      <button type="button" onClick={() => updField(i, { options: [...f.options, ""] })}
                        className="text-[10px] text-accent hover:text-accent-hover flex items-center gap-1"><Plus size={10} /> Add option</button>
                    </div>
                  )}
                </div>
              ))}
              <button type="button" onClick={() => setNewFields(p => [...p, { name: "", type: "text", placeholder: "", required: false, options: [] }])}
                className="text-xs text-accent hover:text-accent-hover flex items-center gap-1"><Plus size={12} /> Add field</button>
            </div>
          ) : step === 1 ? (
            <div className="space-y-2">
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted" />
                <input type="text" placeholder="Search tables..." value={search} onChange={(e) => setSearch(e.target.value)}
                  className={`w-full ${inp} pl-8 pr-3 py-2 placeholder:text-text-muted`} />
              </div>
              <div className="space-y-1 max-h-[300px] overflow-y-auto">
                {filtered.map((t) => (
                  <button key={t.id} type="button" onClick={() => { setTableId(t.id); setCreating(false); }}
                    className={`w-full text-left text-sm px-3 py-2 rounded hover:bg-surface-2 ${tableId === t.id ? "bg-surface-2 text-accent" : "text-text"}`}>
                    {t.name}<span className="text-xs text-text-muted ml-2">{t.recordCount} records</span>
                  </button>))}
              </div>
              <button type="button" onClick={() => setCreating(true)}
                className="w-full text-sm text-accent hover:text-accent-hover px-3 py-2 border border-dashed border-border rounded flex items-center gap-1.5">
                <Plus size={14} /> Create new table</button>
            </div>
          ) : (
            <div className="space-y-2">
              {mappings.map((m, i) => (
                <div key={m.targetFieldId} className="flex items-center gap-2 py-1.5 border-b border-border last:border-0">
                  <GripVertical size={14} className="text-text-muted flex-shrink-0 cursor-grab" />
                  <input type="text" value={m.label} className={`flex-1 ${inp} px-2 py-1`}
                    onChange={(e) => updMapping(i, { label: e.target.value, formFieldKey: slugify(e.target.value) })} />
                  <label className="flex items-center gap-1 text-xs text-text-muted whitespace-nowrap">
                    <input type="checkbox" checked={m.required} onChange={(e) => updMapping(i, { required: e.target.checked })} className="accent-accent" />
                    Required</label>
                </div>))}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border">
          <button type="button" onClick={onClose} className="text-sm px-3 py-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2">Cancel</button>
          {failure !== null && <p role="alert" className="mr-auto text-xs text-danger">{failure}</p>}
          {creating ? <button type="button" onClick={handleCreate} disabled={!newName.trim() || saving} className={btn}>{saving ? "Creating..." : "Create Table & Save"}</button>
           : step === 1 ? <button type="button" onClick={() => tableId && setStep(2)} disabled={!tableId} className={btn}>Next</button>
           : <button type="button" onClick={handleSave} className={btn}>Save</button>}
        </div>
      </div>
    </div>
  );
}
