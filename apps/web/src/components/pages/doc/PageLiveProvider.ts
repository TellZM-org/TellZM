/**
 * The page's live document on this tab (spec 079, T040): one Yjs document kept
 * in step with the page room of the server (`contracts/page-room.md`).
 *
 * - Joining applies the server's state. Nothing is sent by the join itself.
 * - A local change is sent as `page:update` with the session epoch. One update
 *   is in flight at a time; what is typed meanwhile is merged and sent after
 *   the acknowledgement. `save` is "saving" while anything is not acknowledged,
 *   "saved" when nothing is, "offline" while the socket is down and "readonly"
 *   when this person may not edit. It is also "offline" while the socket is up
 *   and this tab is not in the page's room with its document (a join asked and
 *   not answered, or answered `retry` by a server that is stopping or busy):
 *   nothing can be sent then, so nothing is called saved (T084, fourth round).
 * - A disconnect keeps what was not acknowledged. The re-join after it sends it
 *   again when the epoch is the same; under another epoch the local document is
 *   discarded and `resetReason` is "epoch" (research P5): the one case where
 *   text on the screen is dropped, and the editor says so.
 * - `page:reset` discards the local document and joins again; `page:access`
 *   sets `canEdit` or, with `canView: false`, leaves the room.
 * - Awareness carries `{ user, at }` plus the cursor of the editor: only this
 *   client's own state is ever sent (the server reads `at` from it to address
 *   `page:notice`). A peer seen for the first time is answered with this
 *   client's state, so two people who opened the page see each other at once.
 *
 * Limits of the room (R-A4) are honoured: updates one at a time, awareness at
 * most ten a second, a refused join or update is retried with a backoff.
 *
 * Nothing is sent that the room cannot take (T084, item 1). A packet over the
 * transport's limit closes the connection before any handler sees it, so it
 * would be sent again after every reconnect, for ever, and nothing typed after
 * it would be stored. So: no update over `LIVE_UPDATE_MAX_BYTES` is sent.
 * - A local change over it (a very large paste) is taken back on this screen
 *   right after it was made (`dropOwnRange`): its characters are deleted in
 *   this document, and what the server is sent for them is that deletion,
 *   small once the content is collected. The person is told (`too_large`);
 *   what they type afterwards is kept and saved.
 * - A batch is merged only up to `SEND_BYTES`; a merge that would still be over
 *   the limit is sent part by part.
 * - What a tab owes after a reconnect, when it is over the limit, is sent as
 *   the local changes it is made of (`ownLog`), each under the limit.
 * - A change the room answers `too_large` (the page's own size limit) is taken
 *   back the same way: a batch is first sent again part by part, so only the
 *   part refused is taken back, and text typed after it stays.
 * - The room says at a join when this person's previous connection was cut by
 *   the transport (`cut`): the update that was in flight is taken back too.
 *
 * One socket is in a page's room once, whatever number of providers of that
 * page it carries (an editor's, and one an earlier editor released with
 * changes still to send). So `page:leave` is sent only by the last of them to
 * go (`roomHolders`): a released provider that finished used to leave the room
 * under the editor that came after it, which then sent and received nothing
 * while it showed "Saved" (T084, fourth round). An editor that comes back to a
 * page whose released provider is still there takes that provider up again
 * (`canResume`, `resume`): its document holds the text that is not sent yet.
 */
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import { ySyncPluginKey } from "y-prosemirror";
import { rescueOwnText } from "./liveRescue";
import type { LostKind, LostText, RescueContext } from "./liveRescue";
import { LIVE_UPDATE_MAX_BYTES } from "@axon/shared-types";
import type { PageJoinAck, PageUpdateAck } from "@axon/shared-types";
import type { SaveState } from "./SaveStatus";

export type { SaveState };

/** The part of a socket.io client socket the provider uses (a fake in tests). */
export type PageRoomSocket = {
  readonly connected: boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
};

export type LiveUser = { id: string; name: string; color: string };

export type LiveResetReason = "restore" | "upgrade" | "external" | "epoch";

/**
 * - `reconnecting`: a join is being retried (the server is busy with this page).
 * - `too_large`: an update was refused as too large; the page was read again without it.
 * - `too_large_after`: the same, and text typed after it, which built on it, was discarded with it (T104).
 * - `too_large_pending`: a too-large change that deleted stored content: the page will be read again once what was
 *   sent before it is acknowledged; what is typed until then is not kept (review round 2, B).
 * - `too_large_before`: the page was read again without it, and changes made before it that the server never got
 *   (and any typed after it) went with it: nothing could be sent first (no edit rights at the re-join).
 * - `unsent`: this person can no longer edit and changes of theirs were not stored.
 */
export type LiveMessage = "reconnecting" | "too_large" | "too_large_after" | "too_large_pending" | "too_large_before" | "unsent";

export type LivePhase = "joining" | "live" | "offline" | "refused" | "gone";

export type LiveState = {
  save: SaveState;
  canEdit: boolean;
  resetReason?: LiveResetReason;
  /** With `resetReason`: the reset discarded changes of this tab the server had not acknowledged (C2). */
  resetLostChanges?: boolean;
  /**
   * With `resetReason` "external", for a tab that can edit: the replaced document held changes no row did, and
   * where they went (round 2 of phases 10-11, R1): the page's version history (`version`, `partial`) or nowhere (`lost`).
   */
  resetDropped?: "version" | "partial" | "lost";
  phase: LivePhase;
  /** Counts the documents this provider has had: the editor is rebuilt when it changes. */
  generation: number;
  message?: LiveMessage;
  /** Set with phase "refused": the join was refused for a limit (`limit`, `full`) or for access (no reason). */
  refusal?: { reason?: "limit" | "full" };
  /** Whether local changes are not yet acknowledged by the server. */
  unconfirmed: boolean;
  /** Whether the current document has had the server's state (false between a reset and its join). */
  synced: boolean;
};

export type LiveNotice = { blockId: string; kind: "replaced" | "deleted" | "moved"; actorName: string };

export type LivePeer = { clientId: number; id: string; name: string; color: string };

export type ConnectResult = { canEdit: boolean } | { refused: true; reason?: "limit" | "full" };

/** Origin of what the server sent: never sent back. */
export const LIVE_REMOTE_ORIGIN = Symbol("page-live-remote");
/** Removes a paragraph an undo left behind once its text went back where it belongs (C1): sent, never an undo step. */
export const LIVE_RESCUE_ORIGIN = "page-live:rescue";
/** Takes back a change of this tab too large to store (T084): never an undo step; sent as the change it replaces. */
export const LIVE_DROP_ORIGIN = "page-live:drop";

export const JOIN_RETRY_MS = 1_000;
/** A join not answered by then is asked again: the server drops events that arrive before its handlers are set up. */
export const JOIN_ANSWER_MS = 2_000;
export const REJOIN_EVERY_MS = 10_000;
export const REJOINS_IN_A_ROW = 3;
const BACKOFF_START_MS = 1_000;
/** How long a tab waits for `page:saved` before it asks `page:status` itself (C1). */
export const STATUS_CHECK_MS = 3_000;
const BACKOFF_MAX_MS = 30_000;
const AWARENESS_EVERY_MS = 100;
/** Updates merged into one send stay under the room's limit of 1 MiB (R-A4). */
const SEND_BYTES = 512 * 1024;

/** Lib0's variable-length unsigned integer, as Yjs writes it. */
function varUint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    out.push(0x80 | (rest & 0x7f));
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

