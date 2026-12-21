/**
 * Who is signed in, for code that keeps work on someone's behalf outside React
 * (the page editor's savers, spec 079). Set by the auth bridge in
 * `providers.tsx`; `null` when nobody is signed in. A listener hears every
 * change after the first known value, with the last signed-in person before
 * it, so a sign-out can hold what was kept and a change of user can drop it.
 *
 * Deliberately free of dependencies: it is part of every page's bundle.
 */
/** `lastUser`: the last signed-in person before this change (null if there was none). */
type Listener = (owner: string | null, lastUser: string | null) => void;

let owner: string | null | undefined;
let lastUser: string | null = null;
const listeners = new Set<Listener>();

export function setSessionOwner(next: string | null): void {
  if (owner === next) return;
  const known = owner !== undefined;
  const before = lastUser;
  owner = next;
  if (next !== null) lastUser = next;
  if (!known) return;
  for (const listener of Array.from(listeners)) listener(next, before);
}

/** `undefined` until the auth state is known. */
export function sessionOwner(): string | null | undefined {
  return owner;
}

/** The last person who was signed in (also while nobody is now); null if nobody has been. */
export function lastSessionOwner(): string | null {
  return lastUser;
}

export function onSessionOwnerChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
