"use client";

/**
 * PrefillAcceptBanner — locked-form banner shown on instance-side stages
 * when there are unaccepted pre-fills carried over from the trigger user's draft.
 *
 * Spec: 053-draft-trigger-flow (FR-013a, FR-014, US1-engine-wiring/Phase 11).
 */
import { Loader2, ShieldCheck } from "lucide-react";

type Props = {
  triggerUserName: string | null;
  draftedAt: string;
  onAccept: () => void;
  pending: boolean;
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

export function PrefillAcceptBanner({ triggerUserName, draftedAt, onAccept, pending }: Props) {
  return (
    <div className="border border-accent/30 bg-accent/5 rounded p-3 mb-4">
      <div className="flex items-start gap-3">
        <ShieldCheck size={18} className="text-accent flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-text">Pre-filled by another user — please review</h3>
          <p className="text-xs text-text-muted mt-0.5">
            This stage was pre-filled by <strong className="font-medium text-text">{triggerUserName ?? "the trigger user"}</strong> on{" "}
            <strong className="font-medium text-text">{fmtDate(draftedAt)}</strong> when they launched the instance.
            Review the values, then click <em>Accept pre-fills</em> to unlock the form for editing or submission.
          </p>
          <button
            type="button"
            onClick={onAccept}
            disabled={pending}
            className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-60"
          >
            {pending ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />}
            Accept pre-fills
          </button>
        </div>
      </div>
    </div>
  );
}
