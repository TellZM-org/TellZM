"use client";

import { useState } from "react";
import { Trash2, Edit3, X } from "lucide-react";
import type { BaseField, FieldValue } from "@axon/shared-types";
import { CellEditor } from "./CellEditor";

type Props = {
  fields: BaseField[];
  selectedCount: number;
  onClear: () => void;
  onDelete: () => void;
  onSet: (fieldId: string, value: FieldValue) => void;
  workspaceId?: string;
};

export function TableBulkToolbar({
  fields,
  selectedCount,
  onClear,
  onDelete,
  onSet,
  workspaceId,
}: Props) {
  const [pickingField, setPickingField] = useState(false);
  const [activeFieldId, setActiveFieldId] = useState<string | null>(null);

  const activeField = fields.find((f) => f.id === activeFieldId);

  if (selectedCount === 0) return null;

  return (
    <div className="sticky top-0 z-20 mb-3 flex items-center gap-3 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-sm">
      <span className="font-medium text-text">
        {selectedCount} selected
      </span>

      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          onClick={onDelete}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
          title="Delete selected records"
        >
          <Trash2 size={14} /> Delete
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setPickingField((p) => !p)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
          >
            <Edit3 size={14} /> Set field…
          </button>
          {pickingField && (
            <div className="absolute right-0 top-full mt-1 w-56 rounded-md border border-border bg-surface shadow-lg">
              <div className="max-h-64 overflow-y-auto py-1">
                {fields.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setActiveFieldId(f.id);
                      setPickingField(false);
                    }}
                    className="block w-full px-3 py-1.5 text-left text-xs text-text hover:bg-surface-2"
                  >
                    {f.name} <span className="text-text-muted">({f.type})</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onClear}
          className="inline-flex items-center gap-1 rounded-md p-1 text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
          title="Clear selection"
        >
          <X size={14} />
        </button>
      </div>

      {activeField && (
        <SetFieldOverlay
          field={activeField}
          onClose={() => setActiveFieldId(null)}
          onApply={(value) => {
            onSet(activeField.id, value);
            setActiveFieldId(null);
          }}
          workspaceId={workspaceId}
        />
      )}
    </div>
  );
}

function SetFieldOverlay({
  field,
  onClose,
  onApply,
  workspaceId,
}: {
  field: BaseField;
  onClose: () => void;
  onApply: (value: FieldValue) => void;
  workspaceId?: string;
}) {
  const [draft, setDraft] = useState<FieldValue>(null);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-lg border border-border bg-surface p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-semibold text-text mb-2">
          Set <span className="text-accent">{field.name}</span> for selected
        </h3>
        <p className="text-xs text-text-muted mb-3">
          This will overwrite the value on every selected record.
        </p>
        <div className="border border-border rounded mb-3 bg-bg">
          <CellEditor
            field={field}
            value={draft}
            workspaceId={workspaceId}
            onCommit={(v) => setDraft(v)}
          />
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onApply(draft)}
            className="px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover"
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
