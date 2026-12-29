/**
 * The live page documents held by this process (spec 079, sections 7.1, 7.6).
 *
 * While a page is open, one Yjs document per page lives here; its rows are
 * written from it (the projection) and it is saved to `PageCollabState` so a
 * crash loses at most about a second. The page room talks to it only through
 * the seven exported functions.
 *
 * Lifecycle of one page in one process:
 *  - acquire: take the Redis fence (`fence.ts`; any Redis failure answers
 *    `{fenced:true}`), then load: a `PageCollabState` row is used when its
 *    epoch is set, its state decodes to a non-empty document and its
 *    `projectedVersion` equals the page's `contentVersion` (the document keeps
 *    that epoch and is projected at once, which stores edits a crash left
 *    unprojected); otherwise the document is built from the rows under a new
 *    random epoch;
 *  - edits: projected 2 s after the last update, at the latest 10 s after the
 *    first unprojected one, at once when the last socket leaves, and on
 *    shutdown; state saved at most 1 s after an update; the fence renewed
 *    every 5 s;
 *  - drop: 30 s after the last socket leaves (and only if still nobody is in
 *    it or being admitted): projected, saved, fence released, forgotten;
 *  - the lease: the time a renewal (or the acquire) was SENT is the lease
 *    start; once `now - leaseStart >= FENCE_TTL_MS - LEASE_MARGIN_MS` the
 *    fence may have expired and another process may own the page. That is
 *    checked immediately before every applied update, state save, projection
 *    transaction and reset, and by every renewal; a renewal that finds the
 *    fence taken counts the same. Then the document is forgotten WITHOUT
 *    projecting or saving, and the room is told `page:reset` with a fresh
 *    epoch that names no document (every client re-joins);
 *  - `PageCollabState` is written compare-and-set on `updatedAt`: the document
 *    keeps the `updatedAt` it last read (at load) or wrote, and a save only
 *    lands when the row still carries it (no row seen: only a create, which a
 *    row made meanwhile refuses). A save that does not land means another
 *    owner wrote: the lost path above. A crash leaves the row as the next load
 *    reads it, and a reset writes over its own token, so both still work;
 *  - a row that cannot become a document node is carried as an opaque island
 *    (see `rowsToDocument`); its row is never rewritten.
 *
 * One projection pass per page runs at a time; a request made while one runs
 * is folded into one follow-up pass. A pass whose rows another writer changed
 * (`contentVersion` moved) writes nothing and resets the document from rows.
 *
 * Timers are made only through `deps.schedule` and time read only from
 * `deps.now`, so tests move time by hand.
 *
 * Registries are kept per `processId`, so two "processes" can be simulated in
 * one test process; in production there is one.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { Prisma } from "@prisma/client";
import { Y_FRAGMENT, applyServerOp, docToYDoc, opaqueBlockNode, topLevelBlockIds, yDocIsEmpty, type ServerOp, type ServerOpResult } from "@axon/page-doc";
import type { SocketService } from "../../../lib/socket-service.js";
import { BlockContentError } from "../page-block-row.js";
import { projectDocumentBlocks } from "../page-block.service.js";
import { signersOfForms } from "../page-place.js";
import { readPageRowsForLive, type LiveRow } from "./page-rows.js";
import { FENCE_RENEW_EVERY_MS, FENCE_TTL_MS, acquireFence, releaseFence, renewFence, type FenceOptions } from "./fence.js";
import { keepUnprojectedChanges, type KeptOutcome } from "./kept-changes.js";
import { isPermanentFailure } from "./failure-kind.js";
import { clearUnprojected, isMarkedUnprojected, markUnprojected } from "./unprojected-mark.js";
import {
  PROJECTION_ORIGIN,
  afterProjection,
  documentIds,
  errorClass,
  lookUpBlockIds,
  newServerBlockId,
  hasStaleOpaque,
  prepareDocument,
  rowsToDocument,
  type OpaqueRow,
} from "./projection.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export type LiveDoc = {
  pageId: string;
  workspaceId: string;
  epoch: string;
  /**
   * This in-memory document (fix round 1 of phases 10-11, C1): new at every build and every reset. The numbers of
   * `durabilityOf` count within it; a client compares them only under the same `inc`.
   */
  inc: string;
  ydoc: Y.Doc;
  projectedVersion: number;
  lastActorId: string | null;
  /** Who changed it since the last pass that read it. */
  actorIds: Set<string>;
  sockets: Set<string>;
};

export type LiveScheduler = (run: () => void, afterMs: number) => () => void;
export type LiveLogger = {
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
};

export type LiveDeps = {
  prisma: PrismaClient;
  redis: Redis;
  emitToPage: SocketService["emitToPage"];
  processId: string;
  now: () => number;
  /** One-shot timers (debounce, persist, renewal, drop, bounds). Default: unref'd `setTimeout`. */
  schedule?: LiveScheduler;
  /** After a projection: `page:updated {pageId}` to the people who can open the page. Default: not sent. */
  pageUpdated?: (page: { pageId: string; workspaceId: string }) => Promise<void> | void;
  /**
   * An event to some sockets of a page's room (the `page:notice` of a server
   * write). Only sockets that are members of the room receive it; the others
   * are skipped. Default: not sent.
   */
  emitToSockets?: (pageId: string, socketIds: string[], event: string, payload: unknown) => void;
  /**
   * How long a server write whose projection failed waits for a later pass to
   * store it before it answers `PAGE_WRITE_PENDING` (fix round 1, I1). Default
   * `PENDING_WRITE_WAIT_MS`.
   */
  pendingWriteWaitMs?: number;
  /** Ids for blocks the server has to name. Default: `newServerBlockId`. */
  newBlockId?: () => string;
  /** Default: the console. */
  log?: LiveLogger;
};

export type ProjectResult = { status: "ok"; version: number } | { status: "external_write" };
/** One pass: `committed` when the rows hold the document as it was when the pass read it (written, or already equal). */
type PassResult = ProjectResult & { committed: boolean };

/** How long, in all, a server write waits for its operations to be stored after a pass failed (R-D15). */
export const PENDING_WRITE_WAIT_MS = 5_000;
/** How often such a write asks for another pass meanwhile. */
const PENDING_WRITE_RETRY_MS = 250;

/**
 * A server write whose operations are in the live document (people see them)
 * but could not be stored within `PENDING_WRITE_WAIT_MS`: the database failed.
 * They stay in the document and a later pass stores them (R-D15); the caller
 * must not send the write again.
 */
export class PendingWriteError extends Error {
  readonly code = "PAGE_WRITE_PENDING";
  constructor(readonly pageId: string) {
    super("The change is on the page and will be stored, but could not be saved yet; do not send it again.");
    this.name = "PendingWriteError";
  }
}

/** An update refused because the document would grow past `LIVE_DOC_MAX_BYTES`; the room answers `too_large`. */
export class LiveDocTooLargeError extends Error {
  constructor() {
    super("the live document would exceed its size limit");
    this.name = "LiveDocTooLargeError";
  }
}

/** An update for a document this process no longer holds (dropped, reset away, fence lost). */
export class LiveDocNotHeldError extends Error {
  constructor() {
    super("the live document is not held by this process");
    this.name = "LiveDocNotHeldError";
  }
}

// ─── Numbers ─────────────────────────────────────────────────────────────────

export const PROJECT_DEBOUNCE_MS = 2_000;
export const PROJECT_FORCE_MS = 10_000;
export const PERSIST_AFTER_MS = 1_000;
export const DROP_AFTER_MS = 30_000;
/** Encoded state a live document may reach; `PageCollabState.state` is bounded by it too. */
export const LIVE_DOC_MAX_BYTES = 8 * 1024 * 1024;
/** Shutdown: how long one document may take to project and save, and the whole flush. */
export const FLUSH_PER_DOC_MS = 4_000;
export const FLUSH_TOTAL_MS = 20_000;
export const FLUSH_CONCURRENCY = 8;
/** The lease ends this long before the fence's TTL would, measured from when the renewal was sent. */
export const LEASE_MARGIN_MS = 3_000;
/** A failed state save is tried again after 1 s, 2 s, 4 s ... at most this long. */
export const PERSIST_BACKOFF_MAX_MS = 30_000;
/** A failing save is logged at most once per page per this interval. */
export const PERSIST_WARN_EVERY_MS = 60_000;

/** Origin of updates that came from a socket (the room relays those itself). */
export const CLIENT_ORIGIN = "page-live:client";
/** Origin of the writes of a server operation (`applyServerOps`). */
export const SERVER_ORIGIN = "page-live:server";

// ─── State ───────────────────────────────────────────────────────────────────

type Cancel = () => void;

