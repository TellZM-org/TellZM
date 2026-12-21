"use client";

import { useEffect, useState } from "react";
import { Building2, Loader2 } from "lucide-react";
import { product } from "@edition/product";
import { AssignedToPicker } from "./AssignedToPicker";

type Props = {
  workspaceCompanyId: string | null;
  value: string | null | undefined;
  onSave: (next: string | null) => Promise<unknown>;
  disabled?: boolean;
};

export function AssignedToCard({ workspaceCompanyId, value, onSave, disabled }: Props) {
  const [local, setLocal] = useState<string | null>(value ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLocal(value ?? null);
  }, [value]);

  const dirty = (local ?? null) !== (value ?? null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await onSave(local ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  if (!product.severalCompanies) return null;

  return (
    <section className="border border-border rounded-xl bg-surface p-4 space-y-3">
      <header className="flex items-center gap-2">
        <Building2 size={16} className="text-text-muted" />
        <h3 className="text-sm font-semibold text-text">Assigned to Company</h3>
      </header>
      <p className="text-xs text-text-muted">
        Limits which Company sees this asset. Leave Unassigned to make it visible to
        everyone with access to the workspace.
      </p>
      <div className="flex items-center gap-2">
        <AssignedToPicker
          workspaceCompanyId={workspaceCompanyId}
          value={local}
          onChange={setLocal}
          disabled={disabled || saving}
        />
        <button
          type="button"
          onClick={save}
          disabled={!dirty || saving || disabled}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-accent text-white text-xs font-medium hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {saving && <Loader2 size={12} className="animate-spin" />}
          Save
        </button>
      </div>
      {error && (
        <div className="text-xs text-danger border border-danger/40 bg-danger/10 rounded px-2 py-1.5">
          {error}
        </div>
      )}
    </section>
  );
}