/** A Yjs update (v1) that deletes `len` items of `client` from `clock` on, and does nothing else. */
export function deleteRangeUpdate(client: number, clock: number, len: number): Uint8Array {
  // No structs; a delete set of one client with one range.
  return new Uint8Array([0, 1, ...varUint(client), 1, ...varUint(clock), ...varUint(len)]);
}

/**
 * Whether a delete set deletes anything that existed before this tab's structs from `from` on: anything of another
 * client, or of this tab below `from` (T084 review round 1). A change that only inserts (and deletes what it inserted
 * itself) can be taken back in place by deleting its own structs; one that deleted stored content cannot, since a
 * delete is not undone by deleting again.
 */
function deletesExisting(ds: { clients: Map<number, Array<{ clock: number }>> }, client: number, from: number): boolean {
  for (const [owner, items] of ds.clients) {
    if (items.length === 0) continue;
    if (owner !== client || items.some((item) => item.clock < from)) return true;
  }
  return false;
}

/** This client's clock range in an update, or null when the update holds none of its structs. */
function ownRangeOf(update: Uint8Array, client: number): { from: number; to: number } | null {
  const meta = Y.parseUpdateMeta(update);
  const from = meta.from.get(client);
  const to = meta.to.get(client);
  return from === undefined || to === undefined || to <= from ? null : { from, to };
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** An update with no structs and no deletions (what `encodeStateAsUpdate` gives when nothing is missing). */
function isEmptyUpdate(update: Uint8Array): boolean {
  const decoded = Y.decodeUpdate(update);
  return decoded.structs.length === 0 && decoded.ds.clients.size === 0;
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

function joinAckOf(value: unknown): PageJoinAck | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;
  if (value["ok"] === true) {
    const state = toBytes(value["state"]);
    if (typeof value["epoch"] !== "string" || typeof value["canEdit"] !== "boolean" || state === null) return null;
    const { inc, applied, saved } = value;
    if (typeof inc !== "string" || !isCount(applied) || !isCount(saved)) return null;
    const version = typeof value["version"] === "number" ? value["version"] : 0;
    return { ok: true, canEdit: value["canEdit"], epoch: value["epoch"], version, state, inc, applied, saved, ...(value["cut"] === true ? { cut: true } : {}) };
  }
  const reason = value["reason"];
  const known = reason === "invalid" || reason === "limit" || reason === "full" || reason === "rate_limited" ? reason : undefined;
  return value["retry"] === true ? { ok: false, retry: true, ...(known ? { reason: known } : {}) } : { ok: false, ...(known ? { reason: known } : {}) };
}

function updateAckOf(value: unknown): PageUpdateAck {
  if (isRecord(value) && value["ok"] === true) {
    const { inc, n } = value;
    // Without its number an acknowledgement says nothing about durability: treated as not understood.
    if (typeof inc === "string" && isCount(n)) return { ok: true, inc, n };
    return { ok: false, reason: "invalid" };
  }
  const reason = isRecord(value) ? value["reason"] : undefined;
  if (reason === "forbidden" || reason === "too_large" || reason === "epoch" || reason === "rate_limited") return { ok: false, reason };
  return { ok: false, reason: "invalid" };
}

/** The block ids a server update replaced (`page:update`'s `replaced`, T084); anything else is no list. */
function replacedOf(value: unknown): ReadonlySet<string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter((id): id is string => typeof id === "string" && id !== "");
  return ids.length > 0 ? new Set(ids) : undefined;
}

function peerOf(clientId: number, state: unknown): LivePeer | null {
  if (!isRecord(state)) return null;
  const user = state["user"];
  if (!isRecord(user)) return null;
  const { id, name, color } = user;
  if (typeof id !== "string" || typeof name !== "string" || typeof color !== "string") return null;
  return { clientId, id, name, color };
}

type Listener<T> = (value: T) => void;

/** The providers each socket carries, by page: the page's room is left when the last of them goes. */
const roomHolders = new WeakMap<PageRoomSocket, Map<string, Set<PageLiveProvider>>>();

export class PageLiveProvider {
  private ydoc: Y.Doc;
  private aware: Awareness;
  private generation = 0;
  private epoch: string | null = null;
  private joined = false;
  /** Whether the current document has had the server's state: before that it is not edited. */
  private synced = false;
  /** Set once the first join was asked; a reconnect joins again only then. */
  private started = false;
  private destroyed = false;
  /** Released by its editor with changes not yet acknowledged: it stays until they are, then closes. */
  private releasing = false;
  /** The document a released provider holds; another one (an epoch change, a reset) means its changes are gone. */
  private releasedGeneration = 0;
  /** The page's `contentVersion` in the last join answer: a hand-over to REST saves on top of it (batch A fix round 1). */
  private joinVersion = 0;
  private phase: LivePhase = "joining";
  private canEdit = false;
  private resetReason: LiveResetReason | undefined;
  private resetLostChanges = false;
  private resetDropped: "version" | "partial" | "lost" | undefined;
  private message: LiveMessage | undefined;
  private refusal: { reason?: "limit" | "full" } | undefined;

  /** Local updates not sent yet. */
  private queue: Uint8Array[] = [];
  /**
   * Every local update since the last time nothing was unconfirmed, in order (T084): what a tab owes after a
   * reconnect, when it is too large for one send, is sent as these, each under the limit.
   */
  private ownLog: Uint8Array[] = [];
  /** The parts merged into the update in flight. */
  private inFlightParts: Uint8Array[] = [];
  /** Sends left that take one queued update each, unmerged (after a refused batch, T084). */
  private unmergedSends = 0;
  /** Updates that stand for a change taken back: if the room refuses one of those too, the page is read again. */
  private replacements = new WeakSet<Uint8Array>();
  /** The update in flight when the connection went: taken back if the room says the transport cut it (T084). */
  private cutCandidate: Uint8Array | null = null;
  /**
   * Set by a change too large to send that also deleted content that existed before it (review round 1): it cannot be
   * taken back in place, so the page is read again once what was sent before it is acknowledged. Until then nothing
   * more is sent; what this person types meanwhile is kept here, unsent, and goes with the change.
   */
  private readAgainOwed = false;
  private heldAfterOwed: Uint8Array[] = [];
  /**
   * The document as it was the last time nothing was unacknowledged, as an
   * update; taken when a local change starts from that state. What a hand-over
   * to REST carries is measured from it (C3).
   */
  private cleanState: Uint8Array | null = null;
  /** The update sent and not acknowledged; one at a time. */
  private inFlight: Uint8Array | null = null;
  /**
   * Acknowledged and not yet durable (fix round 1 of phases 10-11, C1): the number, in the server's document `inc`,
   * that a `page:saved` (or a join or status answer) must reach. Acknowledged means applied in the server's memory and
   * sent to the others; "Saved" means in a committed state write.
   */
  private durable: { inc: string; n: number } | null = null;
  /** The last thing known saved: `upTo` of document `inc`. */
  private savedKnown: { inc: string; upTo: number } | null = null;
  /** Asks `page:status` when a `page:saved` is late (a lost event is recovered without a reload). */
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private statusBackoff = 0;
  /** Counts sends: an acknowledgement of an earlier one is ignored. */
  private sendSeq = 0;
  /**
   * Counts join attempts. An attempt starts at connecting, after a disconnect, a reset, or a re-join asked by
   * an acknowledgement; the re-asks and retries inside it belong to it. Its first answer that is not a retry
   * settles it; answers of an earlier attempt are ignored, and so are later answers of a settled one unless they say
   * the server may have dropped this tab (`onLateJoinAck`).
   */
  private joinAttempt = 0;
  private attemptSettled = false;
  private sendBackoff = 0;
  private joinBackoff = 0;
  private rejoinStreak = 0;
  private lastRejoinAt = 0;
  /** Set by a `forbidden` update: one re-join is asked to learn whether editing is still allowed. */
  private rejoinedForForbidden = false;
  /** Whether that one re-join was used; cleared by an acknowledged update. */
  private forbiddenRejoinUsed = false;

  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private awarenessDue = false;
  private lastAwarenessAt = 0;

