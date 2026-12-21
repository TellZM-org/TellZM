"use client";

import { useState } from "react";
import { X, FileSpreadsheet } from "lucide-react";

export type ExportOptions = {
  includeChecklists: boolean;
  /** When `includeChecklists` is true, also write a column showing the running progress (e.g. "3/5"). */
  includeChecklistProgressColumn: boolean;
};

type Props = {
  defaultOptions?: Partial<ExportOptions>;
  isExporting?: boolean;
  onConfirm: (options: ExportOptions) => void;
  onClose: () => void;
};

const DEFAULTS: ExportOptions = {
  includeChecklists: true,
  includeChecklistProgressColumn: true,
};

export function ExportOptionsDialog({
  defaultOptions,
  isExporting = false,
  onConfirm,
  onClose,
}: Props) {
  const [options, setOptions] = useState<ExportOptions>({
    ...DEFAULTS,
    ...(defaultOptions ?? {}),
  });

  return (
    <>
      <div
        className="fixed inset-0 bg-black/50 z-40"
        onClick={() => !isExporting && onClose()}
      />
      <div
        role="dialog"
        aria-modal="true"
        className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[min(420px,90vw)] bg-surface border border-border rounded-lg shadow-2xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={16} className="text-text-muted" />
            <h2 className="text-sm font-semibold text-text">Export options</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="p-1 text-text-muted hover:text-text rounded"
          >
            <X size={16} />
          </button>
        </div>

        <div className="px-4 py-4 space-y-3">
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={options.includeChecklists}
              onChange={(e) =>
                setOptions((o) => ({ ...o, includeChecklists: e.target.checked }))
              }
              className="mt-0.5 rounded border-border accent-accent"
            />
            <div>
              <div className="text-sm text-text">Include checklist items</div>
              <div className="text-xs text-text-muted mt-0.5">
                Adds a row per checklist item under each task, showing the title
                and completion state.
              </div>
            </div>
          </label>

          <label
            className={`flex items-start gap-2 cursor-pointer ${
              options.includeChecklists ? "" : "opacity-40 pointer-events-none"
            }`}
          >
            <input
              type="checkbox"
              checked={options.includeChecklistProgressColumn}
              onChange={(e) =>
                setOptions((o) => ({
                  ...o,
                  includeChecklistProgressColumn: e.target.checked,
                }))
              }
              className="mt-0.5 rounded border-border accent-accent"
            />
            <div>
              <div className="text-sm text-text">Add progress column</div>
              <div className="text-xs text-text-muted mt-0.5">
                Adds a `Checklist` column on the task row showing
                completed/total (e.g. <code>3/5</code>).
              </div>
            </div>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="px-3 py-1.5 text-xs text-text-muted hover:text-text"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(options)}
            disabled={isExporting}
            className="px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded disabled:opacity-50"
          >
            {isExporting ? "Exporting…" : "Export"}
          </button>
        </div>
      </div>
    </>
  );
}
