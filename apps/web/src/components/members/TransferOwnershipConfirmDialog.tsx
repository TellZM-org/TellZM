"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Loader2, X } from "lucide-react";
import { DialogContent } from "../ui/DialogContent";

type TransferOwnershipConfirmDialogProps = {
  /** The member who would become OWNER. Null = closed. */
  targetName: string | null;
  /** The transfer request is in flight. */
  pending: boolean;
  /** Error from the confirmed transfer, shown inside the dialog. */
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Transfer-ownership confirmation (spec 078 phase 8, R35): the workspace
 * owner hands the workspace to an active member. Names the person and says
 * plainly that the current owner becomes an admin.
 */
export function TransferOwnershipConfirmDialog({
  targetName,
  pending,
  error,
  onConfirm,
  onCancel,
}: TransferOwnershipConfirmDialogProps) {
  return (
    <Dialog.Root
      open={targetName !== null}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-[100]" />
        <DialogContent
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-[100] p-6 focus:outline-none"
          aria-describedby="transfer-ownership-desc"
        >
          <div className="flex items-start justify-between gap-3 mb-3">
            <Dialog.Title className="text-base font-semibold text-text">
              Transfer ownership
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

          <Dialog.Description
            id="transfer-ownership-desc"
            className="text-sm text-text-muted space-y-2"
          >
            <p>
              Make <span className="font-medium text-text">{targetName ?? ""}</span> the
              owner of this workspace?
            </p>
            <p>
              You will become a workspace admin. There can only be one owner at a
              time, and you can be made owner again by transfer.
            </p>
          </Dialog.Description>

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
              onClick={onConfirm}
              disabled={pending}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {pending && <Loader2 size={14} className="animate-spin" aria-hidden />}
              {pending ? "Transferring…" : "Transfer ownership"}
            </button>
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
