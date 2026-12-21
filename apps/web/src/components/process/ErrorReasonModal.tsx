"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, AlertTriangle } from "lucide-react";
import type { ErrorReasonCategory } from "../../hooks/useProcessTemplates";

type ErrorReasonModalProps = {
  open: boolean;
  required: boolean; // true when the task belongs to a process template
  taskTitle?: string;
  onCancel: () => void;
  onSubmit: (reasonCategory: ErrorReasonCategory | undefined, reasonNote: string | undefined) => void;
};

const CATEGORIES: Array<{ value: ErrorReasonCategory; label: string; hint: string }> = [
  {
    value: "MISSING_STEP",
    label: "Missing step",
    hint: "Something needed to be done that wasn't on the checklist",
  },
  {
    value: "UNCLEAR_GUIDANCE",
    label: "Unclear guidance",
    hint: "The recipe or note didn't explain what to do",
  },
  {
    value: "WRONG_TEMPLATE",
    label: "Wrong template",
    hint: "Used the wrong document, email, or form",
  },
  {
    value: "DEPENDENCY_FAILED",
    label: "Dependency failed",
    hint: "A blocking task or system didn't deliver",
  },
  {
    value: "EXTERNAL_DELAY",
    label: "External delay",
    hint: "Customer, vendor, or third party held things up",
  },
];

export function ErrorReasonModal({
  open,
  required,
  taskTitle,
  onCancel,
  onSubmit,
}: ErrorReasonModalProps) {
  const [category, setCategory] = useState<ErrorReasonCategory | "">("");
  const [note, setNote] = useState("");

  const submit = () => {
    onSubmit(category || undefined, note.trim() || undefined);
    setCategory("");
    setNote("");
  };

  const skip = () => {
    onSubmit(undefined, undefined);
    setCategory("");
    setNote("");
  };

  const canSubmit = required ? !!category : true;

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-50 p-6 max-h-[90vh] overflow-y-auto">
          <div className="flex items-start justify-between mb-3">
            <div className="flex items-start gap-2">
              <AlertTriangle size={18} className="text-warning mt-0.5" />
              <div>
                <Dialog.Title className="text-base font-semibold text-text">
                  Reopen task
                </Dialog.Title>
                {taskTitle && (
                  <p className="text-xs text-text-muted mt-0.5 truncate max-w-[280px]">
                    {taskTitle}
                  </p>
                )}
              </div>
            </div>
            <button onClick={onCancel} className="text-text-muted hover:text-text">
              <X size={18} />
            </button>
          </div>

          <Dialog.Description className="text-xs text-text-muted mb-4">
            {required
              ? "Tell us why this task is being reopened so the process can learn from it."
              : "Optionally tell us why this task is being reopened. Helps spot patterns over time."}
          </Dialog.Description>

          <div className="space-y-2 mb-4">
            {CATEGORIES.map((c) => (
              <label
                key={c.value}
                className={`flex items-start gap-2 p-2 rounded border cursor-pointer transition-colors ${
                  category === c.value
                    ? "border-accent bg-accent/10"
                    : "border-border hover:bg-surface-2"
                }`}
              >
                <input
                  type="radio"
                  name="reasonCategory"
                  value={c.value}
                  checked={category === c.value}
                  onChange={() => setCategory(c.value)}
                  className="mt-0.5 accent-accent"
                />
                <div className="min-w-0">
                  <div className="text-sm text-text font-medium">{c.label}</div>
                  <div className="text-[11px] text-text-muted">{c.hint}</div>
                </div>
              </label>
            ))}
          </div>

          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note (what specifically went wrong?)"
            rows={3}
            className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent resize-none"
          />

          <div className="flex justify-end gap-2 pt-4">
            {!required && (
              <button
                onClick={skip}
                className="px-3 py-1.5 text-sm text-text-muted hover:text-text rounded"
              >
                Skip & reopen
              </button>
            )}
            <button
              onClick={onCancel}
              className="px-3 py-1.5 text-sm text-text-muted hover:text-text rounded"
            >
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Reopen task
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
