import type { AccessLoss, ConfirmLeavingInput } from "@axon/shared-types";
import { ApiError } from "./api-client";

/**
 * Changes that take projects away from people (spec 086, FR-012). The server does not save such a change at once: it
 * answers 409 `ACCESS_LOSS` with who loses what. `confirmAccessLoss` shows that in `AccessLossDialog`, which the app's
 * providers mount once, and sends the same change again when the person agrees. The hooks call it, so a screen that uses
 * them cannot forget the question.
 */

/** The person looked at the overview and kept things as they are. Nothing was saved, and nothing went wrong. */
export class AccessLossCancelled extends Error {
  constructor() {
    super("Cancelled");
    this.name = "AccessLossCancelled";
  }
}

/** The text of a failed change, or null when there is nothing to report. */
export function changeErrorText(error: unknown, fallback: string): string | null {
  if (!error || error instanceof AccessLossCancelled) return null;
  return error instanceof ApiError ? error.message : fallback;
}

function accessLossOf(error: unknown): AccessLoss | null {
  if (!(error instanceof ApiError) || error.code !== "ACCESS_LOSS") return null;
  const details = error.details as Partial<AccessLoss> | null | undefined;
  // Without a readable overview there is nothing to agree to: it stays an ordinary refusal.
  if (!details || typeof details.fingerprint !== "string") return null;
  if (!Array.isArray(details.people) || !Array.isArray(details.projects)) return null;
  return {
    fingerprint: details.fingerprint,
    people: details.people,
    projects: details.projects,
    hiddenProjects: details.hiddenProjects ?? 0,
  };
}

export type PendingAccessLoss = {
  id: number;
  loss: AccessLoss;
  /** The person agreed to an earlier overview, and something changed before it was saved. */
  changed: boolean;
  /** Agreed, and being saved. */
  saving: boolean;
  /** Where the focus was when the change was made; it goes back there. */
  returnFocus: HTMLElement | null;
};

type Waiting = PendingAccessLoss & { answer: (yes: boolean) => void };

let queue: Waiting[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

function set(next: Waiting[]): void {
  queue = next;
  for (const listener of Array.from(listeners)) listener();
}

function show(entry: Omit<Waiting, "answer" | "saving">): Promise<boolean> {
  return new Promise((resolve) => {
    const shown: Waiting = { ...entry, saving: false, answer: resolve };
    const known = queue.some((waiting) => waiting.id === entry.id);
    set(known ? queue.map((waiting) => (waiting.id === entry.id ? shown : waiting)) : [...queue, shown]);
  });
}

/** The overview shown now, or null (the same object until it changes). */
export function currentAccessLoss(): PendingAccessLoss | null {
  return queue[0] ?? null;
}

export function subscribeAccessLoss(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function answerAccessLoss(id: number, yes: boolean): void {
  const waiting = queue.find((entry) => entry.id === id);
  if (!waiting || waiting.saving) return;
  if (yes) set(queue.map((entry) => (entry.id === id ? { ...entry, saving: true } : entry)));
  waiting.answer(yes);
}

/**
 * Sends a change and asks first when people would lose projects. `send` gets the confirmation to add to the request:
 * nothing the first time. Rejects with `AccessLossCancelled` when the person says no.
 */
export async function confirmAccessLoss<T>(send: (confirmation: { confirmAccessLoss?: string }) => Promise<T>): Promise<T> {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
  const id = (lastId += 1);
  let confirmation: { confirmAccessLoss?: string } = {};
  try {
    for (;;) {
      try {
        return await send(confirmation);
      } catch (error) {
        const loss = accessLossOf(error);
        if (loss === null) throw error;
        const changed = confirmation.confirmAccessLoss !== undefined;
        if (!(await show({ id, loss, changed, returnFocus }))) throw new AccessLossCancelled();
        confirmation = { confirmAccessLoss: loss.fingerprint };
      }
    }
  } finally {
    if (queue.some((entry) => entry.id === id)) set(queue.filter((entry) => entry.id !== id));
  }
}

/** The confirmation of a DELETE stands in the address. */
export function withConfirmation(path: string, confirmation: ConfirmLeavingInput): string {
  const given = Object.entries(confirmation).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return given.length === 0 ? path : `${path}?${new URLSearchParams(given)}`;
}