type Internals = {
  deps: LiveDeps;
  registry: Registry;
  owned: boolean;
  /** Encoded size so far: the initial state plus the bytes of every update accepted since, pending or not (an upper bound). */
  size: number;
  /** Incremented by every reset: a pass that started before one does not touch the state after it. */
  generation: number;
  /** Acquires that returned this document and whose socket has not been added yet. */
  pendingGrants: number;
  /** When the last successful renewal (or the acquire) was sent: see the lease in the file comment. */
  leaseStart: number;
  /** Every id that was a row of this page at load or during this session (kept on undo whatever its shape). */
  knownIds: Set<string>;
  /** The server's copy of every row carried opaque this session. */
  opaqueRows: Map<string, OpaqueRow>;
  /** `PageCollabState.updatedAt` as last read or written by this document; null when no row was seen. */
  stateToken: Date | null;
  persistFailures: number;
  lastPersistWarnAt: number | null;
  /** A reset in progress; a pass waits for it. */
  resetting: Promise<void> | null;
  /** Updates applied to this document (`inc`), from sockets and from the server. */
  appliedSeq: number;
  /** The highest `appliedSeq` a committed `PageCollabState` write holds. */
  savedSeq: number;
  /**
   * The highest `appliedSeq` a committed projection holds (fix round 2 of phases 10-11, R1); -1 for a document
   * loaded from a saved state until its first committed projection (the state may hold edits the rows do not).
   */
  projectedSeq: number;
  /**
   * A reset is owed (fix round 3, R2): the rows moved under the document and the version that keeps its unprojected
   * changes could not be written yet. Until the reset happens the document is not let go (drop, idle drop) and its
   * state is not replaced; a shutdown saves it for the next process, whose build keeps it as a version.
   */
  resetOwed: boolean;
  /** The page's "unprojected" mark (`unprojected-mark.ts`) as this document last wrote it; unknown after a load. */
  unprojectedMark: "set" | "clear" | "unknown";
  debounce: Cancel | null;
  force: Cancel | null;
  persistTimer: Cancel | null;
  renew: Cancel | null;
  drop: Cancel | null;
  projecting: Promise<ProjectResult> | null;
  projectAgain: boolean;
  /** Told the outcome of the next pass that starts (a server operation waits for the pass that stores it). */
  passWaiters: Array<{ resolve: (pass: PassResult) => void; reject: (err: unknown) => void }>;
  /**
   * The server writes the current document holds and no committed pass has
   * stored yet (fix round 3, N5): one record per `applyServerOps` call, while
   * its writer waits. A pass copies the set when it reads the document and, on
   * a commit, marks exactly those records stored. A reset empties it: nothing
   * from before can be marked by a later pass.
   */
  heldWrites: Set<WriteRecord>;
  /** Writers waiting to learn what became of a block written while the rows could not take it (`whenBlockSettled`, T104). */
  blockWatchers: Map<string, Array<(fate: BlockFate) => void>>;
  persisting: Promise<void> | null;
  persistAgain: boolean;
  dropping: boolean;
  forgotten: Promise<void> | null;
  /**
   * While `applyServerOps` applies operations: the ids of the blocks they replace (T084, item 2). The update the room
   * gets names them (`replaced`), so a client tells a replace from a move: both delete an element and insert one
   * with the same `blockId`, and a client puts its own text back into a moved block, never into a replaced one.
   */
  replacing: string[] | null;
  detach: () => void;
};

type Registry = {
  processId: string;
  docs: Map<string, LiveDoc>;
  building: Map<string, Promise<LiveDoc | null>>;
  /** Fence releases in flight; a new acquire of the page waits for its release first. */
  releasing: Map<string, Promise<unknown>>;
  flushing: Promise<void> | null;
  /**
   * The process is leaving (`drainLiveDocs`, R-D11): no document is built or
   * joined any more, and no client update is applied; what is held is flushed.
   */
  draining: boolean;
};

const registries = new Map<string, Registry>();
const internals = new WeakMap<LiveDoc, Internals>();
/** Work started by timers, so a caller (tests, shutdown) can wait for it. */
const backgroundWork = new Set<Promise<unknown>>();

function registryFor(processId: string): Registry {
  let registry = registries.get(processId);
  if (!registry) {
    registry = { processId, docs: new Map(), building: new Map(), releasing: new Map(), flushing: null, draining: false };
    registries.set(processId, registry);
  }
  return registry;
}

function defaultSchedule(run: () => void, afterMs: number): Cancel {
  const timer = setTimeout(run, afterMs);
  timer.unref();
  return () => clearTimeout(timer);
}

const consoleLogger: LiveLogger = {
  warn: (obj, msg) => console.warn(`[page-live] ${msg}`, obj),
  error: (obj, msg) => console.error(`[page-live] ${msg}`, obj),
};

const scheduleOf = (deps: LiveDeps): LiveScheduler => deps.schedule ?? defaultSchedule;
const logOf = (deps: LiveDeps): LiveLogger => deps.log ?? consoleLogger;
const fenceOptions = (deps: LiveDeps): FenceOptions => ({ schedule: scheduleOf(deps) });

function background(run: () => Promise<unknown>): void {
  const work = run().catch(() => undefined);
  backgroundWork.add(work);
  void work.finally(() => backgroundWork.delete(work));
}

/** Resolves once no timer-started work is running (it waits for work that work starts, too). */
export async function whenLiveWorkSettled(): Promise<void> {
  while (backgroundWork.size > 0) await Promise.allSettled([...backgroundWork]);
}

/**
 * The sockets of a document. Adding one is how the room registers a socket it
 * acquired the document for: that consumes one pending grant and cancels a
 * scheduled drop.
 */
class LiveSockets extends Set<string> {
  onAdd: (() => void) | null = null;

  override add(value: string): this {
    super.add(value);
    this.onAdd?.();
    return this;
  }
}

function cancel(timer: Cancel | null): null {
  timer?.();
  return null;
}

function cancelProjectionTimers(inn: Internals): void {
  inn.debounce = cancel(inn.debounce);
  inn.force = cancel(inn.force);
}

function cancelAllTimers(inn: Internals): void {
  cancelProjectionTimers(inn);
  inn.persistTimer = cancel(inn.persistTimer);
  inn.renew = cancel(inn.renew);
  inn.drop = cancel(inn.drop);
}

function leaseValid(inn: Internals): boolean {
  return inn.deps.now() - inn.leaseStart < FENCE_TTL_MS - LEASE_MARGIN_MS;
}

/** True while the document is ours; a lease that ran out takes the lost path here. */
function stillOurs(live: LiveDoc, inn: Internals): boolean {
  if (!inn.owned) return false;
  if (leaseValid(inn)) return true;
  giveUp(live, inn, "lease");
  return false;
}

function held(live: LiveDoc): Internals | null {
  const inn = internals.get(live);
  if (!inn || !inn.owned || inn.registry.docs.get(live.pageId) !== live) return null;
  return stillOurs(live, inn) ? inn : null;
}

// ─── Document updates ────────────────────────────────────────────────────────

function attach(live: LiveDoc, inn: Internals): void {
  const doc = live.ydoc;
  const listener = (update: Uint8Array, origin: unknown): void => {
    if (!inn.owned) return;
    // A socket's bytes are counted when they are accepted (pending ones fire no event).
    if (origin !== CLIENT_ORIGIN) {
      inn.size += update.byteLength;
      inn.appliedSeq += 1;
    }
    // What the server writes into the document reaches the room here; a socket's updates the room relays itself.
    // A server write that replaced blocks says which (T084): a client's rescue must not take them for moves.
    if (origin !== CLIENT_ORIGIN) {
      const replaced = origin === SERVER_ORIGIN && inn.replacing !== null && inn.replacing.length > 0 ? inn.replacing : null;
      inn.deps.emitToPage(live.pageId, "page:update", replaced === null ? { pageId: live.pageId, update } : { pageId: live.pageId, update, replaced });
    }
    schedulePersist(live, inn);
    if (origin !== PROJECTION_ORIGIN) scheduleProjection(live, inn);
  };
  doc.on("update", listener);
  inn.detach = () => doc.off("update", listener);
}

function scheduleProjection(live: LiveDoc, inn: Internals): void {
  const schedule = scheduleOf(inn.deps);
  cancel(inn.debounce);
  inn.debounce = schedule(() => {
    inn.debounce = null;
    triggerProjection(live, inn);
  }, PROJECT_DEBOUNCE_MS);
  if (!inn.force) {
    inn.force = schedule(() => {
      inn.force = null;
      triggerProjection(live, inn);
    }, PROJECT_FORCE_MS);
  }
}

function triggerProjection(live: LiveDoc, inn: Internals): void {
  background(async () => {
    try {
      await projectNow(inn.deps, live);
    } catch (err) {
      logOf(inn.deps).warn({ pageId: live.pageId, errorClass: errorClass(err) }, "live projection failed; retrying");
    }
  });
}

/**
 * Applies a client's update and answers its number in this document (`live.inc`): the update is durable once a
 * `page:saved` names that number or a later one (C1). Throws when Yjs refuses the bytes, the document is too
 * large or no longer held here.
 */
export async function applyClientUpdate(_deps: LiveDeps, live: LiveDoc, update: Uint8Array, userId: string): Promise<number> {
  const inn = held(live);
  if (!inn) throw new LiveDocNotHeldError();
  // A leaving process takes no more typing: the client keeps it and sends it to the next process (same epoch).
  if (inn.registry.draining) throw new LiveDocNotHeldError();
  if (inn.size + update.byteLength > LIVE_DOC_MAX_BYTES) {
    // The running sum over-counts (updates overlap); measure the real size (pending structs included) only when it says "too big".
    inn.size = Y.encodeStateAsUpdate(live.ydoc).byteLength;
    if (inn.size + update.byteLength > LIVE_DOC_MAX_BYTES) throw new LiveDocTooLargeError();
  }
  Y.applyUpdate(live.ydoc, update, CLIENT_ORIGIN);
  // Counted (and saved) whether or not it fired an event: an update Yjs keeps pending is in the saved state too.
  inn.size += update.byteLength;
  inn.appliedSeq += 1;
  schedulePersist(live, inn);
  live.lastActorId = userId;
  live.actorIds.add(userId);
  return inn.appliedSeq;
}

/**
 * What of this document is durable (C1): `applied` updates so far, of which `saved` are in a committed
 * `PageCollabState` write. Null when the document is not held here.
 */
export function durabilityOf(live: LiveDoc): { inc: string; applied: number; saved: number } | null {
  const inn = internals.get(live);
  if (!inn || !inn.owned) return null;
  return { inc: live.inc, applied: inn.appliedSeq, saved: inn.savedSeq };
}

