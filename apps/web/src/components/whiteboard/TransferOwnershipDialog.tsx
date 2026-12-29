"use client";

// 063 — hand a whiteboard, diagram or folder to someone else.
import { useState } from "react";
import { Loader2, UserCheck, X } from "lucide-react";
import type { TransferRootType } from "@axon/shared-types";
import { personName } from "../../lib/person-name";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useTransferPreview, useTransferOwnership } from "../../hooks/useOwnershipTransfer";

type Props = {
  workspaceId: string;
  kind: TransferRootType;
  id: string;
  title: string;
  /** Current owner, so they can be excluded from the picker. */
  currentOwnerId?: string;
  onClose: () => void;
};

export function TransferOwnershipDialog({
  workspaceId,
  kind,
  id,
  title,
  currentOwnerId,
  onClose,
}: Props) {
  const [recipientId, setRecipientId] = useState("");
  const [done, setDone] = useState<{ moved: number; left: number } | null>(null);

  const { data: members = [] } = useWorkspaceMembers(workspaceId);
  const preview = useTransferPreview(kind, id, true);
  const transfer = useTransferOwnership(kind);

  const isFolder = kind !== "whiteboard";
  // A single item needs no inventory — counting one thing is noise.
  const counts = isFolder && preview.data ? preview.data : null;

  const candidates = members.filter(
    (m) => m.isActive && m.status === "active" && m.userId !== currentOwnerId,
  );

  if (done) {
    return (
      <Shell title="Transferred" onClose={onClose}>
        <p className="text-sm text-text">
          {done.moved} item{done.moved === 1 ? "" : "s"} now belong{done.moved === 1 ? "s" : ""} to
          their new owner.
        </p>
        {done.left > 0 && (
          // Never silent: a partial handover reported as complete is worse than
          // a refusal, because the person walks away believing it all moved.
          <p className="text-xs text-warning mt-2">
            {done.left} item{done.left === 1 ? "" : "s"} stayed behind — they belong to someone
            else, and only their owner can hand them over.
          </p>
        )}
        <p className="text-xs text-text-muted mt-2">
          You keep editor access. You can remove it yourself from the sharing list whenever you
          like.
        </p>
        <button
          type="button"
          onClick={onClose}
          className="mt-4 px-3 py-1.5 text-xs bg-accent hover:bg-accent-hover text-white rounded"
        >
          Done
        </button>
      </Shell>
    );
  }

  return (
    <Shell title={`Transfer "${title}"`} onClose={onClose}>
      <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">
        New owner
      </label>
      <select
        value={recipientId}
        onChange={(e) => setRecipientId(e.target.value)}
        className="w-full px-2 py-1.5 text-xs bg-bg border border-border rounded text-text"
      >
        <option value="">Choose a member…</option>
        {candidates.map((m) => (
          <option key={m.userId} value={m.userId}>
            {personName(m.user)}
          </option>
        ))}
      </select>

      {counts && (
        <p className="text-[11px] text-text-muted mt-2">
          About {counts.movedCount} item{counts.movedCount === 1 ? "" : "s"} will move
          {counts.leftBehindCount > 0 && (
            <>
              , and {counts.leftBehindCount} owned by other people will stay where they are
            </>
          )}
          . {/* Stated as an estimate on purpose: the server computes these
                outside the transaction that does the work, so they can shift. */}
          <span className="italic">Estimated — the result will confirm what actually moved.</span>
        </p>
      )}

      <p className="text-[11px] text-text-muted mt-2">
        You keep editor access afterwards, until you remove it yourself.
      </p>

      {transfer.isError && (
        <p className="text-xs text-danger mt-2">
          {(transfer.error as Error)?.message ?? "Could not transfer — try again."}
        </p>
      )}

      <div className="flex items-center gap-2 mt-4">
        <button
          type="button"
          disabled={!recipientId || transfer.isPending}
          onClick={() => {
            transfer.mutate(
              { id, recipientId },
              {
                onSuccess: (r) => setDone({ moved: r.movedCount, left: r.leftBehindCount }),
              },
            );
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent hover:bg-accent-hover text-white rounded disabled:opacity-50"
        >
          {transfer.isPending ? <Loader2 size={12} className="animate-spin" /> : <UserCheck size={12} />}
          {transfer.isPending ? "Transferring…" : "Transfer"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1.5 text-xs text-text-muted hover:text-text"
        >
          Cancel
        </button>
      </div>
    </Shell>
  );
}

function Shell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-sm bg-surface border border-border rounded-lg p-4">
        <div className="flex items-start justify-between mb-3">
          <h2 className="text-sm font-semibold text-text truncate">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-text-muted hover:text-text">
            <X size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
