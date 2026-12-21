"use client";

import { useId, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

// The reason dialog for a rejection (spec 080, T104, contracts/api.md: reason 1..500 characters).
// Radix keeps focus inside while it is open and returns it to the button that opened it.

export const REASON_MAX = 500;

/** A reason is required, and at most 500 characters once trimmed. */
export function reasonProblem(reason: string): string | null {
  const trimmed = reason.trim();
  if (trimmed === "") return "Say why this is rejected, so the owner knows what to change.";
  if (trimmed.length > REASON_MAX) return `The reason is ${trimmed.length} characters. The limit is ${REASON_MAX}.`;
  return null;
}

export type RejectApprovalDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflowName: string;
  /** True while the rejection is being sent; the buttons wait for it. */
  submitting: boolean;
  onConfirm: (reason: string) => void;
};

export function RejectApprovalDialog({ open, onOpenChange, workflowName, submitting, onConfirm }: RejectApprovalDialogProps) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const fieldId = useId();
  const problem = reasonProblem(reason);
  const shownProblem = tried ? problem : null;

  const close = (next: boolean) => {
    if (!next) {
      setReason("");
      setTried(false);
    }
    onOpenChange(next);
  };

  const submit = () => {
    setTried(true);
    if (problem !== null || submitting) return;
    onConfirm(reason.trim());
  };

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-surface p-6 shadow-xl">
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="text-lg font-semibold text-text">Reject “{workflowName}”?</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="Close" className="rounded p-1 text-text-muted hover:bg-surface-2 hover:text-text">
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-4 text-sm text-text-muted">
            The owner is told the reason. A version that was already approved keeps running.
          </Dialog.Description>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
            className="space-y-4"
          >
            <div>
              <label htmlFor={fieldId} className="mb-1.5 block text-sm font-medium text-text">
                Reason
              </label>
              <textarea
                id={fieldId}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={4}
                maxLength={REASON_MAX + 200}
                aria-invalid={shownProblem !== null}
                aria-describedby={`${fieldId}-count`}
                className="w-full resize-none rounded-md border border-border bg-bg px-3 py-2 text-sm text-text placeholder:text-text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/50"
              />
              <div className="mt-1 flex justify-between text-xs">
                <span className="text-danger" role={shownProblem !== null ? "alert" : undefined}>
                  {shownProblem ?? ""}
                </span>
                <span id={`${fieldId}-count`} className="text-text-muted">
                  {reason.trim().length} / {REASON_MAX}
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Dialog.Close asChild>
                <button type="button" className="rounded-md px-4 py-2 text-sm text-text-muted transition-colors hover:bg-surface-2 hover:text-text">
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-danger px-4 py-2 text-sm font-medium text-white transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Rejecting…" : "Reject"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
