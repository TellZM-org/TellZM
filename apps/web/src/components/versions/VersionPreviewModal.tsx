"use client";

import { X, Pin, PinOff, Undo2 } from "lucide-react";
import { useVersionsStore } from "../../stores/versions.store";
import {
  useVersionPayload,
  useRestoreVersion,
  usePinVersion,
} from "../../hooks/useVersions";
import { VersionDiff } from "./VersionDiff";

/**
 * Full-screen overlay that previews a past snapshot and exposes Restore / Pin.
 * Renders only when a snapshot row is selected in the panel; closes itself by
 * clearing `selectedSnapshotId` on the store after a successful restore.
 */
export function VersionPreviewModal() {
  const { openFor, selectedSnapshotId, select } = useVersionsStore();

  // Hooks must be called unconditionally — pass safe fallbacks when closed.
  const payload = useVersionPayload(
    openFor?.entityType ?? "PAGE",
    openFor?.entityId ?? "",
    selectedSnapshotId,
  );
  const restore = useRestoreVersion(
    openFor?.entityType ?? "PAGE",
    openFor?.entityId ?? "",
  );
  const pin = usePinVersion(
    openFor?.entityType ?? "PAGE",
    openFor?.entityId ?? "",
  );

  if (!openFor || !selectedSnapshotId) return null;

  const snap = payload.data;

  const onRestore = () => {
    const ok = window.confirm(
      "This will replace the current contents. A safety snapshot of the current state will be saved first so you can undo this.",
    );
    if (!ok) return;
    restore.mutate(selectedSnapshotId, {
      onSuccess: () => select(null),
    });
  };

  const onTogglePin = () => {
    if (!snap) return;
    pin.mutate({ snapshotId: snap.id, isPinned: !snap.isPinned });
  };

  return (
    <div className="fixed inset-0 z-50 bg-bg flex flex-col">
      <header className="flex items-center justify-between px-6 py-3 border-b border-border">
        <h2 className="text-text">
          {snap ? <>Version v{snap.sequence} preview</> : payload.isLoading ? "Loading…" : "Version preview"}
        </h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onTogglePin}
            disabled={!snap || pin.isPending}
            className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 border border-border rounded hover:bg-surface-2 disabled:opacity-50"
          >
            {snap?.isPinned ? <PinOff size={14} /> : <Pin size={14} />}
            {snap?.isPinned ? "Unpin" : "Pin"}
          </button>
          <button
            type="button"
            onClick={onRestore}
            disabled={!snap || restore.isPending}
            className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
          >
            <Undo2 size={14} />
            Restore this version
          </button>
          <button
            type="button"
            onClick={() => select(null)}
            aria-label="Close preview"
            className="text-text-muted hover:text-text px-2"
          >
            <X size={16} />
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-hidden">
        {payload.isLoading ? (
          <div className="p-6 text-text-muted">Loading version…</div>
        ) : snap ? (
          <VersionDiff snapshot={snap} />
        ) : (
          <div className="p-6 text-danger">Could not load version.</div>
        )}
      </div>
    </div>
  );
}
