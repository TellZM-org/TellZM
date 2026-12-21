"use client";

/**
 * The editor's save through `PUT /pages/:pageId/document` (spec 079, REST mode).
 *
 * The rule: a person's text is either stored, or still on the screen with a
 * status that says it is not, and leaving always asks first.
 *
 * - A change is saved 2 s after the last one, and at least every 10 s while
 *   changes keep coming. Only changes count: a transaction that only gives ids
 *   to id-less nodes does not start a save, and a save whose body equals what
 *   the server holds is not sent. Opening a page therefore never saves it.
 * - One `PUT` at a time. The first carries the `contentVersion` of the answer
 *   the editor was built from; every later one carries the `version` the
 *   previous one returned (R-D13). A change made while one is in flight is sent
 *   once it has answered.
 * - A request that has not answered after 30 s is given up, a keepalive
 *   request too: a closing page takes the timer with it, so its request is
 *   not cut off. A network failure, a give-up, a 5xx or a 408 has an unknown
 *   outcome: the change is kept, the status is "Offline", and the save is
 *   retried with backoff and on the `online` event. A 429 is "Offline" too,
 *   though nothing was stored.
 * - A 401 is an ended sign-in, not "Offline" (T101): the change is kept, the
 *   status reads "Session ended" and the editor says to sign in. The save is
 *   tried again with the same waits and when the tab gets the focus back (the
 *   person signed in in another tab), and only as the person it was made for:
 *   a request carrying someone else's credentials is not sent (`owner`).
 * - "Nothing to send" (the document equals what the server holds) is decided
 *   only while no send has an unknown outcome: until a send is confirmed, the
 *   server may hold another body, so the document is sent and the conflict and
 *   the read-back settle it (fix round 2, R2).
 * - Without a signed-in person (`suspend`) nothing is sent and the text stays
 *   pending ("Session ended"); the same person back (`resume`) goes on.
 * - `409 PAGE_VERSION_CONFLICT` after a send of unknown outcome may be that
 *   send's own success: the saver reads the page, builds the body of its rows
 *   as a save would, and when that equals one of those sends it takes the
 *   page's version and sends what is pending. Otherwise, or with no such send,
 *   saving stops (`conflict`). A failed read is a network failure.
 * - A saver of changes handed over from a live page (`recarry`) meets a newer
 *   version when the live document was stored after the page was read: it
 *   reads the page again after `CARRY_REREAD_MS` and puts the changed blocks
 *   onto that read (the editor shows the result), at most that many times;
 *   a real overlap, or a version that keeps moving, stops (`conflict`)
 *   (fix round 2 of phase 7, I-B).
 * - `409 PAGE_LIVE_SESSION` is retried every 5 s for up to 40 s, then stops
 *   (`liveSession`, R-D14). `409 BLOCK_ID_TAKEN` gives the named blocks new
 *   ids and sends once more (R-D16). 403/404 stop (`forbidden`), any other
 *   refusal stops (`invalid`), and a document that cannot be turned into a
 *   body stops (`unsavable`). A stop keeps the text on screen, read-only; it
 *   stays "pending" (leaving asks) unless the document is the body the server
 *   confirmed and nothing else may have landed: after a conflict, or with a
 *   send of unknown outcome, it always does.
 *
 * A saver belongs to one page id for its whole life and outlives its editor:
 * the registry (`saverRegistry.ts`) keeps it, its timers and its retries until
 * nothing is pending, and an editor opened on the same page attaches to it.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { PageDocJSON } from "@axon/page-doc";
import type { PageDTO, SaveDocumentInput } from "@axon/shared-types";
import { ApiError } from "../../../lib/api-client";
import { fetchPageDetail, putPageDocument } from "../../../hooks/usePages";
import { newBlockId } from "./extensions";
import { SavedIslands } from "./savedIslands";
import { saveBodyOf, saveBodyOfRows } from "./saveBody";
import type { SaveBlock, SaveBody } from "./saveBody";
import type { SaveState } from "./SaveStatus";

export { docToSaveBlocks } from "./saveBody";
export type { SaveBlock } from "./saveBody";

/** Why saving stopped for good: each has its own message and needs a reload. */
export type SaveStop = "conflict" | "liveSession" | "invalid" | "forbidden" | "unsavable";

