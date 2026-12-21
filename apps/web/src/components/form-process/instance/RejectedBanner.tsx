"use client";

import { AlertOctagon, Loader2, RotateCcw } from "lucide-react";
import { useResumeRejected } from "../../../hooks/useResumeRejected";
import { useMemberNames } from "../../../hooks/useWorkspace";

export type TransitionEntry = { kind: string; actionType?: string; byUserId?: string; firedAt: string; reason?: string };

type Props = {
  instanceId: string;
  workspaceId: string;
  transitionLog: TransitionEntry[];
  /** Only the person who started the process can take it up again. */
  mayResume: boolean;
};

/** Stands above a rejected process: who rejected it and why, and the way to go on. */
export function RejectedBanner({ instanceId, workspaceId, transitionLog, mayResume }: Props) {
  const resume = useResumeRejected(instanceId);
  const names = useMemberNames(workspaceId);
  const rejection = [...transitionLog].reverse().find((t) => t.actionType === "reject");

  return (
    <section className="border border-danger/30 bg-danger/5 rounded-lg p-4 flex items-start gap-3">
      <AlertOctagon size={18} className="text-danger shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 space-y-2">
        <h2 className="text-sm font-semibold text-text">Process rejected</h2>
        {rejection && (
          <p className="text-xs text-text-muted">
            {names[rejection.byUserId ?? ""] ?? "A reviewer"} rejected it on {new Date(rejection.firedAt).toLocaleString()}
            {rejection.reason && ":"}
          </p>
        )}
        {rejection?.reason && <p className="text-xs text-text whitespace-pre-wrap">{rejection.reason}</p>}
        {resume.error && <p role="alert" className="text-xs text-danger">{resume.error.message}</p>}
        {mayResume ? (
          <button
            type="button"
            onClick={() => resume.mutate()}
            disabled={resume.isPending}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
          >
            {resume.isPending ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
            Resume process
          </button>
        ) : (
          <p className="text-xs text-text-muted">The person who started the process can resume it.</p>
        )}
      </div>
    </section>
  );
}
