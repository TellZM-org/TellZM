"use client";

import { useState } from "react";
import { X } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import { ApiError } from "../../lib/api-client";

type Props = {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  reportId: string;
};

export function SaveAsTemplateDialog({ open, onClose, workspaceId, reportId }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();

  const mutation = useMutation({
    mutationFn: () =>
      api.post(`/workspaces/${workspaceId}/report-templates`, {
        sourceReportId: reportId,
        name: name.trim(),
        description: description.trim() || undefined,
        category: category.trim() || undefined,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["reportTemplates", workspaceId] });
      onClose();
      setName("");
      setDescription("");
      setCategory("");
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : "Failed to save template");
    },
  });

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-50 p-6">
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-base font-semibold text-text">
              Save as template
            </Dialog.Title>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>
          <Dialog.Description className="text-xs text-text-muted mb-4">
            Create a reusable template from this report. Other workspace members can instantiate new reports from it.
          </Dialog.Description>

          <div className="space-y-3">
            <div>
              <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Template name"
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">Description (optional)</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this template for?"
                rows={2}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent resize-none"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">Category (optional)</label>
              <input
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. project, routine, process"
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
            </div>
            {error && <p className="text-xs text-danger">{error}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={onClose} className="px-3 py-1.5 text-sm text-text-muted hover:text-text">Cancel</button>
              <button
                onClick={() => mutation.mutate()}
                disabled={!name.trim() || mutation.isPending}
                className="px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
              >
                {mutation.isPending ? "Saving…" : "Save template"}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
