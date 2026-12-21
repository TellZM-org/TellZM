"use client";

/**
 * SaveAsDraftTemplateModal — capture a name + optional description, save the
 * current populated draft as a reusable starting point. Phase 9 (US6).
 */
import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { useDraftTemplates } from "../../../hooks/useDraftTemplates";

type Props = {
  workspaceId: string;
  templateId: string;
  open: boolean;
  onClose: () => void;
};

export function SaveAsDraftTemplateModal({ workspaceId, templateId, open, onClose }: Props) {
  const { saveMutation } = useDraftTemplates(workspaceId, templateId);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  if (!open) return null;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await saveMutation.mutateAsync({ name: name.trim(), description: description.trim() || undefined });
    setName("");
    setDescription("");
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center" onClick={onClose}>
      <div
        className="w-full max-w-md mx-4 bg-surface border border-border rounded-lg shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-3 border-b border-border flex items-center gap-2">
          <h2 className="text-sm font-semibold text-text flex-1">Save as draft template</h2>
          <button type="button" onClick={onClose} className="text-text-muted hover:text-text">
            <X size={16} />
          </button>
        </header>
        <form onSubmit={onSubmit} className="p-4 space-y-3">
          <div>
            <label className="block text-xs font-medium text-text mb-1">Name *</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent"
              autoFocus
              maxLength={200}
              placeholder="e.g. Q2 Marketing Activity"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text mb-1">Description (optional)</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent"
              rows={3}
              maxLength={1000}
            />
          </div>
          {saveMutation.isError && (
            <div className="text-xs text-danger">
              {(saveMutation.error as Error)?.message ?? "Failed to save."}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!name.trim() || saveMutation.isPending}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
            >
              {saveMutation.isPending && <Loader2 size={12} className="animate-spin" />} Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