  private stateListeners = new Set<Listener<LiveState>>();
  private noticeListeners = new Set<Listener<LiveNotice>>();
  private lostListeners = new Set<(texts: string[], kind: LostKind) => void>();
  private peerListeners = new Set<Listener<LivePeer[]>>();
  private closeListeners = new Set<() => void>();
  private connectWaiters: Array<(result: ConnectResult) => void> = [];
  private snapshot: LiveState;
  private peerSnapshot: LivePeer[] = [];

  constructor(
    private readonly socket: PageRoomSocket,
    readonly pageId: string,
    private user: LiveUser,
  ) {
    this.ydoc = new Y.Doc();
    this.aware = this.makeAwareness(this.ydoc);
    this.snapshot = this.computeState();
    let byPage = roomHolders.get(socket);
    if (byPage === undefined) {
      byPage = new Map();
      roomHolders.set(socket, byPage);
    }
    const holders = byPage.get(pageId) ?? new Set<PageLiveProvider>();
    holders.add(this);
    byPage.set(pageId, holders);
    socket.on("connect", this.onConnect);
    socket.on("disconnect", this.onDisconnect);
    socket.on("page:update", this.onRemoteUpdate);
    socket.on("page:awareness", this.onRemoteAwareness);
    socket.on("page:reset", this.onReset);
    socket.on("page:notice", this.onNoticeEvent);
    socket.on("page:access", this.onAccess);
    socket.on("page:saved", this.onSaved);
  }

  /** The current document. Replaced (with `generation`) after an epoch change or a reset. */
  get doc(): Y.Doc {
    return this.ydoc;
  }

  get awareness(): Awareness {
    return this.aware;
  }

  getState(): LiveState {
    return this.snapshot;
  }

  getPeers(): LivePeer[] {
    return this.peerSnapshot;
  }

  /** Joins the page room. Resolves at the first answer that is not a retry. */
  connect(): Promise<ConnectResult> {
    const result = new Promise<ConnectResult>((resolve) => this.connectWaiters.push(resolve));
    if (!this.started) {
      this.started = true;
      this.newJoinAttempt();
      if (this.socket.connected) this.join();
      else this.setPhase("offline");
    }
    return result;
  }

  onState(cb: Listener<LiveState>): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  onNotice(cb: Listener<LiveNotice>): () => void {
    this.noticeListeners.add(cb);
    return () => this.noticeListeners.delete(cb);
  }

  /**
   * Text this person typed into a block another person really deleted (T104), or the server replaced (T084), before
   * it was stored: it is gone, they are told.
   */
  onLostText(cb: (texts: string[], kind: LostKind) => void): () => void {
    this.lostListeners.add(cb);
    return () => this.lostListeners.delete(cb);
  }

  onPeers(cb: Listener<LivePeer[]>): () => void {
    this.peerListeners.add(cb);
    return () => this.peerListeners.delete(cb);
  }

  /** The block id of the top-level node holding this person's selection, for awareness `at`. */
  setCursorBlock(at: string | null): void {
    if (this.destroyed) return;
    const state = this.aware.getLocalState();
    if (state !== null && state["at"] === at) return;
    this.aware.setLocalStateField("at", at);
  }

  /** Told once, when the provider is destroyed (by `destroy`, or after `release` once nothing is left). */
  onClose(cb: () => void): () => void {
    this.closeListeners.add(cb);
    return () => this.closeListeners.delete(cb);
  }

  /** The page's `contentVersion` when it was last joined (0 before any join). */
  joinedVersion(): number {
    return this.joinVersion;
  }

  /** Whether local changes are not yet stored (not sent, not acknowledged, or acknowledged and not in a committed save). */
  hasUnconfirmedChanges(): boolean {
    return !this.destroyed && this.hasUnconfirmed();
  }

  /**
   * With changes not acknowledged: the document as it was the last time nothing
   * was (`before`) and as it is now (`now`), each a new document of its own.
   * Null when everything is acknowledged.
   */
  unconfirmedChanges(): { before: Y.Doc; now: Y.Doc } | null {
    if (this.destroyed || !this.hasUnconfirmed() || this.cleanState === null) return null;
    const before = new Y.Doc();
    Y.applyUpdate(before, this.cleanState);
    const now = new Y.Doc();
    Y.applyUpdate(now, Y.encodeStateAsUpdate(this.ydoc));
    return { before, now };
  }

  /**
   * The editor closed. With nothing unacknowledged the provider is destroyed;
   * otherwise it stays (in the room, sending, re-joining after a disconnect)
   * until the server has acknowledged everything, then closes. Its cursor
   * leaves the others' screens at once. Under a new epoch what it holds cannot
   * be sent and it closes (the spec's one exception).
   */
  release(): void {
    if (this.destroyed || this.releasing) return;
    if (!this.hasUnconfirmed() || this.phase === "refused" || this.phase === "gone") {
      this.destroy();
      return;
    }
    this.releasing = true;
    this.releasedGeneration = this.generation;
    // The listeners stay (review round 1, I2): whoever subscribed unsubscribes itself when it goes, and an editor that
    // takes this provider up again in the same pass (the person's name changed) never subscribes a second time, so
    // clearing them here left it without its notices and its "this was not saved" reports. `destroy` clears them.
    if (this.joined && this.socket.connected) {
      this.aware.setLocalState(null);
      this.flushAwareness(true);
    }
    this.flush();
  }

  /** Whether an editor of this page, on this connection, for this person can take this released provider up again. */
  canResume(socket: PageRoomSocket, pageId: string, userId: string): boolean {
    return !this.destroyed && this.releasing && this.synced && this.socket === socket && this.pageId === pageId && this.user.id === userId;
  }

  /**
   * The page's editor is back before this released provider had everything stored (T084, fourth round): it goes on
   * as that editor's provider. Its document holds what is not sent yet, so that text is on the screen again; a new
   * provider would show the page without it. The person's cursor is shown to the others again.
   */
  resume(user: LiveUser): void {
    if (this.destroyed || !this.releasing) return;
    this.releasing = false;
    this.user = user;
    this.aware.setLocalState({ user: { ...user }, at: null });
    this.publish();
  }

  /** Clears the message shown for the last reset or refusal. */
  clearReset(): void {
    if (this.resetReason === undefined && this.message === undefined) return;
    this.resetReason = undefined;
    this.resetLostChanges = false;
    this.resetDropped = undefined;
    this.message = undefined;
    this.publish();
  }

