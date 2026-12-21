"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Loader2, X } from "lucide-react";
import { DialogContent } from "../ui/DialogContent";
import type { SoleOwnerCompany } from "@axon/shared-types";

type CloseAccountDialogProps = {
  open: boolean;
  /** The account email the person must type to confirm. */
  expectedEmail: string;
  /** The confirmed close is in flight. */
  pending: boolean;
  /** Error from the confirmed close, shown inside the dialog. */
  error: string | null;
  /** Companies that block closure (409 SOLE_OWNER) — listed with what to do. */
  blockingCompanies: SoleOwnerCompany[];
  onConfirm: (confirmEmail: string) => void;
  onCancel: () => void;
};

/**
 * Close-my-account confirmation (feature 078 T131): the person types their
 * email; a mismatch is refused with 400 VALIDATION before anything changes.
 * On 409 SOLE_OWNER the blocking companies are listed here with the way out.
 */
export function CloseAccountDialog({
  open,
  expectedEmail,
  pending,
  error,
  blockingCompanies,
  onConfirm,
  onCancel,
}: CloseAccountDialogProps) {
  const [confirmEmail, setConfirmEmail] = useState("");
  const matches = confirmEmail.trim().toLowerCase() === expectedEmail.trim().toLowerCase();

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        if (!o && !pending) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-[100]" />
        <DialogContent
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-[100] p-6 focus:outline-none"
          aria-describedby="close-account-desc"
        >
          <div className="flex items-start justify-between gap-3 mb-3">
            <Dialog.Title className="text-base font-semibold text-text">
              Close your account
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                onClick={onCancel}
                disabled={pending}
                className="text-text-muted hover:text-text p-1 rounded disabled:opacity-50"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <Dialog.Description id="close-account-desc" className="text-sm text-text-muted space-y-2">
            <p>
              This closes your account permanently: your profile is erased, your memberships end,
              and your personal workspace is scheduled for deletion. This cannot be undone.
            </p>
            {blockingCompanies.length > 0 && (
              <div className="border border-warning/40 bg-warning/10 rounded-md px-3 py-2 text-text">
                <p className="font-medium text-sm mb-1">These companies still need you as their only owner:</p>
                <ul className="list-disc list-inside text-sm space-y-0.5">
                  {blockingCompanies.map((c) => (
                    <li key={c.companyId}>{c.name}</li>
                  ))}
                </ul>
                <p className="mt-1 text-xs text-text-muted">
                  Each company needs another owner (transfer ownership to a member) or must be
                  deleted first, before your account can be closed.
                </p>
              </div>
            )}
            <p>
              Type <span className="text-text font-medium">{expectedEmail}</span> to confirm.
            </p>
          </Dialog.Description>

          <input
            type="email"
            value={confirmEmail}
            onChange={(e) => setConfirmEmail(e.target.value)}
            placeholder={expectedEmail}
            autoFocus
            disabled={pending}
            aria-label="Type your email to confirm"
            className="mt-3 w-full bg-surface-2 border border-border rounded-md px-3 py-2 text-sm text-text placeholder:text-text-muted disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent"
          />

          {error && (
            <p
              role="alert"
              className="mt-3 text-sm text-danger border border-danger/30 bg-danger/10 rounded-md px-3 py-2"
            >
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 mt-6">
            <button
              type="button"
              onClick={onCancel}
              disabled={pending}
              className="px-3 py-1.5 text-sm border border-border rounded-md hover:bg-surface-2 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(confirmEmail.trim())}
              disabled={pending || !matches}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-danger hover:opacity-90 rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
            >
              {pending && <Loader2 size={14} className="animate-spin" aria-hidden />}
              {pending ? "Closing…" : "Close my account"}
            </button>
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
