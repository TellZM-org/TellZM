"use client";

import { useState } from "react";
import { X, Plus } from "lucide-react";
import { useVersionsStore } from "../../stores/versions.store";
import { useVersionsList, useCreateCheckpoint } from "../../hooks/useVersions";
import { isClosedAnswer } from "../../lib/closed-answer";
import { VersionListItem } from "./VersionListItem";
import { VersionPreviewModal } from "./VersionPreviewModal";

export function VersionHistoryPanel() {
  const { openFor, selectedSnapshotId, close, select } = useVersionsStore();
  const list = useVersionsList(
    openFor?.entityType ?? "PAGE",
    openFor?.entityId ?? "",
    !!openFor,
  );
  const checkpoint = useCreateCheckpoint(
    openFor?.entityType ?? "PAGE",
    openFor?.entityId ?? "",
  );
  const [labelInput, setLabelInput] = useState("");
  const [showLabelEntry, setShowLabelEntry] = useState(false);

  if (!openFor) return null;

  const items = list.data?.items ?? [];
  const closed = isClosedAnswer(list.error);
  const handleCreate = () => {
    const label = labelInput.trim() || "Checkpoint";
    checkpoint.mutate(
      { label },
      {
        onSuccess: () => {
          setLabelInput("");
          setShowLabelEntry(false);
        },
      },
    );
  };

  return (
    <>
    <div className="fixed right-0 top-0 h-full w-[480px] max-w-full bg-surface border-l border-border z-40 flex flex-col">
      <header className="flex items-center justify-between px-4 py-3 border-b border-border">
        <h2 className="text-text font-medium">Version history</h2>
        <button
          type="button"
          onClick={close}
          aria-label="Close version history"
          className="text-text-muted hover:text-text"
        >
          <X size={16} />
        </button>
      </header>

      <div className={closed ? "hidden" : "p-3 border-b border-border"}>
        {!showLabelEntry ? (
          <button
            type="button"
            onClick={() => setShowLabelEntry(true)}
            className="inline-flex items-center gap-1.5 text-sm bg-accent text-white px-3 py-1.5 rounded hover:bg-accent-hover disabled:opacity-50"
            disabled={checkpoint.isPending}
          >
            <Plus size={14} />
            Save checkpoint…
          </button>
        ) : (
          <div className="flex gap-2">
            <input
              autoFocus
              type="text"
              value={labelInput}
              onChange={(e) => setLabelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreate();
                else if (e.key === "Escape") {
                  setShowLabelEntry(false);
                  setLabelInput("");
                }
              }}
              placeholder="Checkpoint label"
              className="flex-1 text-sm bg-surface-2 border border-border rounded px-2 py-1.5 text-text"
            />
            <button
              type="button"
              onClick={handleCreate}
              disabled={checkpoint.isPending}
              className="text-sm bg-accent text-white px-3 py-1.5 rounded hover:bg-accent-hover disabled:opacity-50"
            >
              Save
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto">
        {list.isLoading ? (
          <div className="p-4 text-text-muted text-sm">Loading…</div>
        ) : closed ? (
          <div role="alert" className="p-4 text-text-muted text-sm">
            This history is not available. The content was deleted, or you do not have access to it.
          </div>
        ) : items.length === 0 ? (
          <div className="p-4 text-text-muted text-sm">
            No history yet. Versions are saved automatically as you edit.
          </div>
        ) : (
          items.map((s) => (
            <VersionListItem
              key={s.id}
              snapshot={s}
              isSelected={selectedSnapshotId === s.id}
              onClick={() => select(s.id)}
            />
          ))
        )}
      </div>

    </div>
    {/* Modal observes selectedSnapshotId from the store and self-renders. */}
    <VersionPreviewModal />
    </>
  );
}