export const SAVE_DEBOUNCE_MS = 2_000;
export const SAVE_MAX_WAIT_MS = 10_000;
/** An ordinary request that has not answered by then is given up; its outcome is unknown. */
export const SAVE_TIMEOUT_MS = 30_000;
export const LIVE_SESSION_RETRY_MS = 5_000;
export const LIVE_SESSION_RETRY_FOR_MS = 40_000;
/** Waits between retries after a network failure; the last one repeats. */
export const OFFLINE_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;
/**
 * The waits before each read again of a save handed over from a live page that
 * met a newer version (I-B): 17 s in all, longer than the server takes to store
 * a live document (`PROJECT_FORCE_MS`, 10 s).
 */
export const CARRY_REREAD_MS = [1_000, 3_000, 5_000, 8_000] as const;
/**
 * The largest body sent with `keepalive`. Browsers refuse a keepalive request
 * once the keepalive bodies in flight exceed 64 KiB; a larger save is sent as
 * an ordinary request, which a closing tab may cut off (`beforeunload` has
 * asked for confirmation by then).
 */
export const KEEPALIVE_MAX_BYTES = 60 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Where a saver stands.
 * - `state`: what the status shows.
 * - `pending`: something typed is not stored (also after a stop): leaving asks.
 * - `busy`: a request is out, a send is due or a server write runs. An editor
 *   of the page is not built while its saver is busy: it waits.
 * A saver that is `pending` and not `busy` (Offline, or stopped with unsaved
 * text) is attached to by the next editor of its page.
 */
export type SaverSnapshot = { state: SaveState; stopped: SaveStop | null; pending: boolean; busy: boolean };

/** What a server write (a whiteboard row) came to. `stored`: the page's rows as read after it, which become the base. */
export type ServerWriteOutcome =
  | { kind: "stored"; version: number; body: SaveBody }
  | { kind: "conflict" }
  | { kind: "failed" }
  /**
   * The server made its write, but the page could not be read back afterwards.
   * `reread` reads it again and finishes the write; the saver calls it with the
   * waits of an Offline save until it answers anything else (F2).
   */
  | { kind: "unread"; reread: () => Promise<ServerWriteOutcome> }
  | { kind: "left" };

/** The editor a saver serves, while one is open. */
export type EditorBinding = {
  /** The editor's document now. */
  document: () => PageDocJSON;
  /** Gives the named top-level blocks new ids in the editor (not an undo step); the document afterwards, or null. */
  giveNewIds: (ids: string[]) => PageDocJSON | null;
  /** Shows this document in the editor (not an undo step). */
  replace?: (doc: PageDocJSON) => void;
};

export type DocumentSaverOptions = {
  pageId: string;
  /** The document of the answer the editor is built from: what the server holds. */
  initialDoc: PageDocJSON;
  /** The `contentVersion` of that same answer. */
  baseVersion: number;
  send?: (pageId: string, input: SaveDocumentInput, opts: { keepalive: boolean; signal?: AbortSignal; owner?: string }) => Promise<{ version: number }>;
  read?: (pageId: string, opts: { signal?: AbortSignal }) => Promise<PageDTO>;
  /** A save (or a server write) stored these blocks at this version; `changedIslands` are islands whose stored settings changed. */
  onStored?: (blocks: SaveBlock[], version: number, changedIslands: string[]) => void;
  /**
   * Changes handed over from a live page: after a version conflict, the
   * document to store on top of `fresh` (the page read again), given the
   * document now; null when another person changed the same blocks.
   */
  recarry?: (fresh: PageDTO, now: PageDocJSON) => PageDocJSON | null;
  /** The person the saves are made for (`session-owner.ts`): a save is never sent with another person's credentials (T101). */
  owner?: string;
};

type Timer = ReturnType<typeof setTimeout>;

const defaultSend: NonNullable<DocumentSaverOptions["send"]> = (pageId, input, opts) => putPageDocument(pageId, input, opts);
const defaultRead: NonNullable<DocumentSaverOptions["read"]> = (pageId, opts) => fetchPageDetail(pageId, opts);

