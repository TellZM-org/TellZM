"use client";

/**
 * ConditionBuilder — Visual rule builder for form field conditions.
 *
 * Renders a compact UI for defining conditions:
 * field picker → operator → value picker, with AND/OR logic.
 */

import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import type { ConditionRule, FieldCondition, FormConditionOperator } from "@axon/shared-types";

type Props = {
  rule: ConditionRule | undefined;
  onChange: (rule: ConditionRule | undefined) => void;
  availableFields: { key: string; label: string; type: string; options?: string[] }[];
  label: string; // e.g. "Visible when", "Required when"
  onClose: () => void;
};

const OPERATORS: { value: FormConditionOperator; label: string; needsValue: boolean }[] = [
  { value: "equals", label: "equals", needsValue: true },
  { value: "not_equals", label: "does not equal", needsValue: true },
  { value: "contains", label: "contains", needsValue: true },
  { value: "not_contains", label: "does not contain", needsValue: true },
  { value: "is_empty", label: "is empty", needsValue: false },
  { value: "is_not_empty", label: "is not empty", needsValue: false },
  { value: "greater_than", label: "greater than", needsValue: true },
  { value: "less_than", label: "less than", needsValue: true },
  { value: "is_in", label: "is one of", needsValue: true },
  { value: "not_in", label: "is not one of", needsValue: true },
];

const inp = "text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent";

export function ConditionBuilder({ rule, onChange, availableFields, label, onClose }: Props) {
  const conditions = rule?.conditions ?? [];
  const logic = rule?.logic ?? "AND";

  const updateConditions = (newConds: FieldCondition[], newLogic?: string) => {
    if (newConds.length === 0) {
      onChange(undefined);
      return;
    }
    onChange({ conditions: newConds, logic: newLogic ?? logic });
  };

  const addCondition = () => {
    const firstField = availableFields[0];
    updateConditions([...conditions, {
      field: firstField?.key ?? "",
      operator: "equals",
      value: "",
    }]);
  };

  const updateCondition = (idx: number, patch: Partial<FieldCondition>) => {
    updateConditions(conditions.map((c, i) => i === idx ? { ...c, ...patch } : c));
  };

  const removeCondition = (idx: number) => {
    updateConditions(conditions.filter((_, i) => i !== idx));
  };

  return (
    <div className="border border-accent/20 rounded-lg p-3 bg-accent/5 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-accent font-semibold uppercase">{label}</span>
        <div className="flex items-center gap-2">
          {conditions.length > 1 && (
            <select value={logic} onChange={e => updateConditions(conditions, e.target.value)}
              className={`${inp} w-[70px] text-accent`}>
              <option value="AND">AND</option>
              <option value="OR">OR</option>
            </select>
          )}
          <button type="button" onClick={onClose} className="p-0.5 text-text-muted hover:text-text"><X size={12} /></button>
        </div>
      </div>

      {conditions.map((cond, i) => {
        const fieldMeta = availableFields.find(f => f.key === cond.field);
        const opMeta = OPERATORS.find(o => o.value === cond.operator);
        return (
          <div key={i} className="flex items-center gap-1.5 flex-wrap">
            {i > 0 && <span className="text-[9px] text-accent font-medium px-1">{logic}</span>}
            {/* Field picker */}
            <select value={cond.field} onChange={e => updateCondition(i, { field: e.target.value })}
              className={`${inp} max-w-[140px]`}>
              {availableFields.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
            {/* Operator */}
            <select value={cond.operator} onChange={e => updateCondition(i, { operator: e.target.value as FormConditionOperator })}
              className={`${inp} max-w-[130px]`}>
              {OPERATORS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {/* Value */}
            {opMeta?.needsValue !== false && (
              fieldMeta?.options && fieldMeta.options.length > 0 ? (
                <select value={String(cond.value ?? "")} onChange={e => updateCondition(i, { value: e.target.value })}
                  className={`${inp} max-w-[140px]`}>
                  <option value="">Select...</option>
                  {fieldMeta.options.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : fieldMeta?.type === "checkbox" ? (
                <select value={String(cond.value ?? "")} onChange={e => updateCondition(i, { value: e.target.value === "true" })}
                  className={`${inp} w-[70px]`}>
                  <option value="true">Yes</option>
                  <option value="false">No</option>
                </select>
              ) : (
                <input type={fieldMeta?.type === "number" ? "number" : "text"}
                  value={String(cond.value ?? "")}
                  onChange={e => updateCondition(i, { value: fieldMeta?.type === "number" ? Number(e.target.value) : e.target.value })}
                  placeholder="Value"
                  className={`${inp} max-w-[120px]`} />
              )
            )}
            <button type="button" onClick={() => removeCondition(i)}
              className="p-0.5 text-text-muted hover:text-danger"><Trash2 size={11} /></button>
          </div>
        );
      })}

      <button type="button" onClick={addCondition}
        className="flex items-center gap-1 text-[10px] text-accent hover:text-accent-hover">
        <Plus size={10} /> Add condition
      </button>
    </div>
  );
}
