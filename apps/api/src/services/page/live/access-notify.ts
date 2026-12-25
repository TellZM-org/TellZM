/**
 * How the services that change who may see or edit a page tell the page room
 * (spec 079).
 *
 * Services must not import the socket plugin, so the room installs hooks here
 * when the realtime layer starts and removes them when it stops. With realtime
 * off nothing is installed and every notify function does nothing.
 *
 * Two questions can be asked of the room:
 *  - `page`: something about this page changed (a permission, deleted, restored,
 *    moved): every socket in the page's room is asked again;
 *  - `user`: something about this user changed (removed from a workspace, a
 *    role, archived, account closed): every page room the user's sockets are in,
 *    in this process, is asked again for that user's sockets.
 *
 * Every notification is advisory: it is called after the write has been
 * committed, is not awaited, and whatever it does (throw, reject) never reaches
 * the caller. A room that misses one still re-checks every socket within 5 minutes.
 */

export type AccessChangedHooks = {
  page?: (pageId: string) => Promise<void> | void;
  user?: (userId: string) => Promise<void> | void;
};

let hooks: AccessChangedHooks | null = null;
/** The live rooms of boards: a board on a page follows the page. Gets the person, or null when a page changed. */
let boardHook: ((userId: string | null) => void) | null = null;

/** Installs (or, with null, removes) the hooks; one room per process. */
export function setAccessChangedHooks(next: AccessChangedHooks | null): void {
  hooks = next;
}

export function setBoardAccessHook(next: ((userId: string | null) => void) | null): void {
  boardHook = next;
}

/** True while `candidate` is the installed set (a stopping room removes only its own). */
export function isAccessChangedHooks(candidate: AccessChangedHooks): boolean {
  return hooks === candidate;
}

function call<T>(hook: ((arg: T) => Promise<void> | void) | undefined, arg: T): void {
  if (!hook) return;
  try {
    const result = hook(arg);
    if (result instanceof Promise) result.catch(() => undefined);
  } catch {
    // advisory: a failing notification must not fail the write it follows
  }
}

export function notifyPageAccessChanged(pageId: string): void {
  call(hooks?.page, pageId);
  boardHook?.(null);
}

export function notifyPagesAccessChanged(pageIds: Iterable<string>): void {
  for (const pageId of pageIds) notifyPageAccessChanged(pageId);
}

export function notifyUserAccessChanged(userId: string): void {
  call(hooks?.user, userId);
  boardHook?.(userId);
}

/**
 * The same question, for a caller that closes the user's sockets next (services/access-cutoff.service.ts):
 * settles once the room has told them they lost the page. Never rejects.
 */
export async function userAccessRechecked(userId: string): Promise<void> {
  try {
    await hooks?.user?.(userId);
  } catch {
    // advisory, like the others
  }
}
