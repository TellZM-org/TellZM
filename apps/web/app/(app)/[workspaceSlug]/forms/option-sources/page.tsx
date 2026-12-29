"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { Plus, Database, Users, Trash2, List, ArrowLeft, Edit2 } from "lucide-react";
import Link from "next/link";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import {
  useOptionSources, useCreateOptionSource, useUpdateOptionSource, useDeleteOptionSource,
} from "../../../../../src/hooks/useOptionSources";
import { useBaseTables, useBaseTable } from "../../../../../src/hooks/useBaseTables";
import type { OptionSourceDTO, OptionItem, BaseField } from "@axon/shared-types";
import { withAccess } from "../../../../../src/components/access/withAccess";

const TYPE_ICONS: Record<string, typeof Database> = { static: List, base_table: Database, entity_list: Users };
const TYPE_LABELS: Record<string, string> = { static: "Static List", base_table: "Base Table", entity_list: "Entity List" };
const ENTITY_TYPES = [
  { value: "members", label: "Workspace Members" },
  { value: "projects", label: "Projects" },
  { value: "tags", label: "Tags" },
  { value: "sections", label: "Sections" },
];

function OptionSourcesPage() {
  const params = useParams();
  const { data: ws } = useWorkspaceBySlug(params?.workspaceSlug as string);
  const { data: rawSources } = useOptionSources(ws?.id);
  const createSource = useCreateOptionSource(ws?.id ?? "");
  const deleteSource = useDeleteOptionSource(ws?.id ?? "");
  const { data: tables } = useBaseTables(ws?.id);

  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const updateSource = useUpdateOptionSource(editingId ?? "");
  const [form, setForm] = useState({ name: "", nameAr: "", type: "static" as string, entityType: "members", tableId: "", displayColumn: "", valueColumn: "" });
  const [extraColumns, setExtraColumns] = useState<{ fieldId: string; alias: string }[]>([]);
  const [staticItems, setStaticItems] = useState<OptionItem[]>([{ value: "", label: "", labelAr: "", active: true }]);
  const [saving, setSaving] = useState(false);

  // Fetch fields of the currently selected base table so author can pick from
  // a dropdown instead of typing field IDs.
  const { data: selectedTable } = useBaseTable(form.type === "base_table" ? form.tableId || undefined : undefined);
  const tableFields = ((selectedTable as { fields?: BaseField[] } | undefined)?.fields ?? []) as BaseField[];

  const sources = (rawSources as OptionSourceDTO[] | undefined) ?? [];

  const resetForm = () => {
    setForm({ name: "", nameAr: "", type: "static", entityType: "members", tableId: "", displayColumn: "", valueColumn: "" });
    setStaticItems([{ value: "", label: "", labelAr: "", active: true }]);
    setExtraColumns([]);
    setShowCreate(false);
    setEditingId(null);
  };

  const startEdit = (source: OptionSourceDTO) => {
    setEditingId(source.id);
    setShowCreate(true);
    setForm({
      name: source.name,
      nameAr: source.nameAr ?? "",
      type: source.type,
      entityType: source.entityType ?? "members",
      tableId: source.tableId ?? "",
      displayColumn: source.displayColumn ?? "",
      valueColumn: source.valueColumn ?? "",
    });
    setExtraColumns((source.extraColumns ?? []) as { fieldId: string; alias: string }[]);
    if (source.type === "static") {
      const items = (source.options ?? []) as OptionItem[];
      setStaticItems(items.length > 0 ? items : [{ value: "", label: "", labelAr: "", active: true }]);
    } else {
      setStaticItems([{ value: "", label: "", labelAr: "", active: true }]);
    }
  };

  const handleSave = async () => {
    if (!form.name.trim() || saving) return;
    setSaving(true);
    try {
      const data: Record<string, unknown> = {
        name: form.name,
        nameAr: form.nameAr || undefined,
        type: form.type,
      };
      if (form.type === "static") {
        data.options = staticItems.filter(i => i.value.trim() || i.label.trim()).map(i => ({
          ...i,
          value: i.value.trim() || i.label.trim().toLowerCase().replace(/\s+/g, "_"),
        }));
      } else if (form.type === "base_table") {
        data.tableId = form.tableId;
        data.displayColumn = form.displayColumn;
        data.valueColumn = form.valueColumn;
        data.extraColumns = extraColumns.filter(c => c.fieldId && c.alias.trim());
      } else if (form.type === "entity_list") {
        data.entityType = form.entityType;
      }
      if (editingId) {
        await updateSource.mutateAsync(data);
      } else {
        await createSource.mutateAsync(data);
      }
      resetForm();
    } catch (err) {
      window.alert((err as Error).message || "Failed to save option source");
    } finally {
      setSaving(false);
    }
  };

  const inp = "w-full px-3 py-2 text-sm bg-bg border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent";

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-4xl mx-auto px-6 py-8">
        <div className="flex items-center gap-3 mb-6">
          <Link href={`/${params?.workspaceSlug}/forms`} className="p-1.5 rounded hover:bg-surface-2 text-text-muted">
            <ArrowLeft size={18} />
          </Link>
          <div className="flex-1">
            <h1 className="text-xl font-semibold text-text">Option Sources</h1>
            <p className="text-sm text-text-muted mt-0.5">Reusable dropdown lists shared across forms</p>
          </div>
          <button type="button" onClick={() => setShowCreate(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover">
            <Plus size={16} /> New Source
          </button>
        </div>

        {/* Create / Edit form */}
        {showCreate && (
          <div className="border border-border rounded-xl p-5 bg-surface mb-6 space-y-4">
            <div className="flex items-center justify-between -mb-1">
              <h2 className="text-sm font-medium text-text">
                {editingId ? "Edit option source" : "New option source"}
              </h2>
              {editingId && (
                <span className="text-[11px] text-text-muted">
                  Changes apply immediately to all forms using this source.
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-text-muted mb-1 block">Name (EN)</label>
                <input type="text" value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. Departments" className={inp} />
              </div>
              <div>
                <label className="text-xs text-text-muted mb-1 block">Name (AR)</label>
                <input type="text" value={form.nameAr} onChange={e => setForm(p => ({ ...p, nameAr: e.target.value }))}
                  placeholder="e.g. الأقسام" dir="rtl" className={inp} />
              </div>
            </div>

            <div>
              <label className="text-xs text-text-muted mb-1 block">Source Type</label>
              <div className="flex gap-2">
                {(["static", "base_table", "entity_list"] as const).map(t => {
                  const Icon = TYPE_ICONS[t]!;
                  return (
                    <button key={t} type="button" onClick={() => setForm(p => ({ ...p, type: t }))}
                      className={`flex items-center gap-1.5 px-3 py-2 text-xs rounded-lg border ${form.type === t ? "border-accent bg-accent/10 text-accent" : "border-border text-text-muted hover:text-text hover:bg-surface-2"}`}>
                      <Icon size={14} /> {TYPE_LABELS[t]}
                    </button>
                  );
                })}
              </div>
            </div>

            {form.type === "static" && (
              <div>
                <label className="text-xs text-text-muted mb-1 block">Options</label>
                <div className="space-y-1.5">
                  {staticItems.map((item, i) => (
                    <div key={i} className="flex gap-2 items-center">
                      <input type="text" value={item.label} placeholder="Label (EN)"
                        className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1.5 text-text focus:outline-none focus:border-accent"
                        onChange={e => setStaticItems(p => p.map((x, j) => j === i ? { ...x, label: e.target.value } : x))} />
                      <input type="text" value={item.labelAr ?? ""} placeholder="Label (AR)" dir="rtl"
                        className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1.5 text-text focus:outline-none focus:border-accent"
                        onChange={e => setStaticItems(p => p.map((x, j) => j === i ? { ...x, labelAr: e.target.value } : x))} />
                      <input type="text" value={item.value} placeholder="Value"
                        className="w-32 text-xs bg-bg border border-border rounded px-2 py-1.5 text-text-muted focus:outline-none focus:border-accent font-mono"
                        onChange={e => setStaticItems(p => p.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
                      <label className="flex items-center gap-1 text-[10px] text-text-muted">
                        <input type="checkbox" checked={item.active} className="accent-accent"
                          onChange={e => setStaticItems(p => p.map((x, j) => j === i ? { ...x, active: e.target.checked } : x))} />
                        Active
                      </label>
                      {staticItems.length > 1 && (
                        <button type="button" onClick={() => setStaticItems(p => p.filter((_, j) => j !== i))}
                          className="p-1 text-text-muted hover:text-danger"><Trash2 size={12} /></button>
                      )}
                    </div>
                  ))}
                </div>
                <button type="button" onClick={() => setStaticItems(p => [...p, { value: "", label: "", labelAr: "", active: true }])}
                  className="text-xs text-accent hover:text-accent-hover flex items-center gap-1 mt-2"><Plus size={12} /> Add option</button>
              </div>
            )}

            {form.type === "base_table" && (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="text-xs text-text-muted mb-1 block">Table</label>
                    <select value={form.tableId} onChange={e => setForm(p => ({ ...p, tableId: e.target.value, displayColumn: "", valueColumn: "" }))} className={inp}>
                      <option value="">Select table...</option>
                      {(tables ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-text-muted mb-1 block">Display Column</label>
                    {tableFields.length > 0 ? (
                      <select value={form.displayColumn} onChange={e => setForm(p => ({ ...p, displayColumn: e.target.value }))} className={inp}>
                        <option value="">Select field...</option>
                        {tableFields.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                      </select>
                    ) : (
                      <input type="text" value={form.displayColumn} onChange={e => setForm(p => ({ ...p, displayColumn: e.target.value }))}
                        placeholder="Field ID" className={inp} />
                    )}
                  </div>
                  <div>
                    <label className="text-xs text-text-muted mb-1 block">Value Column</label>
                    {tableFields.length > 0 ? (
                      <select value={form.valueColumn} onChange={e => setForm(p => ({ ...p, valueColumn: e.target.value }))} className={inp}>
                        <option value="">— record ID —</option>
                        {tableFields.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                      </select>
                    ) : (
                      <input type="text" value={form.valueColumn} onChange={e => setForm(p => ({ ...p, valueColumn: e.target.value }))}
                        placeholder="Field ID (or leave for record ID)" className={inp} />
                    )}
                  </div>
                </div>

                {/* Extra columns — needed for prefill cascades */}
                <div className="border border-border rounded-lg bg-surface-2/40 p-3">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <span className="text-xs font-medium text-text">Extra columns</span>
                      <p className="text-[11px] text-text-muted mt-0.5">
                        Carry additional fields with each option (used for prefill cascades — e.g. pick department, auto-fill account).
                      </p>
                    </div>
                    <button type="button"
                      onClick={() => setExtraColumns(p => [...p, { fieldId: "", alias: "" }])}
                      disabled={!form.tableId}
                      className="text-xs text-accent hover:text-accent-hover flex items-center gap-1 disabled:opacity-40">
                      <Plus size={12} /> Add column
                    </button>
                  </div>
                  {extraColumns.length === 0 ? (
                    <p className="text-[11px] text-text-muted italic">None — add one to enable prefill cascades.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {extraColumns.map((c, i) => (
                        <div key={i} className="flex gap-2 items-center">
                          <select
                            value={c.fieldId}
                            onChange={e => setExtraColumns(p => p.map((x, j) => j === i ? { ...x, fieldId: e.target.value, alias: x.alias || (tableFields.find(f => f.id === e.target.value)?.name.toLowerCase().replace(/\s+/g, "_") ?? "") } : x))}
                            className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1.5 text-text focus:outline-none focus:border-accent">
                            <option value="">Select field...</option>
                            {tableFields.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                          </select>
                          <span className="text-[10px] text-text-muted">as</span>
                          <input
                            type="text"
                            value={c.alias}
                            placeholder="alias"
                            className="w-32 text-xs bg-bg border border-border rounded px-2 py-1.5 text-text font-mono focus:outline-none focus:border-accent"
                            onChange={e => setExtraColumns(p => p.map((x, j) => j === i ? { ...x, alias: e.target.value.replace(/[^a-zA-Z0-9_]/g, "_") } : x))} />
                          <button type="button"
                            onClick={() => setExtraColumns(p => p.filter((_, j) => j !== i))}
                            className="p-1 text-text-muted hover:text-danger"><Trash2 size={12} /></button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {form.type === "entity_list" && (
              <div>
                <label className="text-xs text-text-muted mb-1 block">Entity Type</label>
                <select value={form.entityType} onChange={e => setForm(p => ({ ...p, entityType: e.target.value }))} className={inp}>
                  {ENTITY_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={resetForm}
                className="text-sm px-3 py-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2">Cancel</button>
              <button type="button" onClick={handleSave} disabled={!form.name.trim() || saving}
                className="text-sm px-4 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50">
                {saving ? (editingId ? "Saving..." : "Creating...") : (editingId ? "Save Changes" : "Create Source")}
              </button>
            </div>
          </div>
        )}

        {/* Sources list */}
        {sources.length === 0 && !showCreate ? (
          <div className="text-center py-16 border border-dashed border-border rounded-xl">
            <List size={32} className="text-text-muted mx-auto mb-3" />
            <p className="text-sm text-text-muted mb-1">No option sources yet</p>
            <p className="text-xs text-text-muted">Create reusable dropdown lists that can be shared across all your forms.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {sources.map(source => {
              const Icon = TYPE_ICONS[source.type] ?? List;
              return (
                <div key={source.id} className="flex items-center gap-4 px-4 py-3 bg-surface border border-border rounded-lg hover:bg-surface-2/30 group">
                  <div className="w-9 h-9 rounded-lg bg-accent/10 flex items-center justify-center flex-shrink-0">
                    <Icon size={16} className="text-accent" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-text">
                      {source.name}
                      {source.nameAr && <span className="text-text-muted ml-2" dir="rtl">{source.nameAr}</span>}
                    </div>
                    <div className="text-xs text-text-muted mt-0.5">
                      {TYPE_LABELS[source.type]}
                      {source.type === "base_table" && source.tableName && <> — {source.tableName}</>}
                      {source.type === "entity_list" && source.entityType && <> — {source.entityType}</>}
                      {source.type === "static" && <> — {source.optionCount} options</>}
                    </div>
                  </div>
                  <button type="button" onClick={() => startEdit(source)}
                    title="Edit source"
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-border text-text-muted hover:text-accent hover:border-accent/40 hover:bg-surface-2">
                    <Edit2 size={12} /> Edit
                  </button>
                  <button type="button"
                    onClick={() => {
                      if (window.confirm(`Delete "${source.name}"? Forms using this source will fall back to empty options.`)) {
                        deleteSource.mutate(source.id);
                      }
                    }}
                    title="Delete source"
                    className="inline-flex items-center justify-center p-1.5 rounded border border-border text-text-muted hover:text-danger hover:border-danger/40 hover:bg-surface-2">
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default withAccess({ capability: "view_forms" }, OptionSourcesPage);
