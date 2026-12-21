"use client";

/**
 * ActionDropZone — modal asking the author to pick source (and optionally
 * target) stages for a chosen action type. Feature 054.
 *
 * Replaces a full canvas drag-and-drop drop zone for the initial cut: the
 * author picks the action from the palette, then this modal collects the
 * source/target. The result is appended to the template's actions[] array.
 */

import { useState } from "react";
import { Loader2, X } from "lucide-react";
import type { FormProcessActionType, StageActionDef } from "@axon/shared-types";

type StageOption = { ref: string; label: string };

type Props = {
  open: boolean;
  actionType: FormProcessActionType | null;
  stages: StageOption[];
  triggerStageRef: string;
  existingActions: StageActionDef[];
  onClose: () => void;
  onSubmit: (def: StageActionDef) => Promise<void> | void;
};

export function ActionDropZone({ open, actionType, stages, triggerStageRef, existingActions, onClose, onSubmit }: Props) {
  const [sourceRef, setSourceRef] = useState("");
  const [targetRef, setTargetRef] = useState("");
  const [label, setLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open || !actionType) return null;

  const needsTarget = actionType === "request" || actionType === "review";
  const sourceCandidates = actionType === "review"
    ? stages.filter((s) => s.ref !== triggerStageRef) // VAL-5
    : stages;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!sourceRef) {
      setError("Pick a source stage.");
      return;
    }
    if (needsTarget && !targetRef) {
      setError("Pick a target stage.");
      return;
    }
    if (needsTarget && targetRef === sourceRef) {
      setError("Target must differ from source.");
      return;
    }
    const def: StageActionDef = {
      id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sourceStageRef: sourceRef,
      ...(needsTarget ? { targetStageRef: targetRef } : {}),
      actionType,
      label: label.trim() || undefined,
      position: existingActions.filter((a) => a.sourceStageRef === sourceRef).length,
    };
    try {
      setSubmitting(true);
      await onSubmit(def);
      // reset
      setSourceRef("");
      setTargetRef("");
      setLabel("");
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center" onClick={onClose}>
      <div
        className="w-full max-w-md mx-4 bg-surface border border-border rounded-lg shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-3 border-b border-border flex items-center gap-2">
          <h2 className="text-sm font-semibold text-text flex-1">
            Add {actionType} button
          </h2>
          <button type="button" onClick={onClose} className="text-text-muted hover:text-text">
            <X size={16} />
          </button>
        </header>
        <form onSubmit={handleSubmit} className="p-4 space-y-3">
          <div>
            <label className="block text-xs font-medium text-text mb-1">Source stage *</label>
            <select
              value={sourceRef}
              onChange={(e) => setSourceRef(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent"
              autoFocus
            >
              <option value="">— select —</option>
              {sourceCandidates.map((s) => (
                <option key={s.ref} value={s.ref}>
                  {s.label} ({s.ref})
                </option>
              ))}
            </select>
            {actionType === "review" && (
              <p className="text-[10px] text-text-muted mt-1">
                Trigger stage excluded — Review needs a previous step.
              </p>
            )}
          </div>
          {needsTarget && (
            <div>
              <label className="block text-xs font-medium text-text mb-1">Target stage *</label>
              <select
                value={targetRef}
                onChange={(e) => setTargetRef(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent"
              >
                <option value="">— select —</option>
                {stages.filter((s) => s.ref !== sourceRef).map((s) => (
                  <option key={s.ref} value={s.ref}>
                    {s.label} ({s.ref})
                  </option>
                ))}
              </select>
              {actionType === "request" && (
                <p className="text-[10px] text-text-muted mt-1">
                  Must have a forward edge from source to target.
                </p>
              )}
              {actionType === "review" && (
                <p className="text-[10px] text-text-muted mt-1">
                  Must have a back edge from source to target.
                </p>
              )}
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-text mb-1">Label (optional)</label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={`e.g. "${defaultLabelFor(actionType)}"`}
              maxLength={100}
              className="w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent"
            />
          </div>
          {error && (
            <div className="text-xs text-danger border border-danger/30 bg-danger/5 rounded p-2">
              {error}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
            >
              {submitting && <Loader2 size={12} className="animate-spin" />} Add
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function defaultLabelFor(t: FormProcessActionType): string {
  switch (t) {
    case "request": return "Request";
    case "review": return "Send for review";
    case "cancel": return "Cancel";
    case "reject": return "Reject";
    case "complete": return "Complete";
  }
}