// ─── Projection ──────────────────────────────────────────────────────────────

/**
 * Projects the document into rows now (see the file comment). Passes are
 * serialised per page; a call made while one runs gets the result of one
 * follow-up pass shared by every such call. `external_write`: nothing was
 * written and the document was reset (another writer changed the rows, the
 * document could not be stored, or the page was deleted, in which case the
 * document is dropped). A document this process no longer holds is never
 * written: the answer is `ok` with its last projected version.
 */
export async function projectNow(_deps: LiveDeps, live: LiveDoc): Promise<ProjectResult> {
  const inn = held(live);
  if (!inn) return { status: "ok", version: live.projectedVersion };
  if (inn.projecting) {
    inn.projectAgain = true;
    return inn.projecting;
  }
  const run = (async (): Promise<ProjectResult> => {
    try {
      let result: ProjectResult = { status: "ok", version: live.projectedVersion };
      // A pass that throws while a follow-up was asked for still runs that follow-up, once (fix round 2, N2):
      // its callers and waiters were promised it; a second throw ends the run.
      let followedThrow = false;
      do {
        inn.projectAgain = false;
        // A reset in progress finishes first: a pass never starts from the document it is replacing.
        while (inn.resetting) await inn.resetting.catch(() => undefined);
        const waiters = inn.passWaiters.splice(0);
        let pass: PassResult;
        try {
          pass = inn.owned ? await onePass(live, inn) : { status: "ok", version: live.projectedVersion, committed: false };
        } catch (err) {
          for (const waiter of waiters) waiter.reject(err);
          if (followedThrow || !inn.projectAgain || !inn.owned) throw err;
          followedThrow = true;
          continue;
        }
        for (const waiter of waiters) waiter.resolve(pass);
        result = pass.status === "ok" ? { status: "ok", version: pass.version } : { status: "external_write" };
      } while (inn.projectAgain && inn.owned);
      return result;
    } finally {
      inn.projecting = null;
    }
  })();
  inn.projecting = run;
  return run;
}

const MAX_ID_LOOKUPS = 3;

async function onePass(live: LiveDoc, inn: Internals): Promise<PassResult> {
  const { deps } = inn;
  const log = logOf(deps);
  const unchanged = (): PassResult => ({ status: "ok", version: live.projectedVersion, committed: false });
  cancelProjectionTimers(inn);
  if (yDocIsEmpty(live.ydoc)) return unchanged();
  const generation = inn.generation;
  const stale = (): boolean => !inn.owned || inn.generation !== generation;

  // Which ids are rows of this page and which of another; ids that arrive while this is asked are asked about next.
  const known = { own: new Set<string>(inn.knownIds), foreign: new Set<string>() };
  const asked = new Set<string>();
  try {
    for (let round = 0; round < MAX_ID_LOOKUPS; round++) {
      const fresh = documentIds(live.ydoc).filter((id) => !asked.has(id));
      if (fresh.length === 0) break;
      for (const id of fresh) asked.add(id);
      const found = await lookUpBlockIds(deps.prisma, live.pageId, fresh);
      for (const id of found.own) known.own.add(id);
      for (const id of found.foreign) known.foreign.add(id);
      if (stale()) return unchanged();
    }
  } catch (err) {
    retryLater(live, inn);
    throw err;
  }

  // Repairing ids writes into the document: only while it is ours.
  if (!stillOurs(live, inn)) return unchanged();
  let blocks;
  // The server writes in the document as this pass reads it (copied in the same synchronous step).
  const carried = [...inn.heldWrites];
  try {
    blocks = prepareDocument(live.ydoc, known, deps.newBlockId ?? newServerBlockId, inn.opaqueRows, (blockId) =>
      log.warn({ pageId: live.pageId, blockId }, "an opaque node the server did not make was left out"),
    );
  } catch (err) {
    return resetForUnstorableContent(live, inn, err);
  }
  if (blocks === null) return unchanged();
  // What this pass stores, counted in the same synchronous step as the document was read (R1).
  const seqAtRead = inn.appliedSeq;

  const actorId = live.lastActorId;
  const actorIds = [...live.actorIds];
  live.actorIds.clear();
  if (!stillOurs(live, inn)) return unchanged();
  let outcome;
  try {
    const signers = await signersOfForms(deps.prisma, { id: live.pageId, workspaceId: live.workspaceId }, actorIds, blocks);
    outcome = await projectDocumentBlocks(deps.prisma, live.pageId, {
      expectedVersion: live.projectedVersion,
      blocks,
      actorId,
      signers,
    });
  } catch (err) {
    // The next pass writes what this one did not.
    for (const id of actorIds) live.actorIds.add(id);
    if (err instanceof BlockContentError) return stale() ? unchanged() : resetForUnstorableContent(live, inn, err);
    // The database refuses what the document holds, and will again (R3): reset rather than hold the page for ever.
    if (isPermanentFailure(err)) return stale() ? unchanged() : resetForUnstorableContent(live, inn, err);
    retryLater(live, inn);
    throw err;
  }
  // The rows now hold the document as this pass read it (written, or already equal): so do the writes it carried,
  // whatever happened to the document meanwhile.
  if (outcome.status === "written" || outcome.status === "unchanged") {
    markStored(inn, carried, outcome.version);
    if (!stale()) inn.projectedSeq = Math.max(inn.projectedSeq, seqAtRead);
    // The rows hold exactly what this pass read; a block it did not read is not decided yet (an undo may bring it back).
    const read = new Set(blocks.map((block) => block.id));
    settleBlocks(inn, (blockId) => (read.has(blockId) ? "stored" : null));
  }
  if (outcome.status === "written") {
    // The document's own bookkeeping only while it is still this document; what the commit did happens regardless.
    if (!stale()) {
      live.projectedVersion = outcome.version;
      for (const id of outcome.created) inn.knownIds.add(id);
      schedulePersist(live, inn);
    }
    await afterProjection(
      { prisma: deps.prisma, redis: deps.redis, pageUpdated: deps.pageUpdated, warn: (obj, msg) => log.warn(obj, msg) },
      { pageId: live.pageId, workspaceId: outcome.workspaceId },
      actorId,
    );
    return { status: "ok", version: outcome.version, committed: true };
  }
  // A reset (or the loss of the fence) while the pass was running: its state is no longer ours to update.
  if (stale()) return unchanged();

  switch (outcome.status) {
    case "unchanged":
      return { status: "ok", version: outcome.version, committed: true };
    case "deleted":
      // Never written for a deleted page; the room's access re-check takes its sockets out.
      await forget(live, inn, { release: true });
      return { status: "external_write", committed: false };
    case "conflict": {
      log.warn({ pageId: live.pageId }, "live document reset: the rows were changed by another writer");
      const dropped = await keepBeforeReset(live, inn);
      if (dropped === "retry" || stale()) return unchanged();
      await resetInner(live, inn, "external", dropped);
      return { status: "external_write", committed: false };
    }
  }
}

/**
 * Before a reset that replaces the document with the rows (R1): when it holds changes no committed projection
 * stored, they are kept as a version of the page first (`kept-changes.ts`). Answers what the room is told
 * (`dropped`), undefined when there was nothing unprojected, or "retry" when the version could not be written
 * (the database): then nothing is reset now, so the saved live state is not replaced before the version is
 * committed, and the pass is tried again at the force interval.
 */
async function keepBeforeReset(live: LiveDoc, inn: Internals): Promise<KeptOutcome | "retry" | undefined> {
  if (inn.appliedSeq <= inn.projectedSeq) return undefined;
  const log = logOf(inn.deps);
  try {
    const kept = await keepUnprojectedChanges(inn.deps.prisma, {
      pageId: live.pageId,
      workspaceId: live.workspaceId,
      ydoc: live.ydoc,
      opaqueRows: inn.opaqueRows,
      actorId: live.lastActorId,
      newId: inn.deps.newBlockId ?? newServerBlockId,
    });
    // The version holds them now: a crash before the reset's first state save must not keep them twice.
    await clearUnprojected(inn.deps.redis, live.pageId)
      .then(() => {
        inn.unprojectedMark = "clear";
      })
      .catch(() => undefined);
    // Counts only: never the text.
    log.warn(
      { pageId: live.pageId, outcome: kept.outcome, blocks: kept.blocks, skipped: kept.skipped },
      kept.outcome === "lost" ? "live document reset: unprojected changes could not be kept" : "live document reset: unprojected changes kept as a page version",
    );
    return kept.outcome;
  } catch (err) {
    if (isPermanentFailure(err)) {
      // Trying again gives the same answer (R3): the page must not be held for ever. Reset; nothing could be kept.
      log.error({ pageId: live.pageId, errorClass: errorClass(err) }, "live document reset: unprojected changes could not be kept (the failure will not pass)");
      return "lost";
    }
    log.warn({ pageId: live.pageId, errorClass: errorClass(err) }, "live document reset deferred: unprojected changes could not be kept as a version yet");
    inn.resetOwed = true;
    retryLater(live, inn);
    return "retry";
  }
}

/**
 * What became of a block a writer put on a live page while the rows could not take it (PAGE_WRITE_PENDING):
 * `stored` (its row exists), `gone` (the document that held it went without storing it, or a reset replaced it
 * with rows that do not hold it: nothing can bring it back), or `unknown` (no document of this process holds the
 * page, or it went with its state saved for another process, which may store it).
 */
export type BlockFate = "stored" | "gone" | "unknown";

function settleBlocks(inn: Internals, decide: (blockId: string) => BlockFate | null): void {
  for (const [blockId, watchers] of [...inn.blockWatchers]) {
    const fate = decide(blockId);
    if (fate === null) continue;
    inn.blockWatchers.delete(blockId);
    for (const watcher of watchers) watcher(fate);
  }
}

