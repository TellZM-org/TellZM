/**
 * Work kept on the person's behalf that is not stored yet (the page editor's
 * savers, spec 079), for code that ends the session: the app's sign-out asks
 * first while any is pending. Free of the editor's code (only the question
 * store), so the top bar can use it without loading the editor.
 */
import { ask } from "./question";

type UnsavedWork = { pending: () => boolean; discard: () => void };

const sources = new Set<UnsavedWork>();

/** Registers a source of unsaved work; returns the unregister. */
export function registerUnsavedWork(source: UnsavedWork): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

export function hasUnsavedWork(): boolean {
  for (const source of sources) if (source.pending()) return true;
  return false;
}

export const SIGN_OUT_CONFIRM = "Your latest changes are not saved. Sign out anyway and lose them?";

/**
 * Before the app's own sign-out: true when it may go ahead. With nothing
 * pending it does not ask; otherwise it asks in the app's question dialog
 * (`question.ts`, T102), and a yes drops what is pending so that leaving does
 * not ask again. What is pending is judged again after the answer: work
 * stored meanwhile is not dropped.
 */
export async function confirmDiscardingUnsavedWork(
  message: string = SIGN_OUT_CONFIRM,
  words: { title: string; confirm: string } = { title: "Sign out?", confirm: "Sign out" },
): Promise<boolean> {
  if (!hasUnsavedWork()) return true;
  const yes = await ask({ ...words, message, cancel: "Keep editing", tone: "danger" });
  if (!yes) return false;
  for (const source of Array.from(sources)) source.discard();
  return true;
}
