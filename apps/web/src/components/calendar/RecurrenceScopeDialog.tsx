"use client";

import { useState } from "react";
import type { RecurrenceScope } from "@axon/shared-types";

/**
 * Google-Calendar-style scope picker. Opens before edit/delete on a recurring
 * event. Three radio options: this occurrence / this and future / all.
 */
export function RecurrenceScopeDialog({
  open,
  title,
  occurrenceDate,
  mode,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  occurrenceDate: string; // ISO date
  /** "edit" or "delete" — drives wording. */
  mode: "edit" | "delete";
  onConfirm: (scope: RecurrenceScope) => void;
  onCancel: () => void;
}) {
  const [scope, setScope] = useState<RecurrenceScope>("this_only");

  if (!open) return null;

  const verb = mode === "edit" ? "Edit" : "Delete";
  const verbLower = mode === "edit" ? "Edit" : "Delete";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onCancel}
    >
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl w-full max-w-md p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold mb-1 text-[var(--color-text)]">{verb} recurring event</h3>
        <p className="text-sm text-[var(--color-text-muted)] mb-4">
          "{title}" on {occurrenceDate}
        </p>

        <div className="flex flex-col gap-2">
          <label className="flex items-start gap-3 p-3 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)] cursor-pointer">
            <input
              type="radio"
              name="scope"
              checked={scope === "this_only"}
              onChange={() => setScope("this_only")}
              className="mt-1"
            />
            <div>
              <div className="font-medium text-[var(--color-text)]">{verbLower} this occurrence only</div>
              <div className="text-xs text-[var(--color-text-muted)]">
                Other occurrences in the series stay unchanged.
              </div>
            </div>
          </label>

          <label className="flex items-start gap-3 p-3 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)] cursor-pointer">
            <input
              type="radio"
              name="scope"
              checked={scope === "this_and_future"}
              onChange={() => setScope("this_and_future")}
              className="mt-1"
            />
            <div>
              <div className="font-medium text-[var(--color-text)]">{verbLower} this and future occurrences</div>
              <div className="text-xs text-[var(--color-text-muted)]">
                Past occurrences stay; from {occurrenceDate} forward {mode === "edit" ? "is updated" : "is removed"}.
              </div>
            </div>
          </label>

          <label className="flex items-start gap-3 p-3 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)] cursor-pointer">
            <input
              type="radio"
              name="scope"
              checked={scope === "all"}
              onChange={() => setScope("all")}
              className="mt-1"
            />
            <div>
              <div className="font-medium text-[var(--color-text)]">{verbLower} all occurrences</div>
              <div className="text-xs text-[var(--color-text-muted)]">
                Every past, present, and future occurrence in the series.
              </div>
            </div>
          </label>
        </div>

        <div className="flex justify-end gap-2 mt-6">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(scope)}
            className={`px-4 py-2 text-sm rounded text-white ${
              mode === "delete" ? "bg-[var(--color-danger)] hover:opacity-90" : "bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)]"
            }`}
          >
            {verb}
          </button>
        </div>
      </div>
    </div>
  );
}
