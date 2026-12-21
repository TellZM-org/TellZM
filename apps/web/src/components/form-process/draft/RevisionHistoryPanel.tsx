"use client";

/**
 * RevisionHistoryPanel — slide-in panel listing revisions of a draft.
 *
 * Phase 5 (US5). Each entry shows version, takenAt, takenBy, changed-field
 * count, and any user-set note. Buttons: View diff, Restore, Pin/edit note.
 */
import { useState } from "react";
import { History, Loader2, RotateCcw, X, StickyNote, Eye } from "lucide-react";
import { useDraftRevisions } from "../../../hooks/useDraftRevisions";
import { RevisionDiffView } from "./RevisionDiffView";

type Props = {
  draftId: string;
  open: boolean;
  onClose: () => void;
  onRestored?: () => void;
};

function relTime(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function RevisionHistoryPanel({ draftId, open, onClose, onRestored }: Props) {
  const { listQuery, restoreMutation, setNoteMutation } = useDraftRevisions(open ? draftId : undefined);
  const [diffOpenForVersion, setDiffOpenForVersion] = useState<number | null>(null);
  const [editingNoteFor, setEditingNoteFor] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState("");

  if (!open) return null;

  const revisions = listQuery.data ?? [];

  const onRestore = async (version: number) => {
    if (!window.confirm(`Restore the draft to revision v${version}? Current values will be snapshotted first.`)) return;
    await restoreMutation.mutateAsync(version);
    onRestored?.();
  };

  const onSaveNote = async (version: number) => {
    await setNoteMutation.mutateAsync({ version, note: noteDraft.trim() || null });
    setEditingNoteFor(null);
    setNoteDraft("");
  };

  return (
    <aside className="fixed top-0 right-0 h-full w-[480px] bg-surface border-l border-border shadow-xl z-40 flex flex-col">
      <header className="px-4 py-3 border-b border-border flex items-center gap-2">
        <History size={16} className="text-text-muted" />
        <h2 className="text-sm font-semibold text-text flex-1">Revision history</h2>
        <button type="button" onClick={onClose} className="text-text-muted hover:text-text">
          <X size={16} />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        {listQuery.isLoading ? (
          <div className="p-4 text-text-muted text-xs flex items-center gap-2">
            <Loader2 size={14} className="animate-spin" /> Loading revisions…
          </div>
        ) : revisions.length === 0 ? (
          <p className="p-6 text-center text-xs text-text-muted italic">
            No revisions yet. They are created automatically on every save.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {revisions.map((r) => (
              <li key={r.id} className="p-3">
                <div className="flex items-baseline gap-2">
                  <span className="text-xs font-semibold text-text">v{r.version}</span>
                  <span className="text-[11px] text-text-muted flex-1">
                    {relTime(r.takenAt)} · {r.takenBy.name ?? "(unknown)"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDiffOpenForVersion(diffOpenForVersion === r.version ? null : r.version)}
                    className="text-[11px] text-text-muted hover:text-text inline-flex items-center gap-1"
                    title="View diff"
                  >
                    <Eye size={12} /> diff
                  </button>
                  <button
                    type="button"
                    onClick={() => onRestore(r.version)}
                    disabled={restoreMutation.isPending}
                    className="text-[11px] text-accent hover:text-accent-hover inline-flex items-center gap-1 disabled:opacity-50"
                    title="Restore this revision"
                  >
                    <RotateCcw size={12} /> restore
                  </button>
                </div>
                <div className="text-[11px] text-text-muted mt-1">
                  {r.changedFieldCount} field{r.changedFieldCount === 1 ? "" : "s"} changed
                </div>

                {editingNoteFor === r.version ? (
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="Pin a note (max 500 chars)"
                      className="flex-1 px-2 py-1 text-xs bg-bg border border-border rounded focus:outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      onClick={() => onSaveNote(r.version)}
                      className="px-2 py-1 text-[11px] bg-accent text-white rounded hover:bg-accent-hover"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteFor(null);
                        setNoteDraft("");
                      }}
                      className="px-2 py-1 text-[11px] text-text-muted hover:text-text"
                    >
                      Cancel
                    </button>
                  </div>
                ) : r.note ? (
                  <div className="mt-2 inline-flex items-center gap-1 px-2 py-1 text-[11px] bg-warning/10 border border-warning/30 rounded text-warning">
                    <StickyNote size={11} />
                    <span className="text-text">{r.note}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteFor(r.version);
                        setNoteDraft(r.note ?? "");
                      }}
                      className="ml-1 text-text-muted hover:text-text"
                    >
                      edit
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingNoteFor(r.version);
                      setNoteDraft("");
                    }}
                    className="mt-2 text-[11px] text-text-muted hover:text-text inline-flex items-center gap-1"
                  >
                    <StickyNote size={11} /> Pin note
                  </button>
                )}

                {diffOpenForVersion === r.version && (
                  <div className="mt-3">
                    <RevisionDiffView draftId={draftId} version={r.version} vs="current" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