/** The document with the named top-level blocks given new ids (no editor is open). */
function renameIds(doc: PageDocJSON, ids: string[]): PageDocJSON | null {
  const wanted = new Set(ids);
  let renamed = false;
  const content = (doc.content ?? []).map((node) => {
    const attrs = isRecord(node.attrs) ? node.attrs : {};
    if (typeof attrs.blockId !== "string" || !wanted.has(attrs.blockId)) return node;
    renamed = true;
    return { ...node, attrs: { ...attrs, blockId: newBlockId() } };
  });
  return renamed ? { ...doc, content } : null;
}

/** The save loop of one page, outside React: timers, the one request in flight, retries and the stop states. */
export class DocumentSaver {
  readonly pageId: string;
  /** What the server holds for each island, as of the last save that answered (T095). */
  readonly islands: SavedIslands;
  private readonly send: NonNullable<DocumentSaverOptions["send"]>;
  private readonly read: NonNullable<DocumentSaverOptions["read"]>;
  private readonly onStoredHook: DocumentSaverOptions["onStored"];
  private readonly recarry: DocumentSaverOptions["recarry"];
  private readonly owner: string | undefined;
  /** How many times the page was read again for `recarry`. */
  private recarries = 0;
  private currentVersion: number;
  /** The body the server holds, as far as this saver knows; null when the loaded document could not be read as one. */
  private savedKey: string | null;
  /** The document now; read only when a save is built, not on every keystroke. */
  private latest: () => PageDocJSON;
  private editor: EditorBinding | null = null;
  private dirty = false;
  private inFlight = false;
  /** Reading the page after a conflict, to learn whether a lost answer was a success. */
  private checking = false;
  /** A send was asked for while one was in flight or the saver was held: send once it answers. */
  private sendAfter = false;
  private keepaliveAfter = false;
  private held = false;
  /** A server write whose page is still to be read back (F2): nothing is sent until it is. */
  private unread: (() => Promise<ServerWriteOutcome>) | null = null;
  private rereading = false;
  private debounce: Timer | null = null;
  private maxWait: Timer | null = null;
  private retry: Timer | null = null;
  private offline = false;
  /** The last failure was a 401: the sign-in ended. Read with `offline`, which carries the retry. */
  private sessionEnded = false;
  private offlineAttempt = 0;
  private liveSince: number | null = null;
  private blockIdRetried = false;
  private stopped: SaveStop | null = null;
  /** Nobody is signed in: nothing is sent until the same person is back. */
  private suspended = false;
  private unsavedAtStop = false;
  private discarded = false;
  /** The bodies sent since the last confirmed one whose outcome is unknown, by key. */
  private unknown = new Map<string, SaveBlock[]>();
  private idleWaiters: (() => void)[] = [];
  private listeners = new Set<() => void>();
  private current: SaverSnapshot;

  constructor(options: DocumentSaverOptions) {
    this.pageId = options.pageId;
    this.send = options.send ?? defaultSend;
    this.read = options.read ?? defaultRead;
    this.onStoredHook = options.onStored;
    this.recarry = options.recarry;
    this.owner = options.owner;
    this.currentVersion = options.baseVersion;
    const initial = options.initialDoc;
    this.latest = () => initial;
    this.savedKey = saveBodyOf(initial)?.key ?? null;
    this.islands = new SavedIslands(initial);
    this.current = this.compute();
  }

