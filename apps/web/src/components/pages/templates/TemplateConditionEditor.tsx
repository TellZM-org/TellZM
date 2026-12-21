"use client";

import { Plus, Trash2, Filter } from "lucide-react";
import { CONDITION_OPERATORS } from "@axon/shared-types";
import type { ConditionalRule, TemplateVariableDef } from "@axon/shared-types";

type Props = {
  conditions: ConditionalRule[];
  variables: TemplateVariableDef[];
  blockCount: number;
  onChange: (conditions: ConditionalRule[]) => void;
};

export default function TemplateConditionEditor({ conditions, variables, blockCount, onChange }: Props) {
  const handleAdd = () => {
    onChange([...conditions, { blockPosition: 0, variable: variables[0]?.key ?? "", operator: "=" as const, value: "", label: "" }]);
  };

  const handleUpdate = (index: number, field: Partial<ConditionalRule>) => {
    const updated = [...conditions];
    updated[index] = { ...updated[index]!, ...field } as ConditionalRule;
    onChange(updated);
  };

  const handleRemove = (index: number) => {
    onChange(conditions.filter((_, i) => i !== index));
  };

  const inputClass = "px-3 py-1.5 text-sm bg-bg border border-border rounded-lg text-text focus:outline-none focus:border-accent";

  return (
    <div className="space-y-3">
      {conditions.length === 0 && (
        <div className="flex items-center gap-2 py-6 justify-center text-text-muted">
          <Filter size={14} />
          <p className="text-sm">No conditional sections. All blocks will be included.</p>
        </div>
      )}

      {conditions.map((c, i) => (
        <div key={i} className="flex items-center gap-2 border border-border rounded-lg p-3 bg-surface-2 flex-wrap">
          <span className="text-xs text-text-muted flex-shrink-0">Include block</span>
          <input
            type="number"
            value={c.blockPosition}
            onChange={e => handleUpdate(i, { blockPosition: Number(e.target.value) })}
            min={0}
            max={blockCount - 1}
            className={`${inputClass} w-16`}
          />
          <span className="text-xs text-text-muted flex-shrink-0">if</span>
          <select value={c.variable} onChange={e => handleUpdate(i, { variable: e.target.value })} className={`${inputClass} min-w-[120px]`}>
            {variables.map(v => <option key={v.key} value={v.key}>{v.label || v.key}</option>)}
          </select>
          <select value={c.operator} onChange={e => handleUpdate(i, { operator: e.target.value as ConditionalRule["operator"] })} className={`${inputClass} w-24`}>
            {CONDITION_OPERATORS.map(op => <option key={op} value={op}>{op}</option>)}
          </select>
          {c.operator !== "is_empty" && c.operator !== "is_not_empty" && (
            <input type="text" value={(c.value as string) ?? ""} onChange={e => handleUpdate(i, { value: e.target.value })} className={`${inputClass} flex-1 min-w-[100px]`} placeholder="Value" />
          )}
          <input type="text" value={c.label ?? ""} onChange={e => handleUpdate(i, { label: e.target.value })} className={`${inputClass} min-w-[120px]`} placeholder="Section label" />
          <button type="button" onClick={() => handleRemove(i)} className="p-1 text-text-muted hover:text-danger rounded hover:bg-surface flex-shrink-0">
            <Trash2 size={14} />
          </button>
        </div>
      ))}

      <button type="button" onClick={handleAdd} disabled={variables.length === 0} className="flex items-center gap-2 px-4 py-2 text-sm text-text-muted hover:text-text border border-dashed border-border rounded-lg hover:border-accent w-full justify-center disabled:opacity-50">
        <Plus size={14} />
        Add Condition
      </button>
    </div>
  );
}
