"use client";

import { Plus, Minus, Pencil } from "lucide-react";

type BlockDiff = { position: number; type: string; content?: { text?: string } };

type Props = {
  added: BlockDiff[];
  removed: BlockDiff[];
  modified: BlockDiff[];
  onClose: () => void;
};

export default function TemplateVersionDiff({ added, removed, modified, onClose }: Props) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-surface rounded-xl border border-border shadow-xl w-full max-w-2xl mx-4 max-h-[80vh] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="text-sm font-semibold text-text">Version Changes</h2>
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-xs text-text-muted hover:text-text rounded-md hover:bg-surface-2">
            Close
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          {added.length === 0 && removed.length === 0 && modified.length === 0 && (
            <p className="text-sm text-text-muted text-center py-8">No changes between versions</p>
          )}

          {added.map((b, i) => (
            <div key={`a-${i}`} className="flex items-start gap-3 px-4 py-3 bg-success/10 border border-success/20 rounded-lg">
              <Plus size={14} className="text-success mt-0.5 flex-shrink-0" />
              <div className="min-w-0">
                <span className="text-xs font-medium text-success uppercase">{b.type}</span>
                <p className="text-sm text-text mt-0.5 truncate">{b.content?.text ?? "(block content)"}</p>
              </div>
            </div>
          ))}

          {removed.map((b, i) => (
            <div key={`r-${i}`} className="flex items-start gap-3 px-4 py-3 bg-danger/10 border border-danger/20 rounded-lg">
              <Minus size={14} className="text-danger mt-0.5 flex-shrink-0" />
              <div className="min-w-0">
                <span className="text-xs font-medium text-danger uppercase">{b.type}</span>
                <p className="text-sm text-text mt-0.5 truncate">{b.content?.text ?? "(block content)"}</p>
              </div>
            </div>
          ))}

          {modified.map((b, i) => (
            <div key={`m-${i}`} className="flex items-start gap-3 px-4 py-3 bg-warning/10 border border-warning/20 rounded-lg">
              <Pencil size={14} className="text-warning mt-0.5 flex-shrink-0" />
              <div className="min-w-0">
                <span className="text-xs font-medium text-warning uppercase">{b.type}</span>
                <p className="text-sm text-text mt-0.5 truncate">{b.content?.text ?? "(block content)"}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="px-6 py-3 border-t border-border text-xs text-text-muted">
          {added.length} added · {removed.length} removed · {modified.length} modified
        </div>
      </div>
    </div>
  );
}
