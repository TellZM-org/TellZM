"use client";

import { useState, type RefObject } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Loader2, AlertTriangle } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import type { UnarchiveResult } from "@axon/shared-types";
import { api, ApiError } from "../../lib/api-client";
import { DialogContent } from "../ui/DialogContent";
import {
  restoreAccessTitle,
  restoreAccessDescription,
  restoreAccessWarning,
  restoredSummary,
  restoredReminder,
  unrestorableMembershipsNotice,
} from "../../lib/unarchive-copy";

type Props = {
  userId: string;
  userName: string;
  onClose: () => void;
  /** Called after a successful un-archive so the caller can refresh its user list. */
  onUnarchived?: () => void;
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
};

export function UnarchiveUserDialog({ userId, userName, onClose, onUnarchived, restoreFocusFallbackRef }: Props) {
  // Nothing to invalidate: the users page reads its list itself (fetchUsers) and does it again in onUnarchived.
  const unarchive = useMutation({
    mutationFn: () => api.post<UnarchiveResult>(`/admin/users/${userId}/unarchive`, {}),
    onSuccess: () => onUnarchived?.(),
  });

  const errorMessage =
    unarchive.error instanceof ApiError
      ? `${unarchive.error.message}${unarchive.error.code ? ` (${unarchive.error.code})` : ""}`
      : unarchive.error instanceof Error
        ? unarchive.error.message
        : null;

  return (
    <Dialog.Root open onOpenChange={(o) => !o && !unarchive.isPending && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <DialogContent
          restoreFocusFallbackRef={restoreFocusFallbackRef}
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg bg-surface border border-border rounded-lg shadow-2xl z-50 max-h-[85vh] overflow-y-auto flex flex-col"
        >
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-text">
              {restoreAccessTitle(userName)}
            </Dialog.Title>
            <button
              type="button"
              onClick={onClose}
              disabled={unarchive.isPending}
              className="text-text-muted hover:text-text disabled:opacity-50"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          <div className="p-4 space-y-3">
            {!unarchive.isSuccess && (
              <>
                <Dialog.Description className="text-xs text-text-muted">
                  {restoreAccessDescription(userName)}
                </Dialog.Description>

                <div className="flex items-start gap-2 text-xs text-text bg-surface-2 border border-border rounded p-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5 text-warning" />
                  <span>{restoreAccessWarning(userName)}</span>
                </div>
              </>
            )}

            {errorMessage && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            {unarchive.isSuccess && (
              <div className="space-y-1 text-sm">
                <p className="text-text">Access restored for {userName}.</p>
                <p className="text-text-muted">
                  {restoredSummary(unarchive.data.workspacesRestored, unarchive.data.companiesRestored)}
                </p>
                <p className="text-text-muted">{restoredReminder()}</p>
                {unarchive.data.unrestorableMemberships > 0 && (
                  <div className="flex items-start gap-2 text-xs text-text bg-surface-2 border border-border rounded p-2 mt-2">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5 text-warning" />
                    <span>{unrestorableMembershipsNotice(unarchive.data.unrestorableMemberships)}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="px-4 py-3 border-t border-border flex justify-end gap-2">
            {unarchive.isSuccess ? (
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover"
              >
                Close
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={unarchive.isPending}
                  className="px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => unarchive.mutate()}
                  disabled={unarchive.isPending}
                  aria-busy={unarchive.isPending}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {unarchive.isPending && <Loader2 size={12} className="animate-spin" />}
                  {unarchive.isPending ? "Restoring…" : "Restore access"}
                </button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
