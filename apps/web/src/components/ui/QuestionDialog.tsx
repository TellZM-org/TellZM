"use client";

/**
 * The app's question dialog (spec 079, T102): shows the question asked through
 * `lib/question.ts` and answers it. An alert dialog: it takes the focus to the
 * button that keeps things as they are, traps it while open, answers "no" on
 * Escape or a press outside, and gives the focus back to where it was.
 *
 * Mount it once with the app's providers. A second one mounted meanwhile (a
 * page outside the providers, a test) renders nothing while the first is up.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { answerQuestion, currentQuestion, subscribeQuestions } from "../../lib/question";

const hosts: object[] = [];
const hostListeners = new Set<() => void>();

function useIsFirstHost(): boolean {
  const [me] = useState(() => ({}));
  const [, rerender] = useState(0);
  useEffect(() => {
    hosts.push(me);
    const listener = () => rerender((n) => n + 1);
    hostListeners.add(listener);
    for (const other of Array.from(hostListeners)) other();
    return () => {
      hosts.splice(hosts.indexOf(me), 1);
      hostListeners.delete(listener);
      for (const other of Array.from(hostListeners)) other();
    };
  }, [me]);
  return hosts[0] === me;
}

export function QuestionHost() {
  const first = useIsFirstHost();
  const question = useSyncExternalStore(subscribeQuestions, currentQuestion, () => null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const shown = first ? question : null;

  if (shown === null) return null;
  const danger = shown.tone === "danger";
  const descriptionId = `question-${shown.id}-message`;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) answerQuestion(shown.id, false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/60" />
        <Dialog.Content
          role="alertdialog"
          aria-modal="true"
          aria-describedby={descriptionId}
          data-question-dialog=""
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancelRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = shown.returnFocus;
            if (target !== null && target.isConnected) target.focus({ preventScroll: true });
          }}
          className="fixed left-1/2 top-1/2 z-[100] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-surface p-6 shadow-2xl focus:outline-none"
        >
          <Dialog.Title className="mb-2 text-base font-semibold text-text">{shown.title}</Dialog.Title>
          <Dialog.Description id={descriptionId} className="text-sm text-text-muted">
            {shown.message}
          </Dialog.Description>
          <div className="mt-5 flex justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={() => answerQuestion(shown.id, false)}
              className="rounded-md border border-border bg-surface-2 px-4 py-2 text-sm font-medium text-text hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {shown.cancel ?? "Cancel"}
            </button>
            <button
              type="button"
              onClick={() => answerQuestion(shown.id, true)}
              className={`rounded-md px-4 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                danger ? "border border-danger/30 bg-danger/10 text-danger hover:bg-danger hover:text-white" : "bg-accent text-white hover:bg-accent-hover"
              }`}
            >
              {shown.confirm}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