  /** The version the next save is based on. */
  get version(): number {
    return this.currentVersion;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The same object until something changes (for `useSyncExternalStore`). */
  getSnapshot = (): SaverSnapshot => this.current;

  /** The document as this saver holds it now: what an editor attaching to it is built from. */
  latestDocument(): PageDocJSON {
    return this.latest();
  }

  /** An editor of this page opened on this saver. */
  bindEditor(binding: EditorBinding): void {
    this.editor = binding;
    this.latest = binding.document;
  }

  /** The editor closed: the saver keeps its last document and goes on without it. */
  unbindEditor(binding: EditorBinding): void {
    if (this.editor !== binding) return;
    const doc = this.latest();
    this.latest = () => doc;
    this.editor = null;
  }

  /**
   * The document as the editor holds it once it is built: what is on the
   * server, so the next save is compared with it. Ignored once anything is
   * pending.
   */
  rebase(doc: PageDocJSON): void {
    if (this.dirty || this.inFlight || this.checking || this.held || this.offline || this.stopped !== null || this.unknown.size > 0) return;
    this.latest = () => doc;
    this.savedKey = saveBodyOf(doc)?.key ?? this.savedKey;
  }

  /** The document changed. `idsOnly`: the change only gave ids to nodes that had none. */
  onDocChange = (doc: PageDocJSON | (() => PageDocJSON), opts: { idsOnly?: boolean } = {}): void => {
    if (this.stopped !== null || this.discarded) return;
    this.latest = typeof doc === "function" ? doc : () => doc;
    if (opts.idsOnly === true) {
      // Not a change of its own. If nothing is pending, it is what is on the server.
      if (!this.dirty && !this.inFlight && this.unknown.size === 0 && this.savedKey === null) this.savedKey = saveBodyOf(this.latest())?.key ?? null;
      return;
    }
    this.dirty = true;
    if (this.debounce !== null) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.fire(), SAVE_DEBOUNCE_MS);
    if (this.maxWait === null) this.maxWait = setTimeout(() => this.fire(), SAVE_MAX_WAIT_MS);
    this.emit();
  };

  /** Sends what is pending now; resolves when nothing is left to send now (stored, stopped or waiting for the network). */
  flush = (opts: { keepalive?: boolean } = {}): Promise<void> => {
    this.clearSaveTimers();
    const done = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    void this.sendNow(opts.keepalive === true);
    this.settleWaiters();
    return done;
  };

  /** The network is back: retry at once. */
  online(): void {
    if (!this.offline || this.stopped !== null || this.discarded || this.checking || this.rereading) return;
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    void this.sendNow(false);
  }

  /** The tab has the focus again after the sign-in ended: perhaps the person signed in elsewhere, so try at once. */
  retrySession(): void {
    if (this.sessionEnded) this.online();
  }

  /** Nobody is signed in: nothing more is sent, the text stays pending (leaving asks). */
  suspend(): void {
    if (this.suspended || this.discarded) return;
    this.suspended = true;
    this.clearSaveTimers();
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.emit();
    this.settleWaiters();
  }

  /** The same person is signed in again: send what is pending. */
  resume(): void {
    if (!this.suspended || this.discarded) return;
    this.suspended = false;
    this.emit();
    if (this.dirty || this.unread !== null) void this.sendNow(false);
  }

  /** Saving stops: this person can no longer edit the page (an answer said so while a change was pending). */
  stopForbidden(): void {
    if (this.stopped === null && !this.discarded) this.stop("forbidden");
  }

  /**
   * Saving stops with the conflict message before anything is sent: changes
   * handed over from a live page that the server also changed (C3). The text
   * stays on the screen and pending, so leaving asks.
   */
  stopConflict(): void {
    if (this.stopped === null && !this.discarded) this.stop("conflict");
  }

  /**
   * Drops the saver: nothing more is sent and any answer still to come is
   * ignored (a change of user, or the person chose to reload and lose it).
   */
  discard(): void {
    if (this.discarded) return;
    this.discarded = true;
    this.clearSaveTimers();
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.stopped ??= "forbidden";
    this.unsavedAtStop = false;
    this.emit();
    this.settleWaiters(true);
  }

  /**
   * Runs a write the server makes to the page itself (a whiteboard row): what
   * is pending is stored first and nothing is sent while it runs. The write is
   * given the key of the body the server held before it. A `stored` outcome
   * becomes the base of the next save; a `conflict` stops saving.
   */
  runServerWrite = async (write: (base: { savedKey: string | null }) => Promise<ServerWriteOutcome>): Promise<ServerWriteOutcome> => {
    await this.flush();
    if (
      this.discarded ||
      this.stopped !== null ||
      this.suspended ||
      this.offline ||
      this.dirty ||
      this.inFlight ||
      this.checking ||
      this.held ||
      this.unread !== null ||
      this.unknown.size > 0
    )
      return { kind: "failed" };
    this.held = true;
    this.emit();
    let outcome: ServerWriteOutcome = { kind: "failed" };
    try {
      outcome = await write({ savedKey: this.savedKey });
    } finally {
      this.held = false;
    }
    if (this.discarded) return outcome;
    this.settleServerWrite(outcome);
    return outcome;
  };

