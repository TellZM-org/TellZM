"use client";

/**
 * DraftStatusBar — sticky header for the draft trigger surface.
 *
 * Shows: template name (bilingual), draft state ("saved Xs ago by Y" /
 * "draft restored from <date>"), Save / Submit / Discard actions.
 *
 * Live-presence dots and per-co-editor indicators land in Phase 4 (US2).
 */
import { ArrowLeftRight, BookmarkPlus, History, Loader2, Save, Send, Trash2 } from "lucide-react";
import type { DraftPayload } from "@axon/shared-types";

type CoEditor = { id: string; name: string | null; lastSeenAt: number };

type Props = {
  templateName: string;
  templateNameAr?: string | null;
  draft: DraftPayload | null;
  dirtyCount: number;
  coEditors?: CoEditor[];
  saving: boolean;
  submitting: boolean;
  onSave: () => void;
  onSubmit: () => void;
  onDiscard?: () => void;
  onOpenHistory?: () => void;
  onSaveAsTemplate?: () => void;
  onTransfer?: () => void;
};

const PRESENCE_TTL_MS = 60_000;
const PRESENCE_PALETTE = ["#7C6FF7", "#34D399", "#FBBF24", "#F87171", "#60A5FA", "#FB923C"];

function initialsFor(name: string | null | undefined, fallback: string): string {
  const src = (name ?? "").trim();
  if (!src) return fallback.slice(0, 2).toUpperCase();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

function colorFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return PRESENCE_PALETTE[Math.abs(hash) % PRESENCE_PALETTE.length]!;
}

function relTime(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function DraftStatusBar({ templateName, templateNameAr, draft, dirtyCount, coEditors, saving, submitting, onSave, onSubmit, onDiscard, onOpenHistory, onSaveAsTemplate, onTransfer }: Props) {
  const lastEditor = draft?.lastEditedBy?.name ?? null;
  const now = Date.now();
  const livePresence = (coEditors ?? []).filter((c) => now - c.lastSeenAt < PRESENCE_TTL_MS);

  return (
    <header className="sticky top-0 z-10 bg-surface border-b border-border px-6 py-3">
      <div className="max-w-4xl mx-auto flex items-center gap-4 flex-wrap">
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold text-text">
            <span>Trigger: {templateName}</span>
            {templateNameAr && (
              <span className="ml-2 text-text-muted font-normal" dir="rtl" lang="ar">
                {templateNameAr}
              </span>
            )}
          </h1>
          <div className="text-[11px] text-text-muted mt-0.5 flex items-center gap-3">
            {draft ? (
              <>
                <span>
                  saved {relTime(draft.updatedAt)} {lastEditor && <>by <strong className="font-medium text-text">{lastEditor}</strong></>}
                </span>
                {dirtyCount > 0 && (
                  <span className="text-warning">
                    {dirtyCount} unsaved field{dirtyCount === 1 ? "" : "s"}
                  </span>
                )}
              </>
            ) : (
              <span>{dirtyCount > 0 ? `${dirtyCount} unsaved field${dirtyCount === 1 ? "" : "s"}` : "no draft yet"}</span>
            )}
          </div>
        </div>

        {livePresence.length > 0 && (
          <div className="flex items-center -space-x-1.5" title={`${livePresence.length} co-editor${livePresence.length === 1 ? "" : "s"}`}>
            {livePresence.slice(0, 5).map((c) => (
              <span
                key={c.id}
                className="inline-flex items-center justify-center w-6 h-6 rounded-full border border-surface text-[10px] font-semibold text-white"
                style={{ backgroundColor: colorFor(c.id) }}
                title={c.name ?? "co-editor"}
              >
                {initialsFor(c.name, "·")}
              </span>
            ))}
            {livePresence.length > 5 && (
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full border border-surface bg-surface-2 text-[10px] font-medium text-text-muted">
                +{livePresence.length - 5}
              </span>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          {onSaveAsTemplate && draft && (
            <button
              type="button"
              onClick={onSaveAsTemplate}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
              title="Save populated draft as a reusable starting point"
            >
              <BookmarkPlus size={12} /> Save as template
            </button>
          )}
          {onTransfer && draft && (
            <button
              type="button"
              onClick={onTransfer}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
              title="Apply current values to another template"
            >
              <ArrowLeftRight size={12} /> Transfer
            </button>
          )}
          {onOpenHistory && draft && (
            <button
              type="button"
              onClick={onOpenHistory}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
              title="Revision history"
            >
              <History size={12} /> History
            </button>
          )}
          {onDiscard && draft && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm("Discard the draft? This cannot be undone.")) onDiscard();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-border rounded text-text-muted hover:text-danger hover:border-danger/40"
              disabled={submitting}
            >
              <Trash2 size={12} /> Discard
            </button>
          )}
          <button
            type="button"
            onClick={onSave}
            disabled={dirtyCount === 0 || saving || submitting}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-border rounded bg-surface-2 text-text disabled:opacity-50"
          >
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Save draft
          </button>
          <button
            type="button"
            onClick={onSubmit}
            disabled={submitting || saving}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
          >
            {submitting ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />} Submit
          </button>
        </div>
      </div>
    </header>
  );
}
