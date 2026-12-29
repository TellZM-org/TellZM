"use client";

import { useState } from "react";
import { X, Loader2, Wand2 } from "lucide-react";
import type { TemplateVariableDef } from "@axon/shared-types";

type Props = {
  templateName: string;
  variables: TemplateVariableDef[];
  onSubmit: (values: Record<string, unknown>) => void;
  onClose: () => void;
  isLoading?: boolean;
  error?: string;
};

export default function TemplateWizard({ templateName, variables, onSubmit, onClose, isLoading, error }: Props) {
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const defaults: Record<string, unknown> = {};
    for (const v of variables) {
      if (v.default !== undefined) defaults[v.key] = v.default;
    }
    return defaults;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const handleChange = (key: string, value: unknown) => {
    setValues(prev => ({ ...prev, [key]: value }));
    setErrors(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSubmit = () => {
    const newErrors: Record<string, string> = {};
    for (const v of variables) {
      if (v.required && (values[v.key] === undefined || values[v.key] === "")) {
        newErrors[v.key] = `${v.label} is required`;
      }
    }
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }
    onSubmit(values);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-surface rounded-xl border border-border shadow-xl w-full max-w-lg mx-4">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div className="flex items-center gap-2">
            <Wand2 size={18} className="text-accent" />
            <h2 className="text-sm font-semibold text-text">Create from {templateName}</h2>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-surface-2 text-text-muted">
            <X size={16} />
          </button>
        </div>

        <div className="px-6 py-4 max-h-[60vh] overflow-y-auto space-y-4">
          {variables.length === 0 ? (
            <p className="text-sm text-text-muted">This template has no variables. Click Create to proceed.</p>
          ) : (
            variables.map(v => (
              <div key={v.key}>
                <label className="block text-xs font-medium text-text mb-1">
                  {v.label}
                  {v.required && <span className="text-danger ml-1">*</span>}
                </label>
                {v.description && <p className="text-xs text-text-muted mb-1">{v.description}</p>}
                {renderInput(v, values[v.key], (val) => handleChange(v.key, val))}
                {errors[v.key] && <p className="text-xs text-danger mt-1">{errors[v.key]}</p>}
              </div>
            ))
          )}
        </div>

        {error && <p role="alert" className="px-6 pb-4 text-sm text-danger">{error}</p>}

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-border">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-text-muted hover:text-text rounded-lg hover:bg-surface-2">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={isLoading}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50"
          >
            {isLoading && <Loader2 size={14} className="animate-spin" />}
            Create
          </button>
        </div>
      </div>
    </div>
  );
}

function renderInput(
  variable: TemplateVariableDef,
  value: unknown,
  onChange: (val: unknown) => void,
) {
  const baseClass = "w-full px-3 py-2 text-sm bg-bg border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent";

  switch (variable.type) {
    case "text":
      return <input type="text" value={(value as string) ?? ""} onChange={e => onChange(e.target.value)} className={baseClass} placeholder={`Enter ${variable.label.toLowerCase()}`} />;
    case "number":
    case "currency":
      return <input type="number" value={(value as number) ?? ""} onChange={e => onChange(Number(e.target.value))} className={baseClass} placeholder="0" />;
    case "date":
      return <input type="date" value={(value as string) ?? ""} onChange={e => onChange(e.target.value)} className={baseClass} />;
    case "select":
      return (
        <select value={(value as string) ?? ""} onChange={e => onChange(e.target.value)} className={baseClass}>
          <option value="">Select...</option>
          {(variable.options ?? []).map(opt => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
      );
    case "user":
      return <input type="text" value={(value as string) ?? ""} onChange={e => onChange(e.target.value)} className={baseClass} placeholder="User ID or name" />;
    case "table-record":
      return <input type="text" value={(value as string) ?? ""} onChange={e => onChange(e.target.value)} className={baseClass} placeholder="Record ID" />;
    default:
      return <input type="text" value={(value as string) ?? ""} onChange={e => onChange(e.target.value)} className={baseClass} />;
  }
}
