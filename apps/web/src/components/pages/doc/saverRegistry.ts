"use client";

/**
 * Every page saver of this tab, by page, outside React (spec 079, phase 6 fix
 * round 1, C3).
 *
 * A saver is created for an editable editor built from a fresh answer, and is
 * kept here while an editor is attached to it or while it holds something not
 * stored. So, on every page of the app:
 * - while any saver is pending, closing or reloading the tab asks first;
 * - the `online` event retries every Offline saver, and each saver's own retry
 *   timer goes on after its editor closed;
 * - a hidden or closing tab sends what every saver has pending (`keepalive`);
 * - a tab that gets the focus back tries at once a save whose sign-in ended
 *   (T101): the person may have signed in in another tab.
 * A saver with nothing pending and no editor leaves; a saver is kept only from
 * the moment an editor attaches (one made but never attached is not kept,
 * R6). Without a signed-in person every saver is suspended: nothing is sent,
 * its text stays pending and leaving asks; the same person back resumes them,
 * another person drops them (R4). Nothing of one user is ever sent as
 * another. The app's own sign-out asks first while any is pending
 * (`lib/unsaved-work.ts`). The page id is the saver's own (`DocumentSaver.pageId`); nothing
 * here reads it from a later render.
 *
 * Who may build an editor of a page, and from what, is `PageDocEditor`'s
 * concern; this file answers its two questions: is there a saver of this page
 * still pending (`pendingSaverOf`), and what is the highest version this tab
 * has stored for the page (`storedVersionOf`: an answer older than that is
 * stale).
 */
import { lastSessionOwner, onSessionOwnerChange, sessionOwner } from "../../../lib/session-owner";
import { registerUnsavedWork } from "../../../lib/unsaved-work";
import { DocumentSaver } from "./usePageDocumentSave";
import type { DocumentSaverOptions, EditorBinding } from "./usePageDocumentSave";

type Entry = { attached: number; unsubscribe: () => void };

const entries = new Map<DocumentSaver, Entry>();
const storedVersions = new Map<string, number>();
let listening = false;

function anyPending(): boolean {
  for (const saver of entries.keys()) if (saver.getSnapshot().pending) return true;
  return false;
}

const onBeforeUnload = (event: BeforeUnloadEvent): void => {
  if (!anyPending()) return;
  event.preventDefault();
  // Older browsers show the prompt only when returnValue is set.
  event.returnValue = "";
};

const onOnline = (): void => {
  for (const saver of Array.from(entries.keys())) saver.online();
};

const flushAll = (): void => {
  for (const saver of Array.from(entries.keys())) void saver.flush({ keepalive: true });
};

/** The tab is back (the person may have signed in in another tab): a save whose sign-in ended is tried at once (T101). */
const retrySessions = (): void => {
  for (const saver of Array.from(entries.keys())) saver.retrySession();
};

const onVisibility = (): void => {
  if (document.visibilityState === "hidden") flushAll();
  else retrySessions();
};

function listen(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("online", onOnline);
  window.addEventListener("pagehide", flushAll);
  window.addEventListener("focus", retrySessions);
  document.addEventListener("visibilitychange", onVisibility);
}

function stopListening(): void {
  if (!listening) return;
  listening = false;
  window.removeEventListener("beforeunload", onBeforeUnload);
  window.removeEventListener("online", onOnline);
  window.removeEventListener("pagehide", flushAll);
  window.removeEventListener("focus", retrySessions);
  document.removeEventListener("visibilitychange", onVisibility);
}

function prune(saver: DocumentSaver): void {
  const entry = entries.get(saver);
  if (entry === undefined || entry.attached > 0 || saver.getSnapshot().pending) return;
  entry.unsubscribe();
  entries.delete(saver);
  if (entries.size === 0) stopListening();
}

function track(saver: DocumentSaver): Entry {
  const known = entries.get(saver);
  if (known !== undefined) return known;
  const entry: Entry = { attached: 0, unsubscribe: saver.subscribe(() => prune(saver)) };
  entries.set(saver, entry);
  listen();
  return entry;
}

function noteStored(pageId: string, version: number): void {
  if (version > (storedVersions.get(pageId) ?? Number.NEGATIVE_INFINITY)) storedVersions.set(pageId, version);
}

/**
 * A new saver for an editable editor built from a fresh answer. Kept from the
 * moment an editor attaches (`attachSaver`) until it has no editor and
 * nothing pending.
 */
export function createSaver(options: DocumentSaverOptions): DocumentSaver {
  // Made while nobody is signed in: it is the last signed-in person's, the only one whose return resumes it.
  const person = sessionOwner() ?? lastSessionOwner();
  const saver = new DocumentSaver({
    // Made for the person signed in now (or last): never sent with anyone else's credentials (T101).
    ...(typeof person === "string" ? { owner: person } : {}),
    ...options,
    onStored: (blocks, version, changed) => {
      noteStored(options.pageId, version);
      options.onStored?.(blocks, version, changed);
    },
  });
  noteStored(options.pageId, options.baseVersion);
  // Kept from the first attach on: a saver whose editor never opened has nothing to keep.
  return saver;
}

/**
 * The saver of this page that still holds something: busy (sending, or about
 * to) or waiting (Offline, or stopped with unsaved text). Null when there is
 * none.
 */
export function pendingSaverOf(pageId: string): DocumentSaver | null {
  for (const saver of entries.keys()) {
    if (saver.pageId === pageId && saver.getSnapshot().pending) return saver;
  }
  return null;
}

/** The highest `contentVersion` a save of this tab stored for the page (or an editor was built at); -Infinity when none. */
export function storedVersionOf(pageId: string): number {
  return storedVersions.get(pageId) ?? Number.NEGATIVE_INFINITY;
}

/**
 * An editor opened on `saver`. Returns the detach: the editor closed, the saver
 * keeps its document, sends what is pending at once and stays until it is
 * stored.
 */
export function attachSaver(saver: DocumentSaver, binding: EditorBinding): () => void {
  const entry = track(saver);
  entry.attached += 1;
  saver.bindEditor(binding);
  // Opened while nobody is signed in: it sends nothing until someone is.
  if (sessionOwner() === null) saver.suspend();
  let attached = true;
  return () => {
    if (!attached) return;
    attached = false;
    saver.unbindEditor(binding);
    const now = entries.get(saver);
    if (now === undefined) return;
    now.attached -= 1;
    if (now.attached === 0) void saver.flush({ keepalive: true });
    prune(saver);
  };
}

/** The person chose to lose what a saver holds (Reload after a stop): it sends nothing more and no longer makes leaving ask. */
export function discardSaver(saver: DocumentSaver): void {
  saver.discard();
  const entry = entries.get(saver);
  if (entry === undefined) return;
  entry.unsubscribe();
  entries.delete(saver);
  if (entries.size === 0) stopListening();
}

/** How many savers the registry keeps (for tests and diagnostics). */
export function trackedSaverCount(): number {
  return entries.size;
}

/** Drops every saver and what is known of stored versions. */
export function dropAllSavers(): void {
  for (const saver of Array.from(entries.keys())) discardSaver(saver);
  storedVersions.clear();
}

onSessionOwnerChange((next, lastUser) => {
  if (next === null) {
    for (const saver of Array.from(entries.keys())) saver.suspend();
    return;
  }
  if (lastUser !== null && lastUser !== next) {
    dropAllSavers();
    return;
  }
  for (const saver of Array.from(entries.keys())) saver.resume();
});

registerUnsavedWork({ pending: anyPending, discard: dropAllSavers });
