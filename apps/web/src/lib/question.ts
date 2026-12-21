/**
 * One question to the person at a time, answered in the app's own dialog
 * (spec 079, T102), instead of the browser's `window.confirm`: the page
 * editor's Reload after a stop, the sign-out with text not stored, and the
 * deletion of a form with submissions.
 *
 * `ask` resolves true for the confirming answer and false for the other one
 * (Cancel, Escape, a press outside). Questions asked while one is shown wait
 * their turn. The dialog itself is `QuestionHost` (`components/ui/QuestionDialog.tsx`),
 * mounted by the app's providers; until one is mounted a question waits.
 *
 * Dependency-free, so code outside React (the sign-out guard) can ask.
 */
export type Question = {
  title: string;
  message: string;
  /** The confirming button, e.g. "Reload". */
  confirm: string;
  /** The other button; "Cancel" when not given. */
  cancel?: string;
  /** `danger`: the confirming answer loses something. */
  tone?: "danger" | "default";
};

/** `returnFocus`: where the focus was when the question was asked; it goes back there after the answer. */
export type PendingQuestion = Question & { id: number; returnFocus: HTMLElement | null };

type Waiting = PendingQuestion & { resolve: (yes: boolean) => void };

let queue: Waiting[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of Array.from(listeners)) listener();
}

/** Asks the person; resolves with their answer. */
export function ask(question: Question): Promise<boolean> {
  return new Promise((resolve) => {
    lastId += 1;
    const active = typeof document === "undefined" ? null : document.activeElement;
    const returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
    queue = [...queue, { ...question, id: lastId, returnFocus, resolve }];
    emit();
  });
}

/** The question shown now, or null (the same object until it changes). */
export function currentQuestion(): PendingQuestion | null {
  return queue[0] ?? null;
}

/** The person answered the question with this id. */
export function answerQuestion(id: number, yes: boolean): void {
  const first = queue[0];
  if (first === undefined || first.id !== id) return;
  queue = queue.slice(1);
  emit();
  first.resolve(yes);
}

export function subscribeQuestions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