  destroy(): void {
    if (this.destroyed) return;
    // The socket is in the page's room once: another provider of this page on it (the editor that came after a
    // released one) keeps the room, and only the last to go leaves it.
    const holders = roomHolders.get(this.socket)?.get(this.pageId);
    holders?.delete(this);
    if (holders?.size === 0) roomHolders.get(this.socket)?.delete(this.pageId);
    const lastHere = holders === undefined || holders.size === 0;
    // This person's cursor leaves the others' screens first, while the room is still joined.
    if (this.joined && this.socket.connected) {
      this.aware.setLocalState(null);
      this.flushAwareness(true);
      if (lastHere) this.socket.emit("page:leave", { pageId: this.pageId });
    } else if (this.started && this.socket.connected && lastHere) {
      this.socket.emit("page:leave", { pageId: this.pageId });
    }
    this.destroyed = true;
    this.joined = false;
    this.clearTimers();
    this.socket.off("connect", this.onConnect);
    this.socket.off("disconnect", this.onDisconnect);
    this.socket.off("page:update", this.onRemoteUpdate);
    this.socket.off("page:awareness", this.onRemoteAwareness);
    this.socket.off("page:reset", this.onReset);
    this.socket.off("page:notice", this.onNoticeEvent);
    this.socket.off("page:access", this.onAccess);
    this.socket.off("page:saved", this.onSaved);
    this.aware.destroy();
    this.ydoc.destroy();
    this.resolveConnect({ refused: true });
    this.stateListeners.clear();
    this.noticeListeners.clear();
    this.lostListeners.clear();
    this.peerListeners.clear();
    const closing = Array.from(this.closeListeners);
    this.closeListeners.clear();
    for (const listener of closing) listener();
  }

  /**
   * The editor refused a change before making it because it could never be sent (a paste whose content alone is over
   * `LIVE_UPDATE_MAX_BYTES`; T084, fourth round): the person is told as for a change that was taken back. Nothing of
   * it reached this document, so nothing is queued, read again or lost.
   */
  tellTooLarge(): void {
    if (this.destroyed) return;
    if (this.message !== undefined && this.message !== "reconnecting" && this.message !== "too_large") return;
    this.message = "too_large";
    this.publish();
  }

  /** A released provider closes once nothing is left to acknowledge, or once it can no longer be sent. */
  private closeIfReleased(): boolean {
    if (!this.releasing) return false;
    if (this.hasUnconfirmed() && this.phase !== "refused" && this.phase !== "gone" && this.generation === this.releasedGeneration) return false;
    this.destroy();
    return true;
  }

  // ─── Documents ─────────────────────────────────────────────────────────────

  private makeAwareness(doc: Y.Doc): Awareness {
    const awareness = new Awareness(doc);
    awareness.setLocalState({ user: { ...this.user }, at: null });
    awareness.on("update", this.onAwarenessChange);
    awareness.on("change", this.onAwarenessPeers);
    doc.on("beforeTransaction", this.onBeforeTransaction);
    doc.on("afterTransaction", this.onAfterTransaction);
    doc.on("update", this.onLocalUpdate);
    return awareness;
  }

  /** Drops the local document (and what was not acknowledged) for a new, empty one. */
  private replaceDoc(): void {
    this.ydoc.off("update", this.onLocalUpdate);
    this.ydoc.off("beforeTransaction", this.onBeforeTransaction);
    this.ydoc.off("afterTransaction", this.onAfterTransaction);
    this.aware.off("update", this.onAwarenessChange);
    this.aware.off("change", this.onAwarenessPeers);
    this.aware.destroy();
    this.ydoc.destroy();
    this.ydoc = new Y.Doc();
    this.aware = this.makeAwareness(this.ydoc);
    this.synced = false;
    this.generation += 1;
    this.queue = [];
    this.ownLog = [];
    this.readAgainOwed = false;
    this.heldAfterOwed = [];
    this.inFlight = null;
    this.inFlightParts = [];
    this.unmergedSends = 0;
    this.cutCandidate = null;
    this.durable = null;
    this.savedKnown = null;
    this.clearStatusTimer();
    this.cleanState = null;
    this.sendSeq += 1;
    this.clearSendTimer();
    this.sendBackoff = 0;
    this.updatePeers();
  }

  /** A local change about to start from a state with nothing unacknowledged: that state is kept. */
  private onBeforeTransaction = (transaction: Y.Transaction): void => {
    if (this.destroyed || !transaction.local || transaction.origin === LIVE_REMOTE_ORIGIN || this.hasUnconfirmed()) return;
    this.cleanState = Y.encodeStateAsUpdate(this.ydoc);
    this.ownLog = [];
  };

  /**
   * A change from the room that took text this person typed away with an
   * element that came back (another person's move): the text is put back into
   * it, as this person's change (C1, `liveRescue.ts`). It has the editor's
   * origin, so this person's undo takes it as their own typing.
   */
  private onAfterTransaction = (transaction: Y.Transaction): void => {
    if (this.destroyed || transaction.origin !== LIVE_REMOTE_ORIGIN) return;
    rescueOwnText(this.ydoc, transaction, ySyncPluginKey, LIVE_RESCUE_ORIGIN, this.lostTextSince(), this.rescueContext);
  };

  /** What the room said about the remote transaction being applied (T084): set only while it is applied. */
  private rescueContext: RescueContext = {};

  /** Applies what the room sent, with what it said about it for the rescue. */
  private applyRemote(update: Uint8Array, context: RescueContext): void {
    this.rescueContext = context;
    try {
      Y.applyUpdate(this.ydoc, update, LIVE_REMOTE_ORIGIN);
    } finally {
      this.rescueContext = {};
    }
  }

