"use client";

import { useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { LEAVES_WORKSPACES, type ConfirmLeavingInput, type LeavesWorkspaces } from "@axon/shared-types";
import { AccessLossCancelled, confirmAccessLoss } from "../../lib/access-loss";
import { ApiError } from "../../lib/api-client";

/**
 * Whoever leaves a company leaves its workspaces too (spec 088). The server does not do that at once: it answers 409
 * `LEAVES_WORKSPACES` with the list. `send` runs again with the confirmation when the person agrees; projects that close
 * to others are asked after that, as with every change. Render `dialog` on the page.
 */

type Question = { details: LeavesWorkspaces; changed: boolean; answer: (yes: boolean) => void };

function listOf(error: unknown): LeavesWorkspaces | null {
  if (!(error instanceof ApiError) || error.code !== LEAVES_WORKSPACES) return null;
  const details = error.details as Partial<LeavesWorkspaces> | null | undefined;
  if (typeof details?.fingerprint !== "string" || !Array.isArray(details.workspaces)) return null;
  return { fingerprint: details.fingerprint, workspaces: details.workspaces };
}

export function useLeavingCompany(texts: { title: string; note: string; confirm: string }) {
  const [question, setQuestion] = useState<Question | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  /** Rejects with `AccessLossCancelled` when the person says no. */
  const leave = async <T,>(send: (confirmation: ConfirmLeavingInput) => Promise<T>): Promise<T> => {
    let confirmWorkspaces: string | undefined;
    for (;;) {
      try {
        return await confirmAccessLoss((access) => send(confirmWorkspaces === undefined ? access : { ...access, confirmWorkspaces }));
      } catch (error) {
        const details = listOf(error);
        if (details === null) throw error;
        const changed = confirmWorkspaces !== undefined;
        const yes = await new Promise<boolean>((answer) => setQuestion({ details, changed, answer }));
        setQuestion(null);
        if (!yes) throw new AccessLossCancelled();
        confirmWorkspaces = details.fingerprint;
      }
    }
  };

  const dialog = question && (
    <Dialog.Root open onOpenChange={(open) => !open && question.answer(false)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/60" />
        <Dialog.Content
          role="alertdialog"
          aria-modal="true"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancelRef.current?.focus();
          }}
          className="fixed left-1/2 top-1/2 z-[100] flex max-h-[85vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-border bg-surface p-6 shadow-2xl focus:outline-none"
        >
          <Dialog.Title className="mb-2 text-base font-semibold text-text">{texts.title}</Dialog.Title>
          <Dialog.Description className="text-sm text-text-muted">{texts.note}</Dialog.Description>
          {question.changed && (
            <p role="status" className="mt-3 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
              Something changed in the meantime, and nothing was saved. This is the new list.
            </p>
          )}
          <ul
            tabIndex={0}
            aria-label="Workspaces"
            className="mt-4 min-h-0 flex-1 divide-y divide-border overflow-y-auto rounded-md border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {question.details.workspaces.map(({ id, name, becomesYours }) => (
              <li key={id} className="px-3 py-2 text-sm text-text break-words">
                {name}
                {becomesYours && <span className="block text-xs text-warning">Nobody else owns it. You become its owner.</span>}
              </li>
            ))}
          </ul>
          <div className="mt-5 flex justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={() => question.answer(false)}
              className="rounded-md border border-border bg-surface-2 px-4 py-2 text-sm font-medium text-text hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => question.answer(true)}
              className="rounded-md bg-danger px-4 py-2 text-sm font-medium text-white hover:bg-danger/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {texts.confirm}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );

  return { leave, dialog };
}
