"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Loader2, AlertTriangle, Workflow } from "lucide-react";
import { useForms } from "../../hooks/useForms";
import { useBaseTables } from "../../hooks/useBaseTables";
import { useCreateFormProcessTemplate } from "../../hooks/useFormProcess";

type Props = {
  workspaceId: string;
  ownerUserId: string;
  open: boolean;
  onClose: () => void;
  onCreated: (templateId: string) => void;
};

/**
 * Single bootstrap modal for the unified process editor. Picks a name + a
 * trigger form + a master table; creates a 1-node template; the editor takes
 * it from there (drag forms / project steps / checklists onto the canvas).
 */
export function NewProcessDialog({ workspaceId, ownerUserId, open, onClose, onCreated }: Props) {
  const { data: forms } = useForms(workspaceId);
  const { data: tables } = useBaseTables(workspaceId);
  const createMut = useCreateFormProcessTemplate(workspaceId);

  const [name, setName] = useState("");
  const [triggerFormId, setTriggerFormId] = useState("");
  const [masterTableId, setMasterTableId] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const publishedForms = ((forms ?? []) as Array<{ id: string; name: string; status?: string }>)
    .filter((f) => f.status === "published" || !f.status);

  const submit = async () => {
    if (!name.trim() || !triggerFormId || !masterTableId) return;
    setErr(null);
    try {
      const result = await createMut.mutateAsync({
        name: name.trim(),
        triggerFormId,
        masterTableId,
        ownerUserId,
      });
      onCreated(result.templateId);
      // Reset for next open
      setName("");
      setTriggerFormId("");
      setMasterTableId("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to create");
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && !createMut.isPending && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-50">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="inline-flex items-center gap-2 text-sm font-semibold text-text">
              <Workflow size={14} className="text-accent" /> New process
            </Dialog.Title>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>
          <div className="p-4 space-y-4">
            <p className="text-xs text-text-muted">
              Pick a name, a trigger form (its submission starts a run), and a master table (where
              each run's record lives). You can drag forms, project steps, or checklists onto the
              canvas after creation.
            </p>
            {err && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{err}</span>
              </div>
            )}

            <Field label="Process name">
              <input
                autoFocus
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Vendor onboarding"
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
              />
            </Field>

            <Field label="Trigger form">
              <select
                value={triggerFormId}
                onChange={(e) => setTriggerFormId(e.target.value)}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
              >
                <option value="">— select a published form —</option>
                {publishedForms.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
              {publishedForms.length === 0 && (
                <p className="text-[10px] text-warning mt-0.5">
                  No published forms yet — create one in Forms first.
                </p>
              )}
            </Field>

            <Field label="Master table">
              <select
                value={masterTableId}
                onChange={(e) => setMasterTableId(e.target.value)}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
              >
                <option value="">— select a data table —</option>
                {(tables ?? []).map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <p className="text-[10px] text-text-muted mt-0.5">
                One record per run, primary field auto-named from the submission.
              </p>
            </Field>
          </div>
          <div className="px-4 py-3 border-t border-border flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={createMut.isPending}
              className="px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!name.trim() || !triggerFormId || !masterTableId || createMut.isPending}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {createMut.isPending && <Loader2 size={12} className="animate-spin" />}
              Create + open editor
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1 font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}
