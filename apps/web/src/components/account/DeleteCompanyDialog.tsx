"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { DeleteCompanySubscriptionNotice } from "@edition/shell";
import { Loader2, X } from "lucide-react";
import { DialogContent } from "../ui/DialogContent";

type DeleteCompanyDialogProps = {
  open: boolean;
  companySlug: string;
  companyName: string;
  /** The confirmed delete is in flight. */
  pending: boolean;
  /** Error from the confirmed delete, shown inside the dialog. */
  error: string | null;
  /** True on 409 SUBSCRIPTION_ACTIVE — points at the billing settings. */
  subscriptionActive: boolean;
  billingSettingsHref: string;
  onConfirm: (confirmSlug: string) => void;
  onCancel: () => void;
};

/**
 * Delete-company confirmation (feature 078 T131): the company's owner types
 * the company slug to confirm; a mismatch is refused with 400 VALIDATION.
 * On 409 SUBSCRIPTION_ACTIVE the dialog says the subscription must be
 * cancelled first and links to the company's billing settings.
 */
export function DeleteCompanyDialog({
  open,
  companySlug,
  companyName,
  pending,
  error,
  subscriptionActive,
  billingSettingsHref,
  onConfirm,
  onCancel,
}: DeleteCompanyDialogProps) {
  const [confirmSlug, setConfirmSlug] = useState("");
  const matches = confirmSlug === companySlug;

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
          aria-describedby="delete-company-desc"
        >
          <div className="flex items-start justify-between gap-3 mb-3">
            <Dialog.Title className="text-base font-semibold text-text">
              Delete {companyName}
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

          <Dialog.Description id="delete-company-desc" className="text-sm text-text-muted space-y-2">
            <p>
              This deletes the company and all of its workspaces. Members lose access immediately.
              The data is kept for 30 days, then removed for good.
            </p>
            {subscriptionActive && (
              <DeleteCompanySubscriptionNotice billingSettingsHref={billingSettingsHref} />
            )}
            <p>
              Type <span className="text-text font-mono">{companySlug}</span> to confirm.
            </p>
          </Dialog.Description>

          <input
            type="text"
            value={confirmSlug}
            onChange={(e) => setConfirmSlug(e.target.value)}
            placeholder={companySlug}
            autoFocus
            disabled={pending}
            aria-label="Type the company slug to confirm"
            className="mt-3 w-full bg-surface-2 border border-border rounded-md px-3 py-2 text-sm text-text font-mono placeholder:text-text-muted disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent"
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
              onClick={() => onConfirm(confirmSlug)}
              disabled={pending || !matches}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-danger hover:opacity-90 rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
            >
              {pending && <Loader2 size={14} className="animate-spin" aria-hidden />}
              {pending ? "Deleting…" : "Delete company"}
            </button>
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