/** How long `whenBlockSettled` waits at most: past it, the answer is `unknown` (fix round 1 of batch B). */
export const BLOCK_SETTLE_MAX_MS = 10 * 60_000;

/**
 * Resolves once it is known what became of block `blockId` of page `pageId` (see `BlockFate`): at once when its
 * row exists, else with the pass, the reset or the end of this process's live document that decides it (T104),
 * and `unknown` after `BLOCK_SETTLE_MAX_MS` when none did (a block someone deleted on a page that stays open).
 */
export async function whenBlockSettled(deps: LiveDeps, pageId: string, blockId: string): Promise<BlockFate> {
  const live = registries.get(deps.processId)?.docs.get(pageId);
  const inn = live ? held(live) : null;
  const rowExists = async () => (await deps.prisma.pageBlock.count({ where: { id: blockId, pageId } })) > 0;
  if (!inn) return (await rowExists()) ? "stored" : "unknown";
  // Watched before the row is read: a pass that commits meanwhile settles it.
  const settled = new Promise<BlockFate>((resolve) => {
    let stopTimer: Cancel = () => undefined;
    const watcher = (fate: BlockFate) => {
      stopTimer();
      resolve(fate);
    };
    const watchers = inn.blockWatchers.get(blockId) ?? [];
    watchers.push(watcher);
    inn.blockWatchers.set(blockId, watchers);
    stopTimer = scheduleOf(deps)(() => {
      const left = (inn.blockWatchers.get(blockId) ?? []).filter((w) => w !== watcher);
      if (left.length > 0) inn.blockWatchers.set(blockId, left);
      else inn.blockWatchers.delete(blockId);
      resolve("unknown");
    }, BLOCK_SETTLE_MAX_MS);
  });
  if (await rowExists()) settleBlocks(inn, (id) => (id === blockId ? "stored" : null));
  return settled;
}

/** One server write (one `applyServerOps` call): stored by a committed pass, with that commit's version. */
type WriteRecord = { stored: boolean; version: number };

function markStored(inn: Internals, carried: WriteRecord[], version: number): void {
  for (const record of carried) {
    record.stored = true;
    record.version = version;
    inn.heldWrites.delete(record);
  }
}

/** Content that can never be stored: write nothing, rebuild from rows, so the room is not stuck on it. */
async function resetForUnstorableContent(live: LiveDoc, inn: Internals, err: unknown): Promise<PassResult> {
  logOf(inn.deps).warn({ pageId: live.pageId, errorClass: errorClass(err) }, "live document reset: content cannot be stored");
  const generation = inn.generation;
  const dropped = await keepBeforeReset(live, inn);
  if (dropped === "retry" || !inn.owned || inn.generation !== generation) {
    return { status: "ok", version: live.projectedVersion, committed: false };
  }
  await resetInner(live, inn, "external", dropped);
  return { status: "external_write", committed: false };
}

/** A pass that failed for a reason outside the document (the database) is tried again at the force interval. */
function retryLater(live: LiveDoc, inn: Internals): void {
  if (!inn.owned || inn.force) return;
  inn.force = scheduleOf(inn.deps)(() => {
    inn.force = null;
    triggerProjection(live, inn);
  }, PROJECT_FORCE_MS);
}

// ─── Persistence ─────────────────────────────────────────────────────────────

function schedulePersist(live: LiveDoc, inn: Internals, afterMs: number = PERSIST_AFTER_MS): void {
  if (inn.persistTimer || !inn.owned) return;
  inn.persistTimer = scheduleOf(inn.deps)(() => {
    inn.persistTimer = null;
    background(async () => {
      try {
        await persistNow(live, inn);
        inn.persistFailures = 0;
      } catch (err) {
        // The database is failing: back off (1 s, 2 s, 4 s ... 30 s) and say so at most once a minute.
        inn.persistFailures += 1;
        const now = inn.deps.now();
        if (inn.lastPersistWarnAt === null || now - inn.lastPersistWarnAt >= PERSIST_WARN_EVERY_MS) {
          inn.lastPersistWarnAt = now;
          logOf(inn.deps).warn(
            { pageId: live.pageId, errorClass: errorClass(err), failures: inn.persistFailures },
            "live document state not saved; retrying",
          );
        }
        schedulePersist(live, inn, Math.min(PERSIST_AFTER_MS * 2 ** (inn.persistFailures - 1), PERSIST_BACKOFF_MAX_MS));
      }
    });
  }, afterMs);
}

/** Saves the document's state now; one write per page at a time, and the latest state wins. */
function persistNow(live: LiveDoc, inn: Internals): Promise<void> {
  if (!inn.owned) return Promise.resolve();
  if (inn.persisting) {
    inn.persistAgain = true;
    return inn.persisting;
  }
  const run = (async () => {
    try {
      do {
        inn.persistAgain = false;
        if (!(await writeState(live, inn))) {
          giveUp(live, inn, "state");
          return;
        }
      } while (inn.persistAgain && inn.owned);
    } finally {
      inn.persisting = null;
    }
  })();
  inn.persisting = run;
  return run;
}

/**
 * One compare-and-set write of the document's state (see the file comment).
 * False when the document is no longer ours or another owner wrote the row.
 */