  /** What a server write, or a read after it, came to. */
  private settleServerWrite(outcome: ServerWriteOutcome): void {
    if (outcome.kind === "unread") {
      // The server holds a row this saver's base does not: not "Saved", nothing sent, read again with the Offline waits (F2).
      this.unread = outcome.reread;
      this.goOffline();
      this.emit();
      this.settleWaiters();
      return;
    }
    this.unread = null;
    if (outcome.kind === "stored") {
      this.storedAt(outcome.version, outcome.body);
    } else if (outcome.kind === "conflict") {
      this.stop("conflict");
      return;
    } else if (this.offline && this.unknown.size === 0) {
      // Failed or left while reading again: no read is due any more.
      this.offline = false;
      this.offlineAttempt = 0;
      if (this.retry !== null) clearTimeout(this.retry);
      this.retry = null;
    }
    if (this.sendAfter || (this.dirty && this.debounce === null)) void this.sendNow(this.keepaliveAfter);
    this.emit();
    this.settleWaiters();
  }

  /** Reads the page again after a server write whose page was not read (F2). */
  private async reread(): Promise<void> {
    const reread = this.unread;
    if (reread === null || this.rereading) return;
    this.rereading = true;
    this.emit();
    let outcome: ServerWriteOutcome;
    try {
      outcome = await reread();
    } catch {
      outcome = { kind: "unread", reread };
    } finally {
      this.rereading = false;
    }
    if (this.discarded || this.stopped !== null) return;
    this.settleServerWrite(outcome);
  }

  private fire(): void {
    this.clearSaveTimers();
    void this.sendNow(false);
  }

  private clearSaveTimers(): void {
    if (this.debounce !== null) clearTimeout(this.debounce);
    if (this.maxWait !== null) clearTimeout(this.maxWait);
    this.debounce = null;
    this.maxWait = null;
  }

  private async sendNow(keepalive: boolean): Promise<void> {
    if (this.stopped !== null || this.discarded) return;
    if (this.suspended) {
      this.emit();
      this.settleWaiters();
      return;
    }
    if (this.inFlight || this.held || this.checking || this.rereading) {
      this.sendAfter = true;
      this.keepaliveAfter = this.keepaliveAfter || keepalive;
      return;
    }
    if (this.unread !== null) {
      // The base is behind the server until the page is read: typing waits; only the retry and `online` read again.
      if (this.dirty) {
        this.sendAfter = true;
        this.keepaliveAfter = this.keepaliveAfter || keepalive;
      }
      if (this.retry === null) void this.reread();
      this.settleWaiters();
      return;
    }
    if (!this.dirty) {
      this.settleWaiters();
      return;
    }
    if (this.retry !== null) {
      clearTimeout(this.retry);
      this.retry = null;
    }
    const body = saveBodyOf(this.latest());
    if (body === null) {
      this.stop("unsavable");
      return;
    }
    // What the server holds is known only while no send has an unknown outcome.
    if (body.key === this.savedKey && this.unknown.size === 0) {
      this.dirty = false;
      this.offline = false;
      this.emit();
      this.settleWaiters();
      return;
    }
    this.dirty = false;
    this.inFlight = true;
    this.sendAfter = false;
    this.keepaliveAfter = false;
    this.emit();
    const input: SaveDocumentInput = { baseVersion: this.currentVersion, blocks: body.blocks };
    const small = keepalive && byteLength(JSON.stringify(input)) <= KEEPALIVE_MAX_BYTES;
    // Every request is given up after 30 s. A keepalive one outlives a closing page, whose timers go with it.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
    try {
      const { version } = await this.send(this.pageId, input, { keepalive: small, signal: controller.signal, ...(this.owner !== undefined ? { owner: this.owner } : {}) });
      this.inFlight = false;
      if (this.discarded) return;
      this.storedAt(version, body);
      if (this.stopped !== null) {
        // Stopped while this was out (F1): the answer says what the server holds now.
        this.unsavedAtStop = this.unsavedNow(this.stopped);
        this.emit();
        this.settleWaiters();
        return;
      }
      if (this.dirty && (this.sendAfter || this.debounce === null)) {
        void this.sendNow(this.keepaliveAfter);
        return;
      }
      this.emit();
      this.settleWaiters();
    } catch (error) {
      this.inFlight = false;
      if (this.discarded) return;
      this.onFailed(error, body);
    } finally {
      clearTimeout(timeout);
    }
  }