  /**
   * Text of this tab that went with a block another person really deleted is told when it was not stored yet
   * (T104): from the first character typed since nothing was unconfirmed. Stored text the other person may have
   * seen, and deleted on purpose.
   */
  private lostTextSince(): LostText | undefined {
    if (!this.hasUnconfirmed() || this.cleanState === null || this.lostListeners.size === 0) return undefined;
    const from = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(this.cleanState)).get(this.ydoc.clientID) ?? 0;
    return {
      from,
      // What a block held then is not this person's loss, even where their own characters hold it now (round 4).
      clean: this.cleanState,
      report: (texts, kind) => {
        for (const listener of Array.from(this.lostListeners)) listener(texts, kind);
      },
    };
  }

  private onLocalUpdate = (update: Uint8Array, origin: unknown, _doc: Y.Doc, transaction: Y.Transaction): void => {
    if (origin === LIVE_REMOTE_ORIGIN || origin === LIVE_DROP_ORIGIN || this.destroyed) return;
    if (this.readAgainOwed) {
      // Built on a change that is not to be sent: kept unsent, and goes with it when the page is read again.
      this.heldAfterOwed.push(update);
      this.publish();
      return;
    }
    if (update.byteLength > LIVE_UPDATE_MAX_BYTES) {
      // Too large to send, ever (T084): taken back on this screen right after the change that made it (its editor's
      // sync is still running now, and a change made inside it would not reach the screen). Never queued.
      const client = this.ydoc.clientID;
      const from = transaction.beforeState.get(client) ?? 0;
      const to = transaction.afterState.get(client) ?? 0;
      const doc = this.ydoc;
      if (deletesExisting(transaction.deleteSet, client, from)) {
        // It also deleted content that existed (a paste over a selection or inside a paragraph, a type change of a
        // large block): deleting its own structs would keep those deletions. The page is read again instead, as
        // before T084, once what was sent before it is acknowledged (review round 1, finding 1).
        this.readAgainOwed = true;
        this.message = "too_large_pending";
        queueMicrotask(() => {
          if (!this.destroyed && this.ydoc === doc) this.readAgainIfDue();
        });
        this.publish();
        return;
      }
      queueMicrotask(() => {
        if (!this.destroyed && this.ydoc === doc && !this.dropOwnRange(from, to)) this.resetTooLarge({ before: this.queue.length > 0 || this.inFlight !== null });
      });
      return;
    }
    this.queue.push(update);
    this.ownLog.push(update);
    this.flush();
    this.publish();
  };

  /**
   * Takes back this tab's structs `from`..`to` (T084): they are deleted in this document (the editor shows the page
   * without them), and what the server gets for them, and for everything of this tab after them, is one update in
   * which their content is collected: their clocks must reach the server, or nothing later of this tab would apply.
   * The person is told. False when even that update would be over the limit (the caller reads the page again).
   */
  private dropOwnRange(from: number, to: number): boolean {
    if (to <= from) return true;
    const client = this.ydoc.clientID;
    Y.applyUpdate(this.ydoc, deleteRangeUpdate(client, from, to - from), LIVE_DROP_ORIGIN);
    const after = new Map(Y.decodeStateVector(Y.encodeStateVector(this.ydoc)));
    after.set(client, from);
    const replacement = Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVector(after));
    if (replacement.byteLength > LIVE_UPDATE_MAX_BYTES) return false;
    this.replacements.add(replacement);
    // What was queued or logged from `from` on is in the replacement (it carries the whole delete set too).
    const covered = (update: Uint8Array): boolean => {
      const meta = Y.parseUpdateMeta(update);
      return [...meta.from.entries()].every(([c, clock]) => c === client && clock >= from);
    };
    this.queue = [...this.queue.filter((update) => !covered(update)), replacement];
    this.ownLog = [...this.ownLog.filter((update) => !covered(update)), replacement];
    this.message = "too_large";
    this.flush();
    this.publish();
    return true;
  }

  /**
   * The outcome of a too-large change that cannot be taken back in place: the page is read again without what this
   * tab had not had acknowledged, and the person is told, also that text typed after it went with it.
   */
  private resetTooLarge(lost: { before?: boolean } = {}): void {
    const after = this.queue.length > 0 || this.heldAfterOwed.length > 0;
    this.replaceDoc();
    // `before`: changes made before the too-large one that the server never got went too (review round 2, B).
    this.message = lost.before === true ? "too_large_before" : after ? "too_large_after" : "too_large";
    this.rejoinLater();
    this.publish();
  }

  /** Reads the page again for an owed too-large change once nothing sent before it waits for its answer. */
  private readAgainIfDue(): void {
    if (!this.readAgainOwed || this.inFlight !== null || this.queue.length > 0) return;
    this.resetTooLarge();
  }

  /** A change of this tab that is not to be sent (refused as too large, or cut): taken back, or the page read again. */
  private takeBack(update: Uint8Array): void {
    const client = this.ydoc.clientID;
    const range = this.replacements.has(update) ? null : ownRangeOf(update, client);
    // A change that deleted content that existed is not taken back in place: the deletions would stay (round 1).
    if (range === null || deletesExisting(Y.decodeUpdate(update).ds, client, range.from) || !this.dropOwnRange(range.from, range.to)) this.resetTooLarge();
  }

  /**
   * What this tab owes the server (`missing`), in sends the room takes (T084): as it is when it fits, else as the
   * local changes it is made of (`ownLog`), less what the server has, and the rest (others' changes the server
   * lacks, the delete set). Null when even that is over the limit.
   */
  private sendsFor(missing: Uint8Array, serverState: Uint8Array): Uint8Array[] | null {
    if (missing.byteLength <= LIVE_UPDATE_MAX_BYTES) return [missing];
    const server = Y.encodeStateVectorFromUpdate(serverState);
    const parts = this.ownLog.map((update) => Y.diffUpdate(update, server)).filter((update) => !isEmptyUpdate(update));
    const covered = new Map(Y.decodeStateVector(server));
    const client = this.ydoc.clientID;
    covered.set(client, Math.max(covered.get(client) ?? 0, Y.decodeStateVector(Y.encodeStateVector(this.ydoc)).get(client) ?? 0));
    const rest = Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVector(covered));
    const sends = isEmptyUpdate(rest) ? parts : [...parts, rest];
    return sends.every((update) => update.byteLength <= LIVE_UPDATE_MAX_BYTES) ? sends : null;
  }

  // ─── Joining ───────────────────────────────────────────────────────────────

  /** Starts a join attempt: whatever an earlier one is still waiting for is ignored when it comes. */
  private newJoinAttempt(): void {
    this.joinAttempt += 1;
    this.attemptSettled = false;
    this.joined = false;
    this.clearJoinTimer();
  }

  /** Asks to join, within the current attempt. */
  private join(): void {
    if (this.destroyed || !this.socket.connected || this.attemptSettled) return;
    this.clearJoinTimer();
    const attempt = this.joinAttempt;
    this.socket.emit("page:join", { pageId: this.pageId }, (raw: unknown) => {
      if (attempt !== this.joinAttempt || this.destroyed) return;
      if (this.attemptSettled) {
        this.onLateJoinAck(joinAckOf(raw));
        return;
      }
      this.clearJoinTimer();
      this.onJoinAck(joinAckOf(raw));
    });
    // A join with no answer is asked again: an event can be lost on the way (a server that drops it is
    // also covered). The answer to any of them settles the attempt; a second join while the first runs
    // is answered `retry`. One that arrives after the first has finished runs as a join of its own: harmless
    // when it is answered ok, and when it is not the tab joins again (`onLateJoinAck`).
    this.joinTimer = setTimeout(() => {
      if (attempt === this.joinAttempt && !this.attemptSettled) this.join();
    }, JOIN_ANSWER_MS);
  }

  /**
   * An answer to one of an attempt's joins that comes after an earlier one settled the attempt as joined (review
   * round 1, I1). The join of a slow start is asked again while the first is still running; when a later one reaches
   * the server after the first has finished, it runs as a join of its own, and a join that is refused, or that the
   * server could not decide (`retry`), ends the membership the first one made. This tab would then be out of the
   * room without knowing it: "Saved", receiving nothing, until its next keystroke. So such an answer joins again;
   * until that is answered the tab is not in the room and says so. A late `ok` renewed the membership, and
   * `rate_limited` was refused before anything was touched: neither changes anything.
   */
  private onLateJoinAck(ack: PageJoinAck | null): void {
    if (!this.joined) return;
    if (ack !== null && (ack.ok || ack.reason === "rate_limited")) return;
    this.rejoinLater();
    this.publish();
  }

  private onJoinAck(ack: PageJoinAck | null): void {
    if (ack === null) {
      this.attemptSettled = true;
      this.refuse(undefined);
      return;
    }
    if (!ack.ok) {
      if (ack.retry === true) {
        this.message = "reconnecting";
        this.publish();
        this.joinTimer = setTimeout(() => this.join(), JOIN_RETRY_MS);
        return;
      }
      if (ack.reason === "rate_limited") {
        this.joinBackoff = this.joinBackoff === 0 ? BACKOFF_START_MS : Math.min(BACKOFF_MAX_MS, this.joinBackoff * 2);
        this.message = "reconnecting";
        this.publish();
        this.joinTimer = setTimeout(() => this.join(), this.joinBackoff);
        return;
      }
      this.attemptSettled = true;
      this.refuse(ack.reason === "limit" || ack.reason === "full" ? ack.reason : undefined);
      return;
    }

    this.attemptSettled = true;
    this.joinBackoff = 0;
    if (this.message === "reconnecting") this.message = undefined;
    if (this.epoch !== null && ack.epoch !== this.epoch) {
      // Another session of the document (research P5): what this tab holds cannot be merged into it.
      this.replaceDoc();
      this.resetReason = "epoch";
      this.resetLostChanges = false;
    this.resetDropped = undefined;
    }
    const sameSession = this.epoch !== null && ack.epoch === this.epoch;
    this.epoch = ack.epoch;
    this.joinVersion = ack.version;
    // The server's state, after any number of writes: no list of what it replaced comes with it (T084).
    this.applyRemote(ack.state, { copiesOnly: true, seen: Y.decodeStateVector(Y.encodeStateVectorFromUpdate(ack.state)).get(this.ydoc.clientID) ?? 0 });
    // A too-large change owed a read-again when the connection went (review round 2, B): what the server lacks would
    // carry it, so that is not sent. What this tab typed before it and the server does not have is (each local
    // change of it, less what the server has); the page is read again once those are acknowledged. Without the
    // right to edit nothing can be sent: the page is read again now, and the person told that earlier text went too.
    let owedSends: Uint8Array[] | null = null;
    if (this.readAgainOwed) {
      const server = Y.encodeStateVectorFromUpdate(ack.state);
      owedSends = this.ownLog.map((update) => Y.diffUpdate(update, server)).filter((update) => !isEmptyUpdate(update));
      if (!sameSession || !ack.canEdit) {
        this.resetTooLarge({ before: owedSends.length > 0 });
        return;
      }
    }
    // The transport cut this person's previous connection to the page (T084): the update that was in flight then
    // is what was cut. A current tab never sends an update over the limit, so one under it was not what the
    // transport cut (another tab of the person, another event of the socket) and is sent again (review round 1).
    const cut = owedSends === null && ack.cut === true && sameSession && this.cutCandidate !== null && this.cutCandidate.byteLength > LIVE_UPDATE_MAX_BYTES ? this.cutCandidate : null;
    this.cutCandidate = null;
    if (cut !== null) {
      this.queue = this.queue.filter((update) => update !== cut);
      const range = ownRangeOf(cut, this.ydoc.clientID);
      if (range !== null) {
        if (!this.dropOwnRange(range.from, range.to)) {
          this.attemptSettled = true;
          this.resetTooLarge({ before: true });
          return;
        }
      }
    }
    // What the server is missing of this tab's document is sent (C1): typing a process acknowledged and then lost
    // (killed before it saved) is not in the state it serves now, and later updates would build on it in vain. It
    // covers what was queued or in flight too.
    let resend: Uint8Array[] | null = owedSends;
    let owedButReadOnly = false;
    if (sameSession && owedSends === null) {
      const missing = Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVectorFromUpdate(ack.state));
      if (!isEmptyUpdate(missing)) {
        // In sends the room takes (T084): offline typing can add up to more than one send may carry.
        const sends = this.sendsFor(missing, ack.state);
        if (sends === null) {
          this.attemptSettled = true;
          this.resetTooLarge({ before: true });
          return;
        }
        if (ack.canEdit) resend = sends;
        // Edit rights lost at the very re-join that owes the server this tab's changes (round 2, M1): they stay
        // unconfirmed (never "Saved", leaving asks) and the person is told they were not stored.
        else {
          owedButReadOnly = true;
          this.queue = sends;
          this.inFlight = null;
        }
      }
    }
    // Durable is what the server says its state's numbers are: what it applied and has not saved is waited for.
    this.savedKnown = { inc: ack.inc, upTo: ack.saved };
    if (this.durable !== null || resend !== null) this.durable = ack.saved >= ack.applied ? null : { inc: ack.inc, n: ack.applied };
    this.joined = true;
    this.synced = true;
    const couldEdit = this.canEdit;
    this.canEdit = ack.canEdit;
    this.phase = "live";
    this.refusal = undefined;
    if (this.rejoinedForForbidden) {
      this.rejoinedForForbidden = false;
      if (!ack.canEdit && this.hasUnconfirmed()) this.message = "unsent";
    }
    // What was sent and not acknowledged goes again (applying it twice changes nothing).
    if (resend !== null) {
      this.queue = resend;
      this.inFlight = null;
    } else if (this.inFlight !== null) {
      this.queue.unshift(this.inFlight);
      this.inFlight = null;
    }
    this.armStatusCheck();
    if (!couldEdit && ack.canEdit && this.message === "unsent") this.message = undefined;
    if (owedButReadOnly) this.message = "unsent";
    this.flush();
    // Nothing before the owed change was left to send: the page is read again now.
    if (this.readAgainOwed) {
      this.resolveConnect({ canEdit: ack.canEdit });
      this.readAgainIfDue();
      if (this.readAgainOwed) this.publish();
      return;
    }
    // At a higher clock than any the others hold: the room removed this tab's state from their screens when it
    // left, at the clock they last received, and a state at that same clock would not be shown again (T104).
    const own = this.aware.getLocalState();
    if (own !== null) this.aware.setLocalState(own);
    this.scheduleAwareness(true);
    this.publish();
    this.resolveConnect({ canEdit: ack.canEdit });
  }

  private refuse(reason: "limit" | "full" | undefined): void {
    this.joined = false;
    this.phase = "refused";
    this.canEdit = false;
    this.refusal = reason === undefined ? {} : { reason };
    if (this.message === "reconnecting") this.message = undefined;
    this.publish();
    this.resolveConnect(reason === undefined ? { refused: true } : { refused: true, reason });
  }

  private resolveConnect(result: ConnectResult): void {
    const waiters = this.connectWaiters;
    this.connectWaiters = [];
    for (const resolve of waiters) resolve(result);
  }

  /** A re-join after `epoch` or `invalid`: three in a row, then one every ten seconds. */
  private rejoinLater(): void {
    this.newJoinAttempt();
    const now = Date.now();
    if (this.rejoinStreak < REJOINS_IN_A_ROW) {
      this.rejoinStreak += 1;
      this.lastRejoinAt = now;
      this.join();
      return;
    }
    const wait = Math.max(0, this.lastRejoinAt + REJOIN_EVERY_MS - now);
    this.joinTimer = setTimeout(() => {
      this.lastRejoinAt = Date.now();
      this.join();
    }, wait);
  }

  // ─── Sending ───────────────────────────────────────────────────────────────

  private hasUnconfirmed(): boolean {
    return this.queue.length > 0 || this.inFlight !== null || this.durable !== null || this.readAgainOwed;
  }

  // ─── Durability (C1) ───────────────────────────────────────────────────────

  /** An acknowledged update numbered `n` in document `inc`: durable at once if a save already holds it. */
  private acknowledged(inc: string, n: number): void {
    if (this.savedKnown !== null && this.savedKnown.inc === inc && this.savedKnown.upTo >= n) return;
    if (this.durable === null || this.durable.inc !== inc || this.durable.n < n) this.durable = { inc, n };
    this.armStatusCheck();
  }

  private onSaved = (payload: unknown): void => {
    if (this.destroyed || !isRecord(payload) || payload["pageId"] !== this.pageId) return;
    const { inc, upTo } = payload;
    if (typeof inc !== "string" || !isCount(upTo)) return;
    this.noteSaved(inc, upTo);
  };

  private noteSaved(inc: string, upTo: number): void {
    if (this.savedKnown === null || this.savedKnown.inc !== inc || this.savedKnown.upTo < upTo) this.savedKnown = { inc, upTo };
    if (this.durable !== null && this.durable.inc === inc && upTo >= this.durable.n) {
      this.durable = null;
      this.statusBackoff = 0;
      this.clearStatusTimer();
      if (this.closeIfReleased()) return;
      this.publish();
    }
  }

  /** While something acknowledged is not known durable, the server is asked after a while (3 s, then up to 30 s). */
  private armStatusCheck(): void {
    if (this.durable === null || this.statusTimer !== null || this.destroyed) return;
    const wait = this.statusBackoff === 0 ? STATUS_CHECK_MS : Math.min(BACKOFF_MAX_MS, this.statusBackoff);
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.statusBackoff = Math.min(BACKOFF_MAX_MS, wait * 2);
      this.askStatus();
    }, wait);
  }

  private askStatus(): void {
    if (this.destroyed || this.durable === null) return;
    if (!this.joined || !this.socket.connected) return; // the next join answers it
    const asked = this.durable;
    this.socket.emit("page:status", { pageId: this.pageId }, (raw: unknown) => {
      if (this.destroyed || this.durable !== asked) return;
      if (!isRecord(raw) || raw["ok"] !== true || typeof raw["inc"] !== "string" || !isCount(raw["applied"]) || !isCount(raw["saved"])) {
        // No live document here any more (or not a member): join again, which answers with the numbers.
        if (this.joined && this.socket.connected) this.rejoinLater();
        this.armStatusCheck();
        return;
      }
      const { inc, applied, saved } = raw;
      if (inc === asked.inc) this.noteSaved(inc, saved);
      else if (raw["epoch"] === this.epoch) {
        // Another document of the same session (the page moved to another process): its own numbers count.
        this.savedKnown = { inc, upTo: saved };
        this.durable = saved >= applied ? null : { inc, n: applied };
        if (this.durable === null && this.closeIfReleased()) return;
        this.publish();
      } else {
        this.rejoinLater();
      }
      this.armStatusCheck();
    });
  }

  private clearStatusTimer(): void {
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.statusTimer = null;
  }

  private flush(): void {
    if (this.destroyed || !this.joined || !this.canEdit || this.epoch === null) return;
    if (this.inFlight !== null || this.sendTimer !== null || this.queue.length === 0) return;
    if (!this.socket.connected) return;
    const single = this.unmergedSends > 0;
    let bytes = 0;
    let count = 0;
    while (count < this.queue.length && (count === 0 || (!single && bytes + this.queue[count]!.byteLength <= SEND_BYTES))) {
      bytes += this.queue[count]!.byteLength;
      count += 1;
    }
    let parts = this.queue.splice(0, count);
    let update = parts.length === 1 ? parts[0]! : Y.mergeUpdates(parts);
    if (update.byteLength > LIVE_UPDATE_MAX_BYTES && parts.length > 1) {
      // Each part is under the limit and their merge is not: they go one by one.
      this.queue.unshift(...parts.slice(1));
      parts = parts.slice(0, 1);
      update = parts[0]!;
    }
    if (update.byteLength > LIVE_UPDATE_MAX_BYTES) {
      // Never sent: the transport would cut it and the tab would send it again after every reconnect (T084).
      this.takeBack(update);
      return;
    }
    if (single) this.unmergedSends -= 1;
    this.inFlight = update;
    this.inFlightParts = parts;
    const seq = ++this.sendSeq;
    this.socket.emit("page:update", { pageId: this.pageId, epoch: this.epoch, update }, (raw: unknown) => {
      if (seq !== this.sendSeq || this.destroyed) return;
      this.onUpdateAck(updateAckOf(raw));
    });
  }

  private onUpdateAck(ack: PageUpdateAck): void {
    const sent = this.inFlight;
    const sentParts = this.inFlightParts;
    this.inFlight = null;
    this.inFlightParts = [];
    if (ack.ok) {
      this.acknowledged(ack.inc, ack.n);
      this.sendBackoff = 0;
      this.rejoinStreak = 0;
      this.forbiddenRejoinUsed = false;
      this.flush();
      if (this.readAgainOwed) {
        this.readAgainIfDue();
        return;
      }
      this.publish();
      return;
    }
    switch (ack.reason) {
      case "rate_limited": {
        if (sent !== null) this.queue.unshift(sent);
        this.sendBackoff = this.sendBackoff === 0 ? BACKOFF_START_MS : Math.min(BACKOFF_MAX_MS, this.sendBackoff * 2);
        this.sendTimer = setTimeout(() => {
          this.sendTimer = null;
          this.flush();
        }, this.sendBackoff);
        this.publish();
        return;
      }
      case "too_large": {
        // Not sent again (T084). A batch goes again part by part, so only the part refused is taken back; a single
        // change is taken back on this screen, and text typed after it stays and is sent. Only when that cannot be
        // done is the page read again without it (and text typed after it goes with it, as the message says).
        if (sentParts.length > 1) {
          this.queue.unshift(...sentParts);
          this.unmergedSends = sentParts.length;
          this.flush();
          this.publish();
          return;
        }
        if (sent === null) this.resetTooLarge();
        else this.takeBack(sent);
        return;
      }
      case "forbidden": {
        if (sent !== null) this.queue.unshift(sent);
        this.canEdit = false;
        if (!this.forbiddenRejoinUsed) {
          this.forbiddenRejoinUsed = true;
          this.rejoinedForForbidden = true;
          this.newJoinAttempt();
          this.join();
        } else {
          this.message = "unsent";
        }
        this.publish();
        return;
      }
      case "epoch":
      case "invalid": {
        if (sent !== null) this.queue.unshift(sent);
        this.rejoinLater();
        this.publish();
        return;
      }
    }
  }

  // ─── Events of the room ────────────────────────────────────────────────────

  private onConnect = (): void => {
    if (this.destroyed || !this.started) return;
    if (this.phase === "refused" || this.phase === "gone") return;
    this.phase = "joining";
    this.newJoinAttempt();
    this.join();
    this.publish();
  };

  private onDisconnect = (): void => {
    if (this.destroyed || !this.started) return;
    this.newJoinAttempt();
    this.sendSeq += 1;
    this.clearSendTimer();
    // The room may say at the next join that the transport cut this connection: then it was this update (T084).
    this.cutCandidate = this.inFlight;
    if (this.inFlight !== null) {
      this.queue.unshift(this.inFlight);
      this.inFlight = null;
      this.inFlightParts = [];
    }
    if (this.phase !== "refused" && this.phase !== "gone") this.phase = "offline";
    // The others' cursors are not current any more.
    const others = Array.from(this.aware.getStates().keys()).filter((id) => id !== this.ydoc.clientID);
    if (others.length > 0) removeAwarenessStates(this.aware, others, LIVE_REMOTE_ORIGIN);
    this.publish();
  };

  private onRemoteUpdate = (payload: unknown): void => {
    if (this.destroyed || !isRecord(payload) || payload["pageId"] !== this.pageId) return;
    // Before the join is answered the state in the answer holds it; an update of an earlier session must not land here.
    if (!this.joined) return;
    const update = toBytes(payload["update"]);
    if (update === null) return;
    try {
      this.applyRemote(update, { replaced: replacedOf(payload["replaced"]) });
    } catch {
      this.rejoinLater();
    }
  };

  private onRemoteAwareness = (payload: unknown): void => {
    if (this.destroyed || !isRecord(payload) || payload["pageId"] !== this.pageId || !this.joined) return;
    const update = toBytes(payload["update"]);
    if (update === null) return;
    try {
      applyAwarenessUpdate(this.aware, update, LIVE_REMOTE_ORIGIN);
    } catch {
      // Unreadable awareness is ignored.
    }
  };

  private onReset = (payload: unknown): void => {
    if (this.destroyed || !isRecord(payload) || payload["pageId"] !== this.pageId) return;
    const reason = payload["reason"];
    if (reason !== "restore" && reason !== "upgrade" && reason !== "external") return;
    // What this tab had sent or not and the server had not acknowledged goes with the document.
    this.resetLostChanges = this.hasUnconfirmed();
    const dropped = payload["dropped"];
    this.resetDropped = this.canEdit && (dropped === "version" || dropped === "partial" || dropped === "lost") ? dropped : undefined;
    this.replaceDoc();
    this.newJoinAttempt();
    this.epoch = null;
    this.resetReason = reason;
    this.join();
    this.publish();
  };

  private onNoticeEvent = (payload: unknown): void => {
    if (this.destroyed || !isRecord(payload) || payload["pageId"] !== this.pageId) return;
    const { blockId, kind, actorName } = payload;
    if (typeof blockId !== "string" || typeof actorName !== "string") return;
    if (kind !== "replaced" && kind !== "deleted" && kind !== "moved") return;
    for (const listener of Array.from(this.noticeListeners)) listener({ blockId, kind, actorName });
  };

  private onAccess = (payload: unknown): void => {
    if (this.destroyed || !isRecord(payload) || payload["pageId"] !== this.pageId) return;
    if (payload["canView"] === false) {
      this.joined = false;
      this.canEdit = false;
      this.phase = "gone";
      this.clearTimers();
      this.socket.emit("page:leave", { pageId: this.pageId });
      this.publish();
      return;
    }
    if (typeof payload["canEdit"] !== "boolean") return;
    this.canEdit = payload["canEdit"];
    if (this.canEdit && this.message === "unsent") this.message = undefined;
    if (!this.canEdit && this.hasUnconfirmed()) this.message = "unsent";
    this.flush();
    this.publish();
  };

  // ─── Awareness ─────────────────────────────────────────────────────────────

  private onAwarenessChange = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (this.destroyed) return;
    if (origin === LIVE_REMOTE_ORIGIN) {
      // Someone this tab had not seen: they learn of this person now, not at the next renewal.
      if (changes.added.some((id) => id !== this.ydoc.clientID)) this.scheduleAwareness(false);
      return;
    }
    const mine = this.ydoc.clientID;
    if (changes.added.includes(mine) || changes.updated.includes(mine) || changes.removed.includes(mine)) this.scheduleAwareness(false);
  };

  private onAwarenessPeers = (): void => {
    if (this.destroyed) return;
    this.updatePeers();
  };

  private updatePeers(): void {
    const peers: LivePeer[] = [];
    for (const [clientId, state] of this.aware.getStates()) {
      if (clientId === this.ydoc.clientID) continue;
      const peer = peerOf(clientId, state);
      if (peer !== null) peers.push(peer);
    }
    peers.sort((a, b) => a.clientId - b.clientId);
    const same =
      peers.length === this.peerSnapshot.length &&
      peers.every((peer, i) => {
        const before = this.peerSnapshot[i]!;
        return before.clientId === peer.clientId && before.id === peer.id && before.name === peer.name && before.color === peer.color;
      });
    if (same) return;
    this.peerSnapshot = peers;
    for (const listener of Array.from(this.peerListeners)) listener(peers);
  }

  /** At most one awareness message every 100 ms; `now` skips the wait (after a join). */
  private scheduleAwareness(now: boolean): void {
    this.awarenessDue = true;
    if (now) {
      this.flushAwareness(false);
      return;
    }
    if (this.awarenessTimer !== null) return;
    const wait = Math.max(0, this.lastAwarenessAt + AWARENESS_EVERY_MS - Date.now());
    if (wait === 0) {
      this.flushAwareness(false);
      return;
    }
    this.awarenessTimer = setTimeout(() => {
      this.awarenessTimer = null;
      this.flushAwareness(false);
    }, wait);
  }

  private flushAwareness(force: boolean): void {
    if (!this.awarenessDue && !force) return;
    if (!this.joined || !this.socket.connected) return;
    this.awarenessDue = false;
    this.lastAwarenessAt = Date.now();
    const update = encodeAwarenessUpdate(this.aware, [this.ydoc.clientID]);
    this.socket.emit("page:awareness", { pageId: this.pageId, update });
  }

  // ─── State ─────────────────────────────────────────────────────────────────

  private setPhase(phase: LivePhase): void {
    this.phase = phase;
    this.publish();
  }

  private computeState(): LiveState {
    const unconfirmed = this.hasUnconfirmed();
    let save: SaveState;
    if (this.phase === "offline") save = "offline";
    else if (this.phase === "refused" || this.phase === "gone") save = "readonly";
    else if (!this.synced) save = unconfirmed ? "saving" : "saved";
    // Connected, with a document on the screen, and not in the room (a join asked and not answered, or answered
    // `retry`): nothing can be sent, so it is not "Saving…", and nothing typed now is stored, so it is not "Saved".
    else if (!this.joined) save = "offline";
    // Read-only with changes the server did not take: the status must not say they are stored.
    else if (!this.canEdit) save = unconfirmed ? "offline" : "readonly";
    else save = unconfirmed ? "saving" : "saved";
    return {
      save,
      // Offline the person goes on typing; a document that has not had the server's state is not edited.
      canEdit: this.canEdit && this.synced && this.phase !== "refused" && this.phase !== "gone",
      phase: this.phase,
      generation: this.generation,
      unconfirmed,
      synced: this.synced,
      ...(this.resetReason !== undefined ? { resetReason: this.resetReason } : {}),
      ...(this.resetReason !== undefined && this.resetLostChanges ? { resetLostChanges: true } : {}),
      ...(this.resetReason !== undefined && this.resetDropped !== undefined ? { resetDropped: this.resetDropped } : {}),
      ...(this.message !== undefined ? { message: this.message } : {}),
      ...(this.refusal !== undefined ? { refusal: this.refusal } : {}),
    };
  }

  private publish(): void {
    if (this.destroyed || this.closeIfReleased()) return;
    const next = this.computeState();
    const before = this.snapshot;
    if (
      before.save === next.save &&
      before.canEdit === next.canEdit &&
      before.phase === next.phase &&
      before.generation === next.generation &&
      before.unconfirmed === next.unconfirmed &&
      before.synced === next.synced &&
      before.resetReason === next.resetReason &&
      before.resetLostChanges === next.resetLostChanges &&
      before.resetDropped === next.resetDropped &&
      before.message === next.message &&
      before.refusal?.reason === next.refusal?.reason &&
      (before.refusal === undefined) === (next.refusal === undefined)
    ) {
      return;
    }
    this.snapshot = next;
    for (const listener of Array.from(this.stateListeners)) listener(next);
  }

  private clearSendTimer(): void {
    if (this.sendTimer !== null) clearTimeout(this.sendTimer);
    this.sendTimer = null;
  }

  private clearJoinTimer(): void {
    if (this.joinTimer !== null) clearTimeout(this.joinTimer);
    this.joinTimer = null;
  }

  private clearTimers(): void {
    this.clearSendTimer();
    this.clearJoinTimer();
    this.clearStatusTimer();
    if (this.awarenessTimer !== null) clearTimeout(this.awarenessTimer);
    this.awarenessTimer = null;
  }
}
