"use client";

import { useState, useCallback } from "react";
import { ChevronDown, ChevronRight, Plus, X, Loader2 } from "lucide-react";

type Props = {
  records: Array<Record<string, unknown>>;
  editMode?: string;
  sourceId?: string;
  onCreateEntry?: (data: { title: string; body: string }) => Promise<void>;
};

function timeAgo(dateStr: unknown): string {
  if (!dateStr || typeof dateStr !== "string") return "";
  try {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  } catch {
    return "";
  }
}

export function EmbedSpaceView({ records, editMode, sourceId, onCreateEntry }: Props) {
  const [expandedEntry, setExpandedEntry] = useState<string | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [creating, setCreating] = useState(false);

  const handleCreate = useCallback(async () => {
    if (!newTitle.trim() || !onCreateEntry) return;
    setCreating(true);
    try {
      await onCreateEntry({ title: newTitle.trim(), body: newBody.trim() });
      setNewTitle("");
      setNewBody("");
      setShowNewForm(false);
    } finally {
      setCreating(false);
    }
  }, [newTitle, newBody, onCreateEntry]);

  const isWritable = editMode !== "readonly" && !!onCreateEntry;

  return (
    <div className="space-y-1">
      {/* New entry button + inline form */}
      {isWritable && (
        <div className="mb-2">
          {showNewForm ? (
            <div className="border border-border rounded-lg p-3 bg-surface space-y-2">
              <input
                type="text"
                value={newTitle}
                onChange={e => setNewTitle(e.target.value)}
                placeholder="Title"
                className="w-full text-sm bg-bg border border-border rounded px-2.5 py-1.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
              <textarea
                value={newBody}
                onChange={e => setNewBody(e.target.value)}
                placeholder="Body (optional)"
                rows={3}
                className="w-full text-sm bg-bg border border-border rounded px-2.5 py-1.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent resize-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCreate}
                  disabled={!newTitle.trim() || creating}
                  className="flex items-center gap-1 text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {creating && <Loader2 size={12} className="animate-spin" />}
                  Create
                </button>
                <button type="button" onClick={() => setShowNewForm(false)} className="text-xs text-text-muted hover:text-text px-2 py-1.5">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowNewForm(true)}
              className="flex items-center gap-1.5 text-xs text-accent hover:text-accent-hover px-3 py-1.5 border border-dashed border-border rounded hover:border-accent/40 transition-colors"
            >
              <Plus size={12} /> New post
            </button>
          )}
        </div>
      )}

      {records.length === 0 && (
        <p className="text-sm text-text-muted text-center py-6">
          No entries to display
        </p>
      )}

      <div className="max-h-[400px] overflow-y-auto space-y-1">
        {records.map((entry, idx) => {
          const id = (entry.id as string) ?? String(idx);
          const values = (entry.values ?? entry) as Record<string, unknown>;
          const title = String(values.title ?? values.name ?? Object.values(values)[0] ?? "Untitled");
          const typeBadge = String(entry.contentTypeName ?? entry.type ?? "");
          const createdAt = entry.createdAt ?? entry.created_at;
          const body = String(values.body ?? values.content ?? values.description ?? "");
          const isExpanded = expandedEntry === id;

          return (
            <div key={id} className="border border-border rounded-md">
              <div
                onClick={() => setExpandedEntry(isExpanded ? null : id)}
                className="flex items-center gap-3 px-3 py-2 hover:bg-surface-2 transition-colors cursor-pointer"
              >
                {isExpanded ? <ChevronDown size={14} className="text-text-muted flex-shrink-0" /> : <ChevronRight size={14} className="text-text-muted flex-shrink-0" />}
                <span className="flex-1 text-sm text-text truncate">{title}</span>

                {typeBadge && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-surface-2 text-text-muted capitalize flex-shrink-0">
                    {typeBadge}
                  </span>
                )}

                {typeof createdAt === "string" && createdAt && (
                  <span className="text-xs text-text-muted flex-shrink-0">
                    {timeAgo(createdAt)}
                  </span>
                )}
              </div>

              {isExpanded && (
                <div className="px-3 pb-3 pt-1 border-t border-border bg-surface-2/30">
                  {body ? (
                    <p className="text-sm text-text whitespace-pre-wrap mb-2">{body}</p>
                  ) : (
                    <p className="text-sm text-text-muted italic mb-2">No content</p>
                  )}
                  {typeof createdAt === "string" && createdAt && (
                    <p className="text-[11px] text-text-muted mb-2">
                      Created: {new Date(createdAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setExpandedEntry(null); }}
                    className="flex items-center gap-1 text-xs text-text-muted hover:text-text"
                  >
                    <X size={12} /> Close
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