  /** The server holds `body` at `version`. */
  private storedAt(version: number, body: SaveBody): void {
    this.currentVersion = version;
    this.savedKey = body.key;
    this.unknown.clear();
    this.offline = false;
    this.sessionEnded = false;
    this.offlineAttempt = 0;
    this.liveSince = null;
    this.blockIdRetried = false;
    // Cached island data is dropped before the islands learn they are saved, so they fetch it again (T095).
    const changed = this.islands.commit(body.blocks);
    this.onStoredHook?.(body.blocks, version, changed);
    this.islands.notify();
  }

  private onFailed(error: unknown, body: SaveBody): void {
    // The change is still to be stored.
    this.dirty = true;
    const status = error instanceof ApiError ? error.status : 0;
    const code = error instanceof ApiError ? error.code : "";
    const unknownOutcome = status === 0 || status >= 500 || status === 408;
    if (unknownOutcome) this.unknown.set(body.key, body.blocks);
    this.sessionEnded = status === 401;
    if (this.stopped !== null) {
      // Stopped while this was out (F1): nothing more is sent; the stop's reason stays, and so does the text.
      this.unsavedAtStop = this.unsavedNow(this.stopped);
      this.emit();
      this.settleWaiters();
      return;
    }
    if (unknownOutcome || status === 401 || status === 429) {
      this.goOffline();
    } else if (status === 409 && code === "PAGE_VERSION_CONFLICT") {
      if (this.unknown.size > 0) {
        void this.checkLostAnswer();
        return;
      }
      const wait = this.recarry !== undefined ? CARRY_REREAD_MS[this.recarries] : undefined;
      if (wait !== undefined) {
        this.recarries += 1;
        this.checking = true;
        if (this.retry !== null) clearTimeout(this.retry);
        this.retry = setTimeout(() => {
          this.retry = null;
          void this.recarryNow();
        }, wait);
        this.emit();
        this.settleWaiters();
        return;
      }
      this.stop("conflict");
      return;
    } else if (status === 409 && code === "PAGE_LIVE_SESSION") {
      const now = Date.now();
      this.liveSince ??= now;
      if (now - this.liveSince >= LIVE_SESSION_RETRY_FOR_MS) {
        this.stop("liveSession");
        return;
      }
      this.scheduleRetry(LIVE_SESSION_RETRY_MS);
    } else if (status === 409 && code === "BLOCK_ID_TAKEN" && !this.blockIdRetried) {
      this.blockIdRetried = true;
      const details = error instanceof ApiError ? error.details : undefined;
      const ids = isRecord(details) && Array.isArray(details.blockIds) ? details.blockIds.filter((id): id is string => typeof id === "string") : [];
      const renamed = ids.length === 0 ? null : this.editor !== null ? this.editor.giveNewIds(ids) : renameIds(this.latest(), ids);
      if (renamed === null) {
        this.stop("invalid");
        return;
      }
      this.latest = this.editor !== null ? this.editor.document : () => renamed;
      void this.sendNow(false);
      return;
    } else if (status === 403 || status === 404) {
      this.stop("forbidden");
      return;
    } else {
      this.stop("invalid");
      return;
    }
    this.emit();
    this.settleWaiters();
  }

  private goOffline(): void {
    this.offline = true;
    const wait = OFFLINE_BACKOFF_MS[Math.min(this.offlineAttempt, OFFLINE_BACKOFF_MS.length - 1)] ?? 30_000;
    this.offlineAttempt += 1;
    this.scheduleRetry(wait);
  }

