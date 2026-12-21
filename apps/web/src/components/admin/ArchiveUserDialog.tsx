"use client";

import { useState, type RefObject } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Loader2, AlertTriangle } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { Holdings, CategoryOutcome, ArchiveResult } from "@axon/shared-types";
import {
  CATEGORY_ORDER,
  CATEGORY_LABELS,
  orphanNotice,
  type CategoryKey,
} from "../../lib/archive-categories";
import { api, ApiError } from "../../lib/api-client";
import { RecipientPicker } from "./RecipientPicker";
import { DialogContent } from "../ui/DialogContent";

type Row = { checked: boolean; toUserId: string };

const EMPTY_ROWS: Record<CategoryKey, Row> = Object.fromEntries(
  CATEGORY_ORDER.map((k) => [k, { checked: false, toUserId: "" }]),
) as Record<CategoryKey, Row>;

type Props = {
  userId: string;
  userName: string;
  onClose: () => void;
  /** Called after a successful archive so the caller can refresh its user list. */
  onArchived?: () => void;
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
};

export function ArchiveUserDialog({ userId, userName, onClose, onArchived, restoreFocusFallbackRef }: Props) {
  // Nothing is pre-ticked and no recipient is pre-filled — orphaning must be
  // a choice the admin makes, never a default they fall into.
  const [rows, setRows] = useState<Record<CategoryKey, Row>>(EMPTY_ROWS);
  const qc = useQueryClient();

  const holdings = useQuery({
    queryKey: ["admin", "user-holdings", userId],
    queryFn: () => api.get<Holdings>(`/admin/users/${userId}/holdings`),
  });

  const archive = useMutation({
    mutationFn: () =>
      api.post<ArchiveResult>(`/admin/users/${userId}/archive`, {
        reassignments: CATEGORY_ORDER.filter((k) => rows[k].checked && rows[k].toUserId).map((k) => ({
          category: k,
          toUserId: rows[k].toUserId,
        })),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      onArchived?.();
    },
  });

  // A ticked row with no recipient is the one thing that blocks submit.
  const incomplete = CATEGORY_ORDER.filter((k) => rows[k].checked && !rows[k].toUserId);

  const setRow = (k: CategoryKey, patch: Partial<Row>) =>
    setRows((prev) => ({ ...prev, [k]: { ...prev[k], ...patch } }));

  const errorMessage =
    archive.error instanceof ApiError
      ? `${archive.error.message}${archive.error.code ? ` (${archive.error.code})` : ""}`
      : archive.error instanceof Error
        ? archive.error.message
        : null;

  return (
    <Dialog.Root open onOpenChange={(o) => !o && !archive.isPending && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <DialogContent
          restoreFocusFallbackRef={restoreFocusFallbackRef}
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg bg-surface border border-border rounded-lg shadow-2xl z-50 max-h-[85vh] overflow-y-auto flex flex-col"
        >
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-text">
              Archive {userName}
            </Dialog.Title>
            <button
              type="button"
              onClick={onClose}
              disabled={archive.isPending}
              className="text-text-muted hover:text-text disabled:opacity-50"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          <div className="p-4 space-y-4">
            <Dialog.Description className="text-xs text-text-muted">
              Archiving never deletes anything. Anything you don&apos;t hand over below stays
              exactly where it is, still attributed to {userName} as a former member.
            </Dialog.Description>

            {holdings.isLoading && (
              <p className="text-sm text-text-muted flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" /> Loading holdings…
              </p>
            )}
            {holdings.isError && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>
                  {holdings.error instanceof ApiError
                    ? holdings.error.message
                    : "Failed to load holdings"}
                </span>
              </div>
            )}

            {!archive.isSuccess && holdings.data && (
              <div className="space-y-2">
                {CATEGORY_ORDER.map((key) => {
                  const count = holdings.data?.[key] ?? 0;
                  const row = rows[key];
                  const disabled = count === 0;
                  return (
                    <div key={key} className="flex items-center gap-3 py-1">
                      <input
                        type="checkbox"
                        id={`archive-cat-${key}`}
                        disabled={disabled}
                        checked={row.checked}
                        onChange={(e) => setRow(key, { checked: e.target.checked, toUserId: e.target.checked ? row.toUserId : "" })}
                        className="shrink-0"
                      />
                      <label
                        htmlFor={`archive-cat-${key}`}
                        className={`flex-1 text-sm ${disabled ? "text-text-muted" : "text-text"}`}
                      >
                        {CATEGORY_LABELS[key]} <span className="text-text-muted">({count})</span>
                      </label>

                      {row.checked ? (
                        <RecipientPicker
                          departingUserId={userId}
                          departingUserName={userName}
                          label={`Recipient for ${CATEGORY_LABELS[key]}`}
                          value={row.toUserId}
                          onChange={(id) => setRow(key, { toUserId: id })}
                        />
                      ) : (
                        <span className="text-xs text-text-muted text-right max-w-[45%]">
                          {disabled ? "Nothing to reassign" : orphanNotice(userName)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {incomplete.length > 0 && (
              <p className="text-xs text-warning">
                Choose a recipient for: {incomplete.map((k) => CATEGORY_LABELS[k]).join(", ")}
              </p>
            )}

            {errorMessage && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            {archive.isSuccess && (
              <div className="space-y-2 text-sm">
                <p className="text-text">No content was deleted.</p>
                {archive.data.categories.map((c: CategoryOutcome) => (
                  <p key={c.category} className="text-text-muted">
                    {CATEGORY_LABELS[c.category]}: {c.reassigned} reassigned
                    {c.skipped > 0 && (
                      <>
                        {" — "}
                        {c.skipped} left with {userName}
                        {c.workspacesRecipientCannotReach.length > 0 && (
                          <>
                            {" "}
                            (the recipient may not have access to: {c.workspacesRecipientCannotReach.join(", ")} — this
                            is a best-effort hint, not a precise cause)
                          </>
                        )}
                      </>
                    )}
                  </p>
                ))}
                {archive.data.categories.length === 0 && (
                  <p className="text-text-muted">
                    Nothing was reassigned — everything stays with {userName} as a former member.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="px-4 py-3 border-t border-border flex justify-end gap-2">
            {archive.isSuccess ? (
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
                  disabled={archive.isPending}
                  className="px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => archive.mutate()}
                  disabled={incomplete.length > 0 || archive.isPending || !holdings.data}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {archive.isPending && <Loader2 size={12} className="animate-spin" />}
                  Archive user
                </button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