async function writeState(live: LiveDoc, inn: Internals): Promise<boolean> {
  if (!stillOurs(live, inn)) return false;
  const { prisma } = inn.deps;
  // What this write holds, counted in the same synchronous step as the state is encoded (C1).
  const upTo = inn.appliedSeq;
  // Whether it holds changes no projection stored (R2): marked in Redis before such a state is written.
  const unprojected = inn.appliedSeq > inn.projectedSeq;
  const inc = live.inc;
  const announce = (): void => {
    if (live.inc !== inc || upTo <= inn.savedSeq) return;
    inn.savedSeq = upTo;
    inn.deps.emitToPage(live.pageId, "page:saved", { pageId: live.pageId, inc, upTo });
  };
  const data = {
    state: Buffer.from(Y.encodeStateAsUpdate(live.ydoc)),
    epoch: live.epoch,
    projectedVersion: live.projectedVersion,
  };
  if (unprojected && inn.unprojectedMark !== "set") {
    await markUnprojected(inn.deps.redis, live.pageId);
    inn.unprojectedMark = "set";
  }
  const afterWrite = async (): Promise<void> => {
    announce();
    if (!unprojected && inn.unprojectedMark !== "clear") {
      try {
        await clearUnprojected(inn.deps.redis, live.pageId);
        inn.unprojectedMark = "clear";
      } catch {
        // Left set: at worst the next build keeps a version that was not needed.
      }
    }
  };
  const token = inn.stateToken;
  // The write may not land once the lease could have ended (another process may own the page by then): it runs in
  // a transaction whose statements are cancelled at the end of the lease (fix round 1 of phases 10-11, I2). A write
  // that is cancelled, or whose process dies while it waits, commits nothing.
  const bounded = <T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
    prisma.$transaction(
      async (tx) => {
        const left = leaseLeft(inn);
        if (left <= 0) throw new LiveDocNotHeldError();
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(left))}`);
        return write(tx);
      },
      { maxWait: Math.max(1, Math.min(2_000, Math.floor(leaseLeft(inn)))), timeout: FENCE_TTL_MS },
    );
  if (token === null) {
    try {
      const row = await bounded((tx) => tx.pageCollabState.create({ data: { pageId: live.pageId, ...data }, select: { updatedAt: true } }));
      inn.stateToken = row.updatedAt;
      await afterWrite();
      return true;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
      throw err;
    }
  }
  // Strictly later than the token, so the next compare names this write and no other.
  const next = new Date(Math.max(Date.now(), token.getTime() + 1));
  const written = await bounded((tx) =>
    tx.pageCollabState.updateMany({
      where: { pageId: live.pageId, updatedAt: token },
      data: { ...data, updatedAt: next },
    }),
  );
  if (written.count === 0) return false;
  inn.stateToken = next;
  await afterWrite();
  return true;
}

/** Milliseconds of the lease left (it ends `LEASE_MARGIN_MS` before the fence's TTL would). */
function leaseLeft(inn: Internals): number {
  return FENCE_TTL_MS - LEASE_MARGIN_MS - (inn.deps.now() - inn.leaseStart);
}

// ─── Fence renewal and loss ──────────────────────────────────────────────────

function scheduleRenewal(live: LiveDoc, inn: Internals): void {
  inn.renew = scheduleOf(inn.deps)(() => {
    inn.renew = null;
    background(() => renewOnce(live, inn));
  }, FENCE_RENEW_EVERY_MS);
}

async function renewOnce(live: LiveDoc, inn: Internals): Promise<void> {
  if (!stillOurs(live, inn)) return;
  // The lease is counted from the send: the key's TTL started no earlier than this.
  const sentAt = inn.deps.now();
  const answer = await renewFence(inn.deps.redis, live.pageId, inn.registry.processId, fenceOptions(inn.deps));
  if (!inn.owned) return;
  if (answer === "owned") {
    inn.leaseStart = sentAt;
    scheduleRenewal(live, inn);
  } else if (answer === "lost") {
    giveUp(live, inn, "lost");
  } else if (stillOurs(live, inn)) {
    scheduleRenewal(live, inn);
  }
}

/**
 * Another process may own the page now: stop, write nothing, tell the room.
 * The reset carries a fresh epoch that names no document, so every client
 * re-joins (and is told to retry while another process holds the fence).
 */
function giveUp(live: LiveDoc, inn: Internals, why: "lost" | "lease" | "state"): void {
  if (!inn.owned) return;
  logOf(inn.deps).warn({ pageId: live.pageId, why }, "live document given up: the page may be owned by another process");
  void forget(live, inn, { release: false });
  inn.deps.emitToPage(live.pageId, "page:reset", { pageId: live.pageId, epoch: randomUUID(), reason: "external" });
}

/**
 * Forgets a document: no more updates, timers, projections or saves. With
 * `release`, the fence is released (compare-and-delete) and a new acquire of
 * the page waits for that first. Idempotent.
 */
function forget(live: LiveDoc, inn: Internals, opts: { release: boolean }): Promise<void> {
  if (inn.forgotten) return inn.forgotten;
  // A block the document no longer holds is gone with it; one it still holds may be stored from its saved state by the
  // next owner (and when another process may own the page, nothing here can tell).
  const holds = new Set(topLevelBlockIds(live.ydoc));
  settleBlocks(inn, (blockId) => (opts.release && !holds.has(blockId) ? "gone" : "unknown"));
  inn.owned = false;
  // A server operation waiting for a pass that will not run now: its write was not stored.
  for (const waiter of inn.passWaiters.splice(0)) waiter.resolve({ status: "external_write", committed: false });
  cancelAllTimers(inn);
  inn.detach();
  if (live.sockets instanceof LiveSockets) live.sockets.onAdd = null;
  const { registry } = inn;
  if (registry.docs.get(live.pageId) === live) registry.docs.delete(live.pageId);
  if (!opts.release) {
    inn.forgotten = Promise.resolve();
    return inn.forgotten;
  }
  const release = releaseFence(inn.deps.redis, live.pageId, registry.processId, fenceOptions(inn.deps)).then((answer) => {
    if (answer === "error") logOf(inn.deps).warn({ pageId: live.pageId }, "live document fence not released; it expires on its own");
  });
  registry.releasing.set(live.pageId, release);
  inn.forgotten = release.finally(() => {
    if (registry.releasing.get(live.pageId) === release) registry.releasing.delete(live.pageId);
  });
  return inn.forgotten;
}

// ─── Acquire, leave, drop ────────────────────────────────────────────────────

export function getLiveDoc(pageId: string): LiveDoc | undefined {
  for (const registry of registries.values()) {
    const live = registry.docs.get(pageId);
    if (live) return live;
  }
  return undefined;
}

export async function acquireLiveDoc(deps: LiveDeps, pageId: string): Promise<{ live: LiveDoc } | { fenced: true }> {
  const registry = registryFor(deps.processId);
  // A process that is leaving builds and grants nothing: the join is told to retry, and lands on the next process (R-D11).
  if (registry.draining) return { fenced: true };
  const existing = registry.docs.get(pageId);
  if (existing) return { live: grant(existing) };

  let pending = registry.building.get(pageId);
  if (!pending) {
    pending = build(deps, registry, pageId).finally(() => registry.building.delete(pageId));
    registry.building.set(pageId, pending);
  }
  const live = await pending;
  // Fenced, or lost again between the build and this caller (another process owns it now).
  if (!live || registry.docs.get(pageId) !== live) return { fenced: true };
  return { live: grant(live) };
}

/**
 * The caller will add a socket: until it does, a drop must not take the
 * document. A scheduled drop is cancelled; when nobody is in the document yet a
 * fresh drop is armed, so a grant that is never registered cannot keep the
 * document forever (at the drop it counts once more, then no longer).
 */
function grant(live: LiveDoc): LiveDoc {
  const inn = internals.get(live);
  if (!inn) return live;
  inn.pendingGrants += 1;
  inn.drop = cancel(inn.drop);
  if (live.sockets.size === 0) armDrop(live, inn);
  return live;
}

/**
 * A page that is missing or deleted when its document is built: the acquire fails. The room answers the join
 * `{ ok: false, retry: true }`, as for anything it could not decide; the join asked next finds no page and is refused.
 */
class LivePageMissingError extends Error {
  constructor() {
    super("page not found");
    this.name = "LivePageMissingError";
  }
}

/** The build of a process that started leaving while it ran: nothing is registered. */
class LiveDrainingError extends Error {
  constructor() {
    super("the process is leaving");
    this.name = "LiveDrainingError";
  }
}

/** A saved state with unprojected changes could not be kept as a version yet (the database): the build waits. */
class StaleStateNotKeptError extends Error {
  constructor() {
    super("the saved state could not be kept yet");
    this.name = "StaleStateNotKeptError";
  }
}

/**
 * The build's half of R2 (fix round 3 of phases 10-11): a saved state that is not usable because the rows moved,
 * and that holds changes no projection stored (the page's "unprojected" mark), is stored as a page version before
 * the document is built from the rows. A failure that can pass refuses the build (`StaleStateNotKeptError`: the
 * join is told to retry, the state stays); one that cannot is logged and the build goes on ("lost"). A state with
 * nothing unprojected writes no version.
 */
async function keepStaleState(deps: LiveDeps, pageId: string, workspaceId: string, bytes: Uint8Array, opaque: ReadonlyMap<string, OpaqueRow>): Promise<void> {
  if (!(await isMarkedUnprojected(deps.redis, pageId))) return;
  const saved = new Y.Doc();
  try {
    try {
      Y.applyUpdate(saved, new Uint8Array(bytes));
    } catch {
      return; // unreadable: nothing can be kept from it
    }
    if (yDocIsEmpty(saved)) return;
    const log = logOf(deps);
    try {
      const kept = await keepUnprojectedChanges(deps.prisma, { pageId, workspaceId, ydoc: saved, opaqueRows: opaque, actorId: null, newId: deps.newBlockId ?? newServerBlockId });
      log.warn(
        { pageId, outcome: kept.outcome, blocks: kept.blocks, skipped: kept.skipped },
        kept.outcome === "lost" ? "saved live state: unprojected changes could not be kept" : "saved live state: unprojected changes kept as a page version",
      );
    } catch (err) {
      if (!isPermanentFailure(err)) {
        log.warn({ pageId, errorClass: errorClass(err) }, "saved live state not kept yet; the page opens when it is");
        throw new StaleStateNotKeptError();
      }
      log.error({ pageId, errorClass: errorClass(err) }, "saved live state: unprojected changes could not be kept (the failure will not pass)");
    }
    await clearUnprojected(deps.redis, pageId).catch(() => undefined);
  } finally {
    saved.destroy();
  }
}

/** A page's rows as a document (rows that cannot be nodes carried opaque, logged once by id). */
function documentFromRows(deps: LiveDeps, pageId: string, rows: LiveRow[]): { ydoc: Y.Doc; opaque: Map<string, OpaqueRow> } {
  const built = rowsToDocument(rows, (blockIds) =>
    logOf(deps).warn({ pageId, blockIds }, "rows carried opaque in the live document: they cannot be document nodes"),
  );
  return { ydoc: docToYDoc(built.doc), opaque: built.opaque };
}

async function build(deps: LiveDeps, registry: Registry, pageId: string): Promise<LiveDoc | null> {
  await registry.releasing.get(pageId);
  const leaseStart = deps.now();
  const fence = await acquireFence(deps.redis, pageId, deps.processId, fenceOptions(deps));
  if (fence !== "owned") return null;

  try {
    const rows = await readPageRowsForLive(deps.prisma, pageId);
    if (!rows) throw new LivePageMissingError();
    const state = await deps.prisma.pageCollabState.findUnique({ where: { pageId } });
    // The opaque rows are known from the rows even when the saved state is used (it carries their islands).
    const fromRows = documentFromRows(deps, pageId, rows.blocks);
    // A saved state the rows moved under, holding changes no projection stored (R2): kept as a version first.
    if (state && state.epoch !== "" && state.projectedVersion !== rows.contentVersion) {
      await keepStaleState(deps, pageId, rows.workspaceId, state.state, fromRows.opaque);
    }
    let fromState = state ? usableState(state, rows.contentVersion) : null;
    if (fromState && hasStaleOpaque(fromState, fromRows.opaque)) {
      // Saved while a row was opaque that no longer is: projecting it would write the island over the row.
      logOf(deps).warn({ pageId }, "live document saved state holds a stale opaque row; rebuilt from rows");
      fromState.destroy();
      fromState = null;
    }

    // The process started leaving while this was read: nothing is registered (the drain would not see it); the
    // fence is released below. From this check to `registry.docs.set` nothing awaits.
    if (registry.draining) throw new LiveDrainingError();
    const sockets = new LiveSockets();
    const live: LiveDoc = {
      pageId,
      workspaceId: rows.workspaceId,
      epoch: fromState && state ? state.epoch : randomUUID(),
      inc: randomUUID(),
      ydoc: fromState ?? fromRows.ydoc,
      projectedVersion: rows.contentVersion,
      lastActorId: null,
      actorIds: new Set(),
      sockets,
    };
    const inn: Internals = {
      deps,
      registry,
      owned: true,
      size: Y.encodeStateAsUpdate(live.ydoc).byteLength,
      generation: 0,
      pendingGrants: 0,
      leaseStart,
      knownIds: new Set(rows.blocks.map((row) => row.id)),
      opaqueRows: fromRows.opaque,
      stateToken: state?.updatedAt ?? null,
      persistFailures: 0,
      lastPersistWarnAt: null,
      resetting: null,
      appliedSeq: 0,
      savedSeq: 0,
      projectedSeq: fromState ? -1 : 0,
      resetOwed: false,
      // Unknown at load: the first state write sets or clears it.
      unprojectedMark: "unknown",
      debounce: null,
      force: null,
      persistTimer: null,
      renew: null,
      drop: null,
      projecting: null,
      projectAgain: false,
      passWaiters: [],
      heldWrites: new Set(),
      blockWatchers: new Map(),
      persisting: null,
      persistAgain: false,
      dropping: false,
      forgotten: null,
      replacing: null,
      detach: () => undefined,
    };
    sockets.onAdd = () => {
      if (inn.pendingGrants > 0) inn.pendingGrants -= 1;
      inn.drop = cancel(inn.drop);
    };
    internals.set(live, inn);
    attach(live, inn);
    registry.docs.set(pageId, live);
    scheduleRenewal(live, inn);

    // Loaded from a saved state: edits a crash left unprojected are stored now.
    if (fromState) {
      try {
        await projectNow(deps, live);
      } catch (err) {
        logOf(deps).warn({ pageId, errorClass: errorClass(err) }, "live document loaded from saved state; projection failed");
      }
    }
    return live;
  } catch (err) {
    await releaseFence(deps.redis, pageId, deps.processId, fenceOptions(deps));
    if (err instanceof LivePageMissingError) throw err;
    if (err instanceof LiveDrainingError) return null;
    if (err instanceof StaleStateNotKeptError) return null; // the join is told to retry; the state stays
    // Nothing in a row may keep a page from opening for good: the join is told to retry.
    logOf(deps).error({ pageId, errorClass: errorClass(err) }, "live document could not be built");
    return null;
  }
}

/** The saved document, when it may be used (see the file comment); null otherwise. */
function usableState(state: { state: Uint8Array; epoch: string; projectedVersion: number }, contentVersion: number): Y.Doc | null {
  if (state.epoch === "" || state.projectedVersion !== contentVersion) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(state.state));
  } catch {
    return null;
  }
  return yDocIsEmpty(doc) ? null : doc;
}

export async function leaveLiveDoc(deps: LiveDeps, pageId: string, socketId: string): Promise<void> {
  const registry = registries.get(deps.processId);
  const live = registry?.docs.get(pageId);
  if (!live) return;
  // A socket that never entered the document must not be able to drop it (another socket may be joining).
  if (!live.sockets.has(socketId)) return;
  live.sockets.delete(socketId);
  if (live.sockets.size > 0) return;
  const inn = held(live);
  if (!inn) return;
  // The last one out: project now, drop later.
  scheduleOf(inn.deps)(() => triggerProjection(live, inn), 0);
  armDrop(live, inn);
}

function armDrop(live: LiveDoc, inn: Internals): void {
  cancel(inn.drop);
  inn.drop = scheduleOf(inn.deps)(() => {
    inn.drop = null;
    fireDrop(live, inn);
  }, DROP_AFTER_MS);
}

function fireDrop(live: LiveDoc, inn: Internals): void {
  if (!inn.owned || inn.dropping || live.sockets.size > 0) return;
  if (inn.pendingGrants > 0) {
    // Someone was given the document and has not come in yet: wait one more interval, then no longer.
    inn.pendingGrants = 0;
    armDrop(live, inn);
    return;
  }
  inn.dropping = true;
  background(async () => {
    try {
      await drop(live, inn);
    } finally {
      inn.dropping = false;
    }
  });
}

async function drop(live: LiveDoc, inn: Internals): Promise<void> {
  const log = logOf(inn.deps);
  try {
    await projectNow(inn.deps, live);
  } catch (err) {
    log.warn({ pageId: live.pageId, errorClass: errorClass(err) }, "live document not projected at drop");
  }
  if (!inn.owned) return;
  try {
    await persistNow(live, inn);
  } catch (err) {
    log.warn({ pageId: live.pageId, errorClass: errorClass(err) }, "live document state not saved at drop");
  }
  if (!inn.owned) return;
  // Someone came back (or is being admitted) while this ran: keep it.
  if (live.sockets.size > 0) return;
  // A reset is owed (R2): the document holds what no row and no version does. It is kept, and tried again.
  if (inn.pendingGrants > 0 || inn.resetOwed) {
    armDrop(live, inn);
    return;
  }
  await forget(live, inn, { release: true });
}

// ─── Reset ───────────────────────────────────────────────────────────────────

/**
 * Rebuilds a held document from the rows under a new epoch and tells the room.
 * Waits for the projection pass in flight (so it never starts from rows older
 * than a commit this process made), and a pass that starts meanwhile waits for
 * the reset. A rebuild that fails drops the document: the room gets a reset
 * with a fresh epoch and the next join is told to retry.
 */
export async function resetLiveDoc(deps: LiveDeps, pageId: string, reason: "restore" | "upgrade" | "external"): Promise<void> {
  const live = registries.get(deps.processId)?.docs.get(pageId);
  if (!live) return;
  let inn = held(live);
  while (inn && (inn.projecting || inn.resetting)) {
    await (inn.projecting ?? inn.resetting)?.catch(() => undefined);
    inn = held(live);
  }
  if (!inn) return;
  const current = inn;
  // A writer's reset (R1): what the document holds that no projection stored is kept as a version first; a version
  // that cannot be written yet leaves the document as it is (its next pass meets the rows' new version and tries again).
  const run = (async () => {
    const generation = current.generation;
    const dropped = await keepBeforeReset(live, current);
    if (dropped === "retry" || !current.owned || current.generation !== generation) return;
    await resetInner(live, current, reason, dropped);
  })().finally(() => {
    current.resetting = null;
  });
  current.resetting = run;
  await run;
}

async function resetInner(live: LiveDoc, inn: Internals, reason: "restore" | "upgrade" | "external", dropped?: KeptOutcome): Promise<void> {
  const { pageId } = live;
  const log = logOf(inn.deps);
  const rows = await readPageRowsForLive(inn.deps.prisma, pageId);
  if (!stillOurs(live, inn)) return;
  if (!rows) {
    await forget(live, inn, { release: true });
    return;
  }
  let rebuilt: { ydoc: Y.Doc; opaque: Map<string, OpaqueRow> };
  try {
    rebuilt = documentFromRows(inn.deps, pageId, rows.blocks);
  } catch (err) {
    log.error({ pageId, errorClass: errorClass(err) }, "live document cannot be rebuilt from rows; dropped");
    await forget(live, inn, { release: true });
    inn.deps.emitToPage(pageId, "page:reset", { pageId, epoch: randomUUID(), reason });
    return;
  }
  const { ydoc } = rebuilt;
  inn.detach();
  const old = live.ydoc;
  live.ydoc = ydoc;
  attach(live, inn);
  old.destroy();
  inn.size = Y.encodeStateAsUpdate(ydoc).byteLength;
  inn.generation += 1;
  // The rebuilt document holds none of the writes the old one held; one already stored stays stored.
  inn.heldWrites.clear();
  // A block the rows do not hold went with the old document: nothing can bring it back now.
  const inRows = new Set(rows.blocks.map((row) => row.id));
  settleBlocks(inn, (blockId) => (inRows.has(blockId) ? "stored" : "gone"));
  for (const row of rows.blocks) inn.knownIds.add(row.id);
  for (const [id, row] of rebuilt.opaque) inn.opaqueRows.set(id, row);
  live.epoch = randomUUID();
  // A new document: what it holds came from the rows (durable); its numbers start again.
  live.inc = randomUUID();
  inn.appliedSeq = 0;
  inn.savedSeq = 0;
  inn.projectedSeq = 0;
  inn.resetOwed = false;
  live.projectedVersion = rows.contentVersion;
  cancelProjectionTimers(inn);
  // `dropped`: the old document held changes no row did; where they went (R1).
  inn.deps.emitToPage(pageId, "page:reset", { pageId, epoch: live.epoch, reason, ...(dropped ? { dropped } : {}) });
  schedulePersist(live, inn);
}

// ─── Writers that are not editors (spec 079, T014–T017) ──────────────────────

let writerDeps: LiveDeps | null = null;

/**
 * The deps block-row writers use to reach this process's live documents. The
 * page room sets them when it starts and clears them when it stops; null means
 * the live layer is off and every writer writes rows directly.
 */
export function setLiveDeps(deps: LiveDeps | null): void {
  writerDeps = deps;
}

export function currentLiveDeps(): LiveDeps | null {
  return writerDeps;
}

/** pageId -> socketId -> the block id the socket's awareness last put its cursor in. */
const cursorBlocks = new Map<string, Map<string, string>>();

/**
 * Records the block a socket's cursor is in (`at` of its awareness), or forgets
 * it (`null`). Used only to address `page:notice`; never to decide access.
 */
export function setSocketAt(pageId: string, socketId: string, at: string | null): void {
  let byPage = cursorBlocks.get(pageId);
  if (at === null) {
    byPage?.delete(socketId);
    if (byPage?.size === 0) cursorBlocks.delete(pageId);
    return;
  }
  if (!byPage) {
    byPage = new Map();
    cursorBlocks.set(pageId, byPage);
  }
  byPage.set(socketId, at);
}

/** The sockets whose last recorded cursor is in `blockId` of `pageId`. */
export function socketsAt(pageId: string, blockId: string): string[] {
  const byPage = cursorBlocks.get(pageId);
  if (!byPage) return [];
  return [...byPage].filter(([, at]) => at === blockId).map(([socketId]) => socketId);
}

/** This process's live document of a page, once a build in flight has finished; undefined when there is none. */
export async function liveDocOf(deps: LiveDeps, pageId: string): Promise<LiveDoc | undefined> {
  const registry = registries.get(deps.processId);
  if (!registry) return undefined;
  const building = registry.building.get(pageId);
  if (building) await building.catch(() => null);
  const live = registry.docs.get(pageId);
  return live && held(live) ? live : undefined;
}

/**
 * What a server operation sees of the document while it decides: a copy of it
 * (`ydoc`) and `apply`, which applies one operation to that copy and records it.
 * The planner returns whether the recorded operations are to be applied.
 */
export type LivePlanner<T> = (doc: { ydoc: Y.Doc; apply: (op: ServerOp) => ServerOpResult }) => { commit: boolean; value: T };

export type ServerOpsOutcome<T> =
  /** The document is not held here (any more): nothing was applied. */
  | { status: "not_held" }
  /** The planner said no: nothing was applied. */
  | { status: "refused"; value: T }
  /**
   * Applied as one transaction. `stored`: the pass that followed wrote it into
   * the rows (`version` is then the page's `contentVersion`). Not stored: the
   * document was reset or lost before the rows took it; the operations are gone.
   */
  | { status: "applied"; value: T; ops: ServerOp[]; stored: boolean; version: number }
  /** Applied, but no pass could store it within `pendingWriteWaitMs` (the database): a later pass will (R-D15). */
  | { status: "pending"; ops: ServerOp[] };

/**
 * Applies a server operation (one or several, as one unit) to a held document,
 * then projects it (spec 079 T014, R-D9).
 *
 * The critical section is synchronous: once no projection pass and no reset is
 * running, the planner decides on a copy of the document, the operations it
 * recorded are applied to the document in ONE Yjs transaction (people on the
 * page receive one `page:update`), and the pass that stores them is started,
 * all without yielding. No database transaction is open here and none is waited
 * for while the section runs; the pass takes the page row lock itself. A
 * refusal (or an operation the copy refused) applies nothing.
 */
export async function applyServerOps<T>(
  _deps: LiveDeps,
  live: LiveDoc,
  actorId: string | null,
  plan: LivePlanner<T>,
): Promise<ServerOpsOutcome<T>> {
  let inn = held(live);
  while (inn && (inn.projecting || inn.resetting)) {
    await (inn.projecting ?? inn.resetting)?.catch(() => undefined);
    inn = held(live);
  }
  if (!inn) return { status: "not_held" };

  // ── critical section: nothing below awaits until the pass has started ──
  const scratch = new Y.Doc();
  let planned: { commit: boolean; value: T };
  const ops: ServerOp[] = [];
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(live.ydoc));
    planned = plan({
      ydoc: scratch,
      apply: (op) => {
        const result = applyServerOp(scratch, op, null);
        if (result.ok) ops.push(op);
        return result;
      },
    });
  } finally {
    scratch.destroy();
  }
  if (!planned.commit) return { status: "refused", value: planned.value };
  if (ops.length === 0) return { status: "applied", value: planned.value, ops, stored: true, version: live.projectedVersion };

  const doc = live.ydoc;
  inn.replacing = replacedBlockIds(ops);
  try {
    doc.transact(() => {
      for (const op of ops) {
        // The copy took every one of them from the same state: the document takes them too.
        const result = applyServerOp(doc, op, SERVER_ORIGIN);
        if (!result.ok) throw new Error(`server operation refused by the document after its copy took it: ${result.reason}`);
      }
    }, SERVER_ORIGIN);
  } finally {
    inn.replacing = null;
  }
  if (actorId !== null) {
    live.lastActorId = actorId;
    live.actorIds.add(actorId);
  }

  const current = inn;
  const record: WriteRecord = { stored: false, version: 0 };
  current.heldWrites.add(record);
  const generation = current.generation;
  const pass = nextPass(current);
  void projectNow(current.deps, live).catch(() => undefined);
  // ── end of the critical section ──

  // The first pass that starts after the operations is this one (none was running): no earlier pass can have
  // read them. If it ends without storing them, no other pass can store them before this writer decides (see
  // the report of fix round 3): a document still held and of the same generation after a pass that did not
  // throw is one with no nodes, never written, and the caller writes directly then, as before. Either way the
  // record decides, not the pass result.
  let verdict: WriteVerdict;
  try {
    try {
      await pass;
      verdict = (await decideWrite(current, generation, record)) ?? "not_stored";
    } catch {
      verdict = await storeAfterFailedPass(live, current, generation, record);
    }
  } finally {
    // The writer stops waiting: its record leaves the set, also when the answer is "pending" (a later pass
    // stores the operations; nobody reads the record then). The set stays as small as the writers waiting.
    current.heldWrites.delete(record);
  }
  if (verdict === "pending") return { status: "pending", ops };
  const stored = verdict === "stored";
  return { status: "applied", value: planned.value, ops, stored, version: stored ? record.version : live.projectedVersion };
}

/**
 * The blocks a list of server operations re-creates with other content under the same id (T084, item 2): a
 * `replace` (an assistant tool's or a REST write of the block, a change of its type) and every block of a
 * `replaceAll`. A `move` re-creates its block as a copy of itself and is not one.
 */
export function replacedBlockIds(ops: ServerOp[]): string[] {
  const ids = new Set<string>();
  for (const op of ops) {
    if (op.op === "replace") ids.add(op.blockId);
    else if (op.op === "replaceAll") for (const block of op.blocks) ids.add(block.id);
  }
  return [...ids];
}

type WriteVerdict = "stored" | "not_stored" | "pending";

/**
 * Whether a server write was stored (fix rounds 2 and 3), in this order: a
 * committed pass carried its record → "stored"; the document is held but was
 * reset → "not_stored" at once (a reset never runs beside a pass, and the
 * rebuilt document does not hold it); the document is no longer held → the
 * pass still running, if any, is waited for (it may be the one that commits
 * it), then the record is read again; else null, not known yet.
 */
async function decideWrite(inn: Internals, generation: number, record: WriteRecord): Promise<"stored" | "not_stored" | null> {
  if (record.stored) return "stored";
  if (inn.owned) return inn.generation === generation ? null : "not_stored";
  if (inn.projecting) await inn.projecting.catch(() => undefined);
  return record.stored ? "stored" : "not_stored";
}

/** Resolves after `ms`, or at once when `cancel` is called. */
function delay(ms: number): { done: Promise<void>; cancel: () => void } {
  let cancel: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    cancel = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  return { done, cancel };
}

/** Where a row the write creates goes in the document: an opaque node for it, at the index `index` reads. */
export type OpaqueInsert = { blockId: string; direction: string; index: (ydoc: Y.Doc) => number };

/**
 * A write to rows the document carries opaque (spec 079, fix round 1 of phase
 * 7, C2): the document holds only their ids, so the write changes the rows and
 * not the document, and it must not make the document look behind them.
 *
 * It runs as the page's only writer of rows: a pass in flight and a reset
 * finish, the document is projected, and then `write` runs while every pass
 * asked for waits (one runs right after). When the rows moved by that write
 * alone, the document's version becomes theirs, so the next pass finds no
 * outside write and nobody's document is reset; the server's copies of `rows`
 * are read again (a deleted node brought back is made from the new copy).
 * `insert`: an opaque node for a row the write created, put into the document
 * (people get it as an update). `not_held`: the document is not held here (any
 * more), or another writer had changed the rows; nothing was written, and the
 * caller writes as if there were no document.
 */
export async function writeOpaqueRows<D>(
  deps: LiveDeps,
  live: LiveDoc,
  write: () => Promise<D>,
  opts: { rows: string[]; insert?: OpaqueInsert },
): Promise<{ status: "written"; value: D } | { status: "not_held" }> {
  if (!held(live)) return { status: "not_held" };
  await projectNow(deps, live);
  let inn = held(live);
  while (inn && (inn.projecting || inn.resetting)) {
    await (inn.projecting ?? inn.resetting)?.catch(() => undefined);
    inn = held(live);
  }
  if (!inn || !inn.owned) return { status: "not_held" };

  // ── from here no pass starts until `finish` ──
  const current = inn;
  const generation = current.generation;
  const before = live.projectedVersion;
  let finish: (result: ProjectResult) => void = () => undefined;
  const gate = new Promise<ProjectResult>((resolve) => {
    finish = resolve;
  });
  current.projecting = gate;
  try {
    const page = await deps.prisma.page.findUnique({ where: { id: live.pageId }, select: { contentVersion: true } });
    if (!page || page.contentVersion !== before) return { status: "not_held" };
    const value = await write();
    const after = await deps.prisma.page.findUnique({ where: { id: live.pageId }, select: { contentVersion: true } });
    if (after && current.owned && current.generation === generation && after.contentVersion <= before + 1) {
      live.projectedVersion = after.contentVersion;
      const rows = opts.rows.length === 0 ? [] : await deps.prisma.pageBlock.findMany({ where: { pageId: live.pageId, id: { in: opts.rows } } });
      for (const row of rows) {
        current.opaqueRows.set(row.id, {
          type: row.type,
          content: row.content ?? null,
          props: row.props ?? null,
          direction: row.direction,
          plainText: row.plainText,
        });
        current.knownIds.add(row.id);
      }
      const insert = opts.insert;
      if (insert && rows.some((row) => row.id === insert.blockId) && !topLevelBlockIds(live.ydoc).includes(insert.blockId)) {
        insertOpaqueNode(live.ydoc, insert);
      }
      schedulePersist(live, current);
    }
    return { status: "written", value };
  } finally {
    current.projecting = null;
    // Whoever asked for a pass meanwhile gets the pass that runs now.
    if (current.projectAgain && current.owned) {
      current.projectAgain = false;
      projectNow(deps, live).then(finish, () => finish({ status: "ok", version: live.projectedVersion }));
    } else {
      finish({ status: "ok", version: live.projectedVersion });
    }
  }
}

/** An opaque node for a row of the page, made in a scratch document and copied in (one update for the room). */
function insertOpaqueNode(ydoc: Y.Doc, insert: OpaqueInsert): void {
  const scratch = docToYDoc({ type: "doc", content: [opaqueBlockNode(insert.blockId, insert.direction)] });
  try {
    const element = scratch.getXmlFragment(Y_FRAGMENT).get(0);
    if (!(element instanceof Y.XmlElement)) return;
    const copy = element.clone();
    ydoc.transact(() => {
      const fragment = ydoc.getXmlFragment(Y_FRAGMENT);
      const only = fragment.length === 1 ? fragment.get(0) : null;
      // The empty page's placeholder (one empty paragraph without an id) gives way, as with an insert.
      const placeholder = only instanceof Y.XmlElement && only.length === 0 && topLevelBlockIds(ydoc)[0] === null;
      if (placeholder) fragment.delete(0, 1);
      fragment.insert(placeholder ? 0 : Math.min(Math.max(insert.index(ydoc), 0), fragment.length), [copy]);
    }, SERVER_ORIGIN);
  } finally {
    scratch.destroy();
  }
}

/** Resolves once no projection pass and no reset of the document is running (they may chain). */
export async function whenSettled(live: LiveDoc): Promise<void> {
  for (let inn = held(live); inn && (inn.projecting || inn.resetting); inn = held(live)) {
    await (inn.projecting ?? inn.resetting)?.catch(() => undefined);
  }
}

/** The outcome of the next pass of this document that starts. */
function nextPass(inn: Internals): Promise<PassResult> {
  return new Promise<PassResult>((resolve, reject) => inn.passWaiters.push({ resolve, reject }));
}

/**
 * The pass after a server write threw (the database): the operations are in
 * the document, so they are neither undone nor reset away (people's typing is
 * there too). Passes are asked for again until one stores them, for
 * `pendingWriteWaitMs` in all, every wait raced against the time left. The
 * answer is decided by the write's record (`decideWrite`): stored by any pass (also
 * one this writer did not wait for: typing, the retry timer, the idle drop) →
 * "stored"; the document reset or gone without them → "not_stored", and the
 * caller makes the write directly; still held and not stored at the bound →
 * "pending" (`PendingWriteError`). A document gone at the bound is never
 * "pending".
 */
async function storeAfterFailedPass(live: LiveDoc, inn: Internals, generation: number, record: WriteRecord): Promise<WriteVerdict> {
  const deadline = Date.now() + (inn.deps.pendingWriteWaitMs ?? PENDING_WRITE_WAIT_MS);
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    await delay(Math.min(PENDING_WRITE_RETRY_MS, left)).done;
    const known = await decideWrite(inn, generation, record);
    if (known) return known;
    const rest = deadline - Date.now();
    if (rest <= 0) break;
    const pass = nextPass(inn);
    // Settled once, by the pass; a waiter that timed out is not awaited any more and must not reject unhandled.
    const ended = pass.then(
      () => undefined,
      () => undefined,
    );
    void projectNow(inn.deps, live).catch(() => undefined);
    const timer = delay(rest);
    await Promise.race([ended, timer.done]);
    timer.cancel();
    const after = await decideWrite(inn, generation, record);
    if (after) return after;
  }
  return (await decideWrite(inn, generation, record)) ?? "pending";
}

/**
 * A live document of this process that nobody is on (it lingers 30 s after the
 * last socket left) is projected, saved, its fence released and forgotten, so
 * a writer that must not race it (the version-checked save) can go on.
 * Resolves true when no live document of the page remains here; false when one
 * is in use (a socket is on it, or a join was granted it, also one that
 * arrived while this ran: the socket set is checked again at the last moment),
 * or its edits could not be stored.
 */
export async function dropIdleLiveDoc(deps: LiveDeps, pageId: string): Promise<boolean> {
  const live = await liveDocOf(deps, pageId);
  if (!live) return registries.get(deps.processId)?.docs.get(pageId) === undefined;
  const inn = internals.get(live);
  if (!inn) return false;
  if (live.sockets.size > 0 || inn.pendingGrants > 0) return false;
  try {
    const projected = await projectNow(deps, live);
    // external_write: reset from the rows (nothing unstored left) or forgotten (page deleted).
    if (projected.status === "external_write" && inn.owned && (live.sockets.size > 0 || inn.pendingGrants > 0)) return false;
  } catch (err) {
    logOf(deps).warn({ pageId, errorClass: errorClass(err) }, "idle live document not projected; kept");
    return false;
  }
  if (inn.owned) {
    try {
      await persistNow(live, inn);
    } catch (err) {
      logOf(deps).warn({ pageId, errorClass: errorClass(err) }, "idle live document state not saved");
    }
  }
  // The last moment: a join that arrived while the document was projected or saved keeps it.
  if (!inn.owned) return registries.get(deps.processId)?.docs.get(pageId) === undefined;
  // A reset is owed (R2): the document keeps what no row and no version holds; it is not let go.
  if (live.sockets.size > 0 || inn.pendingGrants > 0 || inn.resetOwed) return false;
  await forget(live, inn, { release: true });
  return registries.get(deps.processId)?.docs.get(pageId) === undefined;
}

// ─── Shutdown ────────────────────────────────────────────────────────────────

const TIMED_OUT = Symbol("timed out");

function within<T>(deps: LiveDeps, work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let stop: Cancel = () => undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    stop = scheduleOf(deps)(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([work, timeout]).finally(() => stop());
}

/**
 * Shutdown (spec 079 T061; R-D11, R-D8): the process stops taking pages and
 * typing, then flushes. From the call on, `acquireLiveDoc` answers `{fenced:
 * true}` (a join is told to retry and lands on the next process once the fence
 * is released), a build in flight registers nothing, and `applyClientUpdate`
 * refuses (`LiveDocNotHeldError`; the client keeps the update and sends it to
 * the next process, which loads the saved state under the same epoch). Then
 * `flushAllLiveDocs`: every held document is projected, saved and its fence
 * released, bounded by `FLUSH_TOTAL_MS`. Server writes (REST, assistant) still
 * go through a document while it is held; once it is released they write rows
 * directly. Not undone: a process that drained is leaving.
 */
export function drainLiveDocs(deps: LiveDeps): Promise<void> {
  registryFor(deps.processId).draining = true;
  return flushAllLiveDocs(deps);
}

/**
 * Shutdown: every document this process holds is projected, saved, its fence
 * released and forgotten. Each document gets `FLUSH_PER_DOC_MS`; one that does
 * not project in time is saved anyway (its `PageCollabState` then carries the
 * edits for the next process) and logged. The whole flush is bounded by
 * `FLUSH_TOTAL_MS`; documents not reached by then are logged. Calling it again
 * while it runs joins the running flush; afterwards there is nothing to do.
 */
export function flushAllLiveDocs(deps: LiveDeps): Promise<void> {
  const registry = registries.get(deps.processId);
  if (!registry) return Promise.resolve();
  if (registry.flushing) return registry.flushing;
  const run = flushRegistry(deps, registry).finally(() => {
    registry.flushing = null;
  });
  registry.flushing = run;
  return run;
}

async function flushRegistry(deps: LiveDeps, registry: Registry): Promise<void> {
  const log = logOf(deps);
  const queue = [...registry.docs.values()];
  const all = queue.map((live) => live.pageId);
  const done = new Set<string>();
  const worker = async (): Promise<void> => {
    for (let live = queue.shift(); live; live = queue.shift()) {
      await flushOne(deps, live);
      done.add(live.pageId);
    }
  };
  const workers = Promise.all(Array.from({ length: Math.min(FLUSH_CONCURRENCY, queue.length) }, worker));
  if ((await within(deps, workers, FLUSH_TOTAL_MS)) === TIMED_OUT) {
    queue.length = 0;
    const notDone = all.filter((pageId) => !done.has(pageId));
    log.error({ pageIds: notDone }, "live documents not flushed within the shutdown bound");
  }
}

async function flushOne(deps: LiveDeps, live: LiveDoc): Promise<void> {
  const inn = held(live);
  if (!inn) return;
  const log = logOf(deps);
  cancelAllTimers(inn);
  const projected = await within(deps, projectNow(deps, live).catch((err: unknown) => err), FLUSH_PER_DOC_MS);
  if (projected === TIMED_OUT || projected instanceof Error || !inn.owned) {
    log.warn({ pageId: live.pageId, timedOut: projected === TIMED_OUT }, "live document not projected at shutdown; its state is saved");
  }
  let saved: unknown = TIMED_OUT;
  if (inn.owned) {
    saved = await within(deps, persistNow(live, inn).catch((err: unknown) => err), FLUSH_PER_DOC_MS);
    if (saved === TIMED_OUT || saved instanceof Error) log.error({ pageId: live.pageId }, "live document state not saved at shutdown");
  }
  // A projection or a state save still waiting may yet write: the fence is then not released but left to expire, so
  // no other process takes the page before that write is over (it is cancelled at the end of the lease at the
  // latest, `writeState`). Fix round 1 of phases 10-11, I2.
  const finished = projected !== TIMED_OUT && saved !== TIMED_OUT;
  if (!finished) log.warn({ pageId: live.pageId }, "live document fence left to expire: a write was still waiting at shutdown");
  // A reset still owed (R2): the saved state holds the changes, marked unprojected; the next process's build keeps
  // it as a version before it builds from the rows.
  if (inn.resetOwed) log.warn({ pageId: live.pageId }, "live document left with a reset owed: its saved state is kept for the next process");
  await within(deps, forget(live, inn, { release: finished }), FLUSH_PER_DOC_MS);
}

// ─── Tests ───────────────────────────────────────────────────────────────────

/**
 * Forgets every document of every process as a crash would: no projection, no
 * save, no fence release; timers cancelled. Tests only.
 */
export function __resetLiveRegistryForTests(): void {
  writerDeps = null;
  cursorBlocks.clear();
  for (const registry of registries.values()) {
    for (const live of registry.docs.values()) {
      const inn = internals.get(live);
      if (!inn) continue;
      inn.owned = false;
      cancelAllTimers(inn);
      inn.detach();
    }
  }
  registries.clear();
}