  /**
   * A conflict after a send whose answer was lost: read the page and build the
   * body of its rows. One of those sends: it was stored, so its version is the
   * base and what is pending is sent. Anything else: a real conflict.
   */
  private async checkLostAnswer(): Promise<void> {
    this.checking = true;
    this.emit();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
    let fresh: PageDTO | null = null;
    try {
      fresh = await this.read(this.pageId, { signal: controller.signal });
    } catch (error) {
      fresh = null;
      this.sessionEnded = error instanceof ApiError && error.status === 401;
    } finally {
      clearTimeout(timeout);
      this.checking = false;
    }
    if (this.discarded) return;
    if (this.stopped !== null) {
      // Stopped while the page was read (F1): a read showing one of the unknown sends says the server holds it.
      const held = fresh === null ? null : saveBodyOfRows(fresh.blocks ?? []);
      if (fresh !== null && held !== null && this.unknown.has(held.key) && typeof fresh.contentVersion === "number") this.storedAt(fresh.contentVersion, held);
      this.unsavedAtStop = this.unsavedNow(this.stopped);
      this.emit();
      this.settleWaiters();
      return;
    }
    if (fresh === null) {
      this.goOffline();
      this.emit();
      this.settleWaiters();
      return;
    }
    const body = saveBodyOfRows(fresh.blocks ?? []);
    if (body === null || !this.unknown.has(body.key) || typeof fresh.contentVersion !== "number") {
      this.stop("conflict");
      return;
    }
    this.storedAt(fresh.contentVersion, body);
    void this.sendNow(this.keepaliveAfter);
    this.emit();
    this.settleWaiters();
  }

  /** Reads the page again and puts the handed-over changes onto it (`recarry`), then sends. */
  private async recarryNow(): Promise<void> {
    const recarry = this.recarry;
    if (recarry === undefined) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
    let fresh: PageDTO | null = null;
    try {
      fresh = await this.read(this.pageId, { signal: controller.signal });
    } catch (error) {
      fresh = null;
      this.sessionEnded = error instanceof ApiError && error.status === 401;
    } finally {
      clearTimeout(timeout);
      this.checking = false;
    }
    if (this.discarded) return;
    if (this.stopped !== null) {
      this.unsavedAtStop = this.unsavedNow(this.stopped);
      this.emit();
      this.settleWaiters();
      return;
    }
    if (fresh === null || typeof fresh.contentVersion !== "number") {
      // The send after the backoff meets the conflict again and reads again.
      this.goOffline();
      this.emit();
      this.settleWaiters();
      return;
    }
    const doc = recarry(fresh, this.latest());
    if (doc === null) {
      this.stop("conflict");
      return;
    }
    const held = saveBodyOfRows(fresh.blocks ?? []);
    if (held !== null) this.storedAt(fresh.contentVersion, held);
    else {
      this.currentVersion = fresh.contentVersion;
      this.savedKey = null;
    }
    if (this.editor?.replace !== undefined) {
      this.editor.replace(doc);
      this.latest = this.editor.document;
    } else this.latest = () => doc;
    this.dirty = true;
    void this.sendNow(this.keepaliveAfter);
    this.emit();
    this.settleWaiters();
  }

