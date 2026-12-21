"use client";

/**
 * StageActionGroup — renders the configured action buttons for a node's
 * stage card at runtime. Feature 054.
 *
 * A form stage without configured buttons gets one that finishes it, so that
 * a process can never stand still there.
 */

import { useState } from "react";
import { ArrowRight, ArrowLeft, X, CheckCircle, AlertOctagon, Loader2 } from "lucide-react";
import type { FormProcessActionType, StageActionDef } from "@axon/shared-types";
import { useFormProcessAction } from "../../../hooks/useFormProcessAction";
import { ApiError } from "../../../lib/api-client";

const META: Record<FormProcessActionType, { label: string; icon: typeof ArrowRight; cls: string }> = {
  request: { label: "Request", icon: ArrowRight, cls: "bg-accent text-white hover:bg-accent-hover" },
  review: { label: "Send for review", icon: ArrowLeft, cls: "bg-warning/15 text-warning border border-warning/40 hover:bg-warning/25" },
  cancel: { label: "Cancel", icon: X, cls: "border border-border text-text-muted hover:text-danger hover:border-danger/40" },
  reject: { label: "Reject", icon: AlertOctagon, cls: "bg-danger/15 text-danger border border-danger/40 hover:bg-danger/25" },
  complete: { label: "Complete", icon: CheckCircle, cls: "bg-success text-white hover:bg-success/80" },
};

type Props = {
  instanceId: string;
  nodeRef: string;
  actions: StageActionDef[];
  onSuccess?: () => void;
  /** When set, runs before firing an action so working values are persisted first. */
  saveBeforeAction?: () => Promise<void>;
  /** The fields the person must fill in before the action can run. */
  onFieldsRefused?: (fieldKeys: string[]) => void;
};

const FINISH_STAGE = { id: "finish-stage", actionType: "request", label: "Complete stage" } as const;

export function StageActionGroup({
  instanceId,
  nodeRef,
  actions,
  onSuccess,
  saveBeforeAction,
  onFieldsRefused,
}: Props) {
  const configured = actions
    .filter((a) => a.sourceStageRef === nodeRef)
    .sort((a, b) => a.position - b.position);
  const buttons = configured.length > 0 ? configured : [FINISH_STAGE];
  const mut = useFormProcessAction(instanceId);
  const [reasonOpenFor, setReasonOpenFor] = useState<FormProcessActionType | null>(null);
  const [reason, setReason] = useState("");

  const [error, setError] = useState<string | null>(null);

  /** Saves the stage, then runs the action. True when both worked; otherwise the reason is on screen. */
  const fire = async (actionType: FormProcessActionType, withReason?: string): Promise<boolean> => {
    setError(null);
    try {
      await saveBeforeAction?.();
      await mut.mutateAsync({ actionType, nodeRef, reason: withReason });
    } catch (err) {
      const details = err instanceof ApiError ? (err.details as { fields?: string[] } | undefined) : undefined;
      if (details?.fields) onFieldsRefused?.(details.fields);
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
      return false;
    }
    onSuccess?.();
    return true;
  };

  const onClick = (actionType: FormProcessActionType) => {
    if (actionType === "cancel" || actionType === "reject") {
      setReasonOpenFor(actionType);
      setReason("");
    } else {
      void fire(actionType);
    }
  };

  return (
    <div className="space-y-2">
      {error && <div role="alert" className="text-xs text-danger">{error}</div>}
      <div className="flex flex-wrap items-center gap-2">
        {buttons.map((a) => {
          const m = META[a.actionType];
          const Icon = m.icon;
          return (
            <button
              key={a.id}
              type="button"
              onClick={() => onClick(a.actionType)}
              disabled={mut.isPending}
              className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded ${m.cls} disabled:opacity-50`}
            >
              {mut.isPending && reasonOpenFor === null ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Icon size={12} />
              )}
              {a.label || m.label}
            </button>
          );
        })}
      </div>
      {reasonOpenFor && (
        <div className="border border-border rounded p-3 bg-surface-2 space-y-2">
          <label className="block text-xs font-medium text-text">
            Reason (required, 1–500 chars)
          </label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={500}
            placeholder={
              reasonOpenFor === "cancel"
                ? "Why are you cancelling?"
                : "Why are you rejecting?"
            }
            className="w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent resize-y"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setReasonOpenFor(null);
                setReason("");
              }}
              className="px-2.5 py-1 text-xs text-text-muted hover:text-text"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!reason.trim()) return;
                if (!(await fire(reasonOpenFor, reason.trim()))) return;
                setReasonOpenFor(null);
                setReason("");
              }}
              disabled={!reason.trim() || mut.isPending}
              className="inline-flex items-center gap-1 px-3 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
            >
              {mut.isPending && <Loader2 size={12} className="animate-spin" />} Confirm
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
