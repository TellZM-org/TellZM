"use client";

import { useState } from "react";
import { Plus, Trash2, GripVertical } from "lucide-react";
import { TEMPLATE_VARIABLE_TYPES } from "@axon/shared-types";
import type { TemplateVariableDef } from "@axon/shared-types";

type Props = {
  variables: TemplateVariableDef[];
  onChange: (variables: TemplateVariableDef[]) => void;
};

export default function TemplateVariableEditor({ variables, onChange }: Props) {
  const [editIndex, setEditIndex] = useState<number | null>(null);

  const handleAdd = () => {
    const key = `var_${variables.length + 1}`;
    onChange([...variables, { key, type: "text", label: "", required: false }]);
    setEditIndex(variables.length);
  };

  const handleUpdate = (index: number, field: Partial<TemplateVariableDef>) => {
    const updated = [...variables];
    updated[index] = { ...updated[index]!, ...field } as TemplateVariableDef;
    if (field.label && !variables[index]!.key.startsWith("var_")) {
      updated[index]!.key = field.label.toLowerCase().replace(/[^a-z0-9]/g, "_").replace(/_+/g, "_");
    }
    onChange(updated);
  };

  const handleRemove = (index: number) => {
    onChange(variables.filter((_, i) => i !== index));
    setEditIndex(null);
  };

  const inputClass = "w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-lg text-text focus:outline-none focus:border-accent";

  return (
    <div className="space-y-3">
      {variables.map((v, i) => (
        <div key={i} className="border border-border rounded-lg p-4 bg-surface-2">
          <div className="flex items-start gap-3">
            <GripVertical size={14} className="text-text-muted mt-2 cursor-grab flex-shrink-0" />
            <div className="flex-1 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-text-muted mb-1">Label</label>
                  <input type="text" value={v.label} onChange={e => handleUpdate(i, { label: e.target.value })} className={inputClass} placeholder="e.g. Client Name" />
                </div>
                <div>
                  <label className="block text-xs text-text-muted mb-1">Type</label>
                  <select value={v.type} onChange={e => handleUpdate(i, { type: e.target.value as TemplateVariableDef["type"] })} className={inputClass}>
                    {TEMPLATE_VARIABLE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
              </div>

              {editIndex === i && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-text-muted mb-1">Key</label>
                      <input type="text" value={v.key} onChange={e => handleUpdate(i, { key: e.target.value })} className={inputClass} />
                    </div>
                    <div>
                      <label className="block text-xs text-text-muted mb-1">Default</label>
                      <input type="text" value={v.default as string ?? ""} onChange={e => handleUpdate(i, { default: e.target.value })} className={inputClass} />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-text-muted mb-1">Description</label>
                    <input type="text" value={v.description ?? ""} onChange={e => handleUpdate(i, { description: e.target.value })} className={inputClass} placeholder="Help text for users" />
                  </div>
                  {v.type === "select" && (
                    <div>
                      <label className="block text-xs text-text-muted mb-1">Options (comma-separated)</label>
                      <input type="text" value={(v.options ?? []).join(", ")} onChange={e => handleUpdate(i, { options: e.target.value.split(",").map(s => s.trim()).filter(Boolean) })} className={inputClass} placeholder="Option A, Option B" />
                    </div>
                  )}
                  <label className="flex items-center gap-2 text-sm text-text">
                    <input type="checkbox" checked={v.required} onChange={e => handleUpdate(i, { required: e.target.checked })} className="rounded border-border" />
                    Required
                  </label>
                </>
              )}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              <button type="button" onClick={() => setEditIndex(editIndex === i ? null : i)} className="px-2 py-1 text-xs text-text-muted hover:text-text rounded hover:bg-surface">
                {editIndex === i ? "Collapse" : "Edit"}
              </button>
              <button type="button" onClick={() => handleRemove(i)} className="p-1 text-text-muted hover:text-danger rounded hover:bg-surface">
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        </div>
      ))}

      <button type="button" onClick={handleAdd} className="flex items-center gap-2 px-4 py-2 text-sm text-text-muted hover:text-text border border-dashed border-border rounded-lg hover:border-accent w-full justify-center">
        <Plus size={14} />
        Add Variable
      </button>
    </div>
  );
}
