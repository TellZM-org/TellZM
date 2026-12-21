"use client";

import { useState } from "react";
import { X, Loader2 } from "lucide-react";
import { useCreateCustomField } from "../../hooks/useCustomFields";
import SelectOptionsEditor from "./SelectOptionsEditor";

const FIELD_TYPES = [
  "TEXT",
  "NUMBER",
  "DATE",
  "SELECT",
  "MULTI_SELECT",
  "CHECKBOX",
  "URL",
  "PERSON",
  "FILE",
] as const;

type SelectOption = {
  label: string;
  color: string;
};

type CreateFieldDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
};

export default function CreateFieldDialog({
  isOpen,
  onClose,
  projectId,
}: CreateFieldDialogProps) {
  const createMutation = useCreateCustomField(projectId);
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof FIELD_TYPES)[number]>("TEXT");
  const [isRequired, setIsRequired] = useState(false);
  const [options, setOptions] = useState<SelectOption[]>([]);

  const needsOptions = type === "SELECT" || type === "MULTI_SELECT";

  const handleSubmit = () => {
    if (!name.trim()) return;

    const config: Record<string, unknown> = {};
    if (needsOptions) {
      config.options = options;
    }

    createMutation.mutate(
      {
        name: name.trim(),
        type,
        config: Object.keys(config).length > 0 ? config : undefined,
        isRequired,
      },
      {
        onSuccess: () => {
          setName("");
          setType("TEXT");
          setIsRequired(false);
          setOptions([]);
          onClose();
        },
      },
    );
  };

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center"
        onClick={onClose}
      >
        {/* Dialog */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-surface border border-border rounded-lg shadow-2xl w-full max-w-md mx-4"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4 border-b border-border">
            <h2 className="text-base font-semibold text-text">
              Create Custom Field
            </h2>
            <button
              onClick={onClose}
              className="p-1 text-text-muted hover:text-text rounded transition-colors"
            >
              <X size={16} />
            </button>
          </div>

          {/* Body */}
          <div className="px-5 py-4 space-y-4">
            {/* Name */}
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-text-muted">Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Field name..."
                autoFocus
                className="bg-surface-2 border border-border rounded-md px-3 py-2 text-sm text-text placeholder-text-muted outline-none focus:border-accent transition-colors"
              />
            </div>

            {/* Type */}
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-text-muted">Type</label>
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value as (typeof FIELD_TYPES)[number]);
                  if (
                    e.target.value !== "SELECT" &&
                    e.target.value !== "MULTI_SELECT"
                  ) {
                    setOptions([]);
                  }
                }}
                className="bg-surface-2 border border-border rounded-md px-3 py-2 text-sm text-text outline-none focus:border-accent transition-colors appearance-none cursor-pointer"
              >
                {FIELD_TYPES.map((ft) => (
                  <option key={ft} value={ft}>
                    {ft.replace("_", " ")}
                  </option>
                ))}
              </select>
            </div>

            {/* Required toggle */}
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-text-muted">
                Required
              </label>
              <button
                onClick={() => setIsRequired(!isRequired)}
                className={`w-9 h-5 rounded-full transition-colors relative ${
                  isRequired ? "bg-accent" : "bg-border"
                }`}
              >
                <span
                  className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                    isRequired ? "left-[18px]" : "left-0.5"
                  }`}
                />
              </button>
            </div>

            {/* Options editor for SELECT / MULTI_SELECT */}
            {needsOptions && (
              <SelectOptionsEditor options={options} onChange={setOptions} />
            )}

            {/* Error */}
            {createMutation.isError && (
              <p className="text-xs text-danger">
                Failed to create field. Please try again.
              </p>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border">
            <button
              onClick={onClose}
              className="px-3 py-1.5 text-sm text-text-muted hover:text-text transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleSubmit}
              disabled={!name.trim() || createMutation.isPending}
              className="flex items-center gap-1.5 px-4 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
            >
              {createMutation.isPending && (
                <Loader2 size={12} className="animate-spin" />
              )}
              Create Field
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
