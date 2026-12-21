"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { InlineCellEditor } from "./InlineCellEditor";

type Field = { id: string; name: string; type: string; options?: string[] };

type Props = {
  record: Record<string, unknown>;
  fields: Field[];
  onFieldChange: (fieldId: string, value: unknown) => void;
  onClose: () => void;
  readOnly?: boolean;
};

function renderValue(value: unknown): string {
  if (value === null || value === undefined) return "\u2014";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(renderValue).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function RecordDetailPanel({ record, fields, onFieldChange, onClose, readOnly }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  const values = (record.values ?? record) as Record<string, unknown>;

  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 bg-black/30" />
      <div
        ref={panelRef}
        className="absolute right-0 inset-y-0 w-[480px] max-w-full bg-surface border-l border-border shadow-xl flex flex-col"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border flex-shrink-0">
          <h2 className="text-sm font-medium text-text">Record Detail</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-text-muted hover:text-text p-1 rounded hover:bg-surface-2"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {fields.map((field) => (
            <div key={field.id}>
              <label className="block text-xs text-text-muted mb-1">{field.name}</label>
              {readOnly ? (
                <p className="text-sm text-text px-2 py-1">{renderValue(values[field.id])}</p>
              ) : (
                <InlineCellEditor
                  field={field}
                  value={values[field.id]}
                  onCommit={(v) => onFieldChange(field.id, v)}
                  onCancel={() => {}}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