  private scheduleRetry(wait: number): void {
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.sendNow(false);
    }, wait);
  }

  private stop(reason: SaveStop): void {
    this.stopped = reason;
    this.clearSaveTimers();
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.unsavedAtStop = this.unsavedNow(reason);
    this.emit();
    this.settleWaiters();
  }

  /**
   * Whether a stopped saver's screen may differ from what the server holds.
   * Not stored unless the document is the body the server confirmed and nothing
   * else may land: a conflict means the server holds another body; an unknown
   * send, a request still out or a read still running mean it may (F1). Once
   * such an answer arrives it is asked again.
   */
  private unsavedNow(reason: SaveStop): boolean {
    if (reason === "conflict" || this.unknown.size > 0 || this.inFlight || this.checking) return true;
    const body = saveBodyOf(this.latest());
    return body === null || body.key !== this.savedKey;
  }

  /** Resolves `flush()` callers once nothing is left to send now. */
  private settleWaiters(force = false): void {
    const idle = this.stopped !== null || this.offline || this.suspended || (!this.dirty && !this.inFlight && !this.checking);
    if (!force && (!idle || this.held)) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private compute(): SaverSnapshot {
    if (this.stopped !== null) return { state: "readonly", stopped: this.stopped, pending: this.unsavedAtStop, busy: false };
    // "Saved" only when nothing is to be sent, nothing is out and no send's outcome is unknown.
    const unsettled = this.unread !== null || this.rereading;
    // A read still due after a server write (F2) is not typed text: it keeps "Saved" away, but leaving loses nothing by it.
    const sending = this.dirty || this.inFlight || this.checking || this.held || (this.retry !== null && !unsettled) || this.unknown.size > 0;
    // Nobody signed in with something not stored: the sign-in ended, it is not the network (T101).
    if (this.suspended) return { state: sending || unsettled ? "signedOut" : "saved", stopped: null, pending: sending, busy: this.inFlight || this.checking || this.held };
    const state: SaveState = this.offline ? (this.sessionEnded ? "signedOut" : "offline") : sending || unsettled ? "saving" : "saved";
    return { state, stopped: null, pending: sending, busy: (sending || unsettled) && !this.offline };
  }

  private emit(): void {
    const next = this.compute();
    const last = this.current;
    if (last.state === next.state && last.stopped === next.stopped && last.pending === next.pending && last.busy === next.busy) return;
    this.current = next;
    for (const listener of Array.from(this.listeners)) listener();
  }
}

export type PageDocumentSave = {
  state: SaveState;
  onDocChange(doc: PageDocJSON | (() => PageDocJSON), opts?: { idsOnly?: boolean }): void;
  /** See `DocumentSaver.rebase`. */
  rebase(doc: PageDocJSON): void;
  conflict: boolean;
  liveSession: boolean;
  /** Saving stopped; the message says why. */
  stopped: SaveStop | null;
  /** Something typed is not stored. */
  pending: boolean;
  flush(): Promise<void>;
  /** See `DocumentSaver.runServerWrite`. */
  runServerWrite(write: (base: { savedKey: string | null }) => Promise<ServerWriteOutcome>): Promise<ServerWriteOutcome>;
};

const READ_ONLY: SaverSnapshot = { state: "readonly", stopped: null, pending: false, busy: false };
const noSubscription = (): (() => void) => () => {};
const readOnlySnapshot = (): SaverSnapshot => READ_ONLY;

/**
 * The save state of an editor and its commands. `saver` is the saver the editor
 * was built with (`saverRegistry.ts`); null for a read-only editor, which never
 * saves and reads "Read-only".
 */
export function usePageDocumentSave(saver: DocumentSaver | null): PageDocumentSave {
  const snapshot = useSyncExternalStore(
    saver === null ? noSubscription : saver.subscribe,
    saver === null ? readOnlySnapshot : saver.getSnapshot,
    saver === null ? readOnlySnapshot : saver.getSnapshot,
  );
  const onDocChange = useCallback(
    (doc: PageDocJSON | (() => PageDocJSON), opts?: { idsOnly?: boolean }) => saver?.onDocChange(doc, opts),
    [saver],
  );
  const rebase = useCallback((doc: PageDocJSON) => saver?.rebase(doc), [saver]);
  const flush = useCallback(() => saver?.flush() ?? Promise.resolve(), [saver]);
  const runServerWrite = useCallback(
    (write: (base: { savedKey: string | null }) => Promise<ServerWriteOutcome>): Promise<ServerWriteOutcome> =>
      saver === null ? Promise.resolve({ kind: "failed" }) : saver.runServerWrite(write),
    [saver],
  );
  return useMemo(
    () => ({
      state: snapshot.state,
      onDocChange,
      rebase,
      conflict: snapshot.stopped === "conflict",
      liveSession: snapshot.stopped === "liveSession",
      stopped: snapshot.stopped,
      pending: snapshot.pending,
      flush,
      runServerWrite,
    }),
    [snapshot, onDocChange, rebase, flush, runServerWrite],
  );
}
