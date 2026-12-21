"use client";

/**
 * DraftTemplatePicker — appears when no draft exists for the template. Lists
 * saved draft templates for the user to start from one. Phase 9 (US6).
 */
import { Loader2, Trash2 } from "lucide-react";
import { useDraftTemplates } from "../../../hooks/useDraftTemplates";

type Props = {
  workspaceId: string;
  templateId: string;
  onInstantiated?: () => void;
};

function relTime(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function DraftTemplatePicker({ workspaceId, templateId, onInstantiated }: Props) {
  const { listQuery, instantiateMutation, deleteMutation } = useDraftTemplates(workspaceId, templateId);

  if (listQuery.isLoading) return null;
  const templates = listQuery.data ?? [];
  if (templates.length === 0) return null;

  const onPick = async (id: string) => {
    await instantiateMutation.mutateAsync(id);
    onInstantiated?.();
  };

  const onDelete = async (id: string, name: string) => {
    if (!window.confirm(`Delete saved template "${name}"? This is reversible until purged.`)) return;
    await deleteMutation.mutateAsync(id);
  };

  return (
    <div className="border border-border rounded-lg bg-surface p-4 mb-4">
      <h3 className="text-sm font-semibold text-text mb-1">Start from a saved template</h3>
      <p className="text-[11px] text-text-muted mb-3">
        Pick a previously saved populated draft as the starting point for this trigger.
      </p>
      <ul className="divide-y divide-border">
        {templates.map((t) => (
          <li key={t.id} className="py-2 flex items-center gap-3">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-text truncate">{t.name}</div>
              {t.description && (
                <div className="text-[11px] text-text-muted truncate">{t.description}</div>
              )}
              <div className="text-[10px] text-text-muted mt-0.5">
                {relTime(t.createdAt)} · {t.createdBy.name ?? "(unknown)"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onPick(t.id)}
              disabled={instantiateMutation.isPending}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
            >
              {instantiateMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : null}
              Use this
            </button>
            <button
              type="button"
              onClick={() => onDelete(t.id, t.name)}
              className="text-text-muted hover:text-danger"
              title="Delete saved template"
            >
              <Trash2 size={14} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
