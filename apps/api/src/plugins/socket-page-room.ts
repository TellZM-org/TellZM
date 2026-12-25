import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Server, Socket } from "socket.io";
import * as Y from "yjs";
import { LIVE_UPDATE_MAX_BYTES } from "@axon/shared-types";
import type { SocketService } from "../lib/socket-service.js";
import { emitAboutPage } from "../services/page/page-live.js";
import { pageRoomAccess, type PageRoomAccess, type PageRoomCaller } from "../services/page/live/access.js";
import { recordPolicyDecision } from "../services/policy/policy-gate.service.js";
import {
  isAccessChangedHooks,
  setAccessChangedHooks,
  type AccessChangedHooks,
} from "../services/page/live/access-notify.js";
import { PAGE_ROOM_LIMITS, SlidingWindow, TokenBucket, type PageRoomLimits } from "../services/page/live/limits.js";
import { removalUpdate, stampAwareness, type AwarenessUser } from "../services/page/live/awareness.js";
import type { AuthClaims } from "./auth.plugin.js";
import {
  LiveDocNotHeldError,
  LiveDocTooLargeError,
  acquireLiveDoc,
  applyClientUpdate,
  drainLiveDocs,
  durabilityOf,
  currentLiveDeps,
  getLiveDoc,
  leaveLiveDoc,
  setLiveDeps,
  setSocketAt,
  type LiveDeps,
  type LiveScheduler,
} from "../services/page/live/registry.js";

/**
 * The page room (spec 079, task 9): how a browser joins a page's live document,
 * receives its state, sends updates and shares presence. It is the security
 * boundary of the feature: a socket never reads or changes a page its user
 * could not read or change over REST.
 *
 *   page:join       {pageId}                       -> ack {ok, canEdit, epoch, version, state}
 *   page:leave      {pageId}
 *   page:update     {pageId, epoch, update}        -> ack {ok} | {ok:false, reason}
 *   page:awareness  {pageId, update}               relayed with the socket's own user id and name, never stored
 *   server -> room  page:update, page:awareness, page:reset
 *   server -> socket page:access {pageId, canEdit, canView?}
 *
 * Rules kept here:
 *  - The room is `page:<pageId>`. A socket sends updates and awareness only for
 *    pages it has joined; its access is decided at join and cached.
 *  - A cached answer is re-evaluated, for view and for edit, when it is 5
 *    minutes old (on the socket's next message, and by a sweep for sockets that
 *    send nothing) and at once when something that decides access is written:
 *    a page permission granted or revoked, a page deleted, restored or moved,
 *    a member removed, a role changed, a user archived or an account closed
 *    (services call the hooks in services/page/live/access-notify.ts). One
 *    re-check per socket is in flight at a time; a burst of messages shares it.
 *  - The company SSO / two-factor policy is part of the access question
 *    (`pageRoomAccess`, from the claims of the handshake token).
 *  - Per-socket limits (services/page/live/limits.ts): joined pages, joins per
 *    minute, update rate and bytes, awareness rate; and sockets per page.
 *  - Awareness says who a person is in the socket's words, not the browser's,
 *    and the cursor of a socket that leaves a page goes from the others' screens
 *    at once (services/page/live/awareness.ts, T104).
 *  - Every payload is validated; nothing throws out of a handler; a missing or
 *    non-function ack callback is tolerated.
 *  - Handlers hold no database access; they ask `pageRoomAccess` and the registry.
 */

/** The room's limit for one `page:update`, the same number every client keeps under (T084). */
export const MAX_UPDATE_BYTES = LIVE_UPDATE_MAX_BYTES;
/** How long a transport cut of a page's member is remembered for that person's next join of the page (T084). */
export const CUT_WINDOW_MS = 60_000;
/**
 * Cuts of one person's connections to one page within `CUT_WINDOW_MS` after which their joins of it are refused
 * until the window has passed: a client that does not take `cut` (an older page) and sends the same packet again
 * would otherwise make the room build and send the page about once a second for ever (T084).
 */
export const CUTS_BEFORE_REFUSAL = 3;
export const MAX_AWARENESS_BYTES = 64 * 1024;
const MAX_PAGE_ID_LENGTH = 128;
const DEFAULT_RECHECK_AFTER_MS = 5 * 60 * 1000;
const DEFAULT_SWEEP_EVERY_MS = 30 * 1000;

export type PageRoomOptions = {
  /** The clock; tests move it. */
  now?: () => number;
  /** How old a cached access answer may get before it is asked again. */
  recheckAfterMs?: number;
  /** How often the room sweep looks for answers that will be too old before the next sweep. */
  sweepEveryMs?: number;
  /** Starts the sweep; returns its stop function. Tests call `run` themselves. */
  scheduleEvery?: (run: () => Promise<void> | void, everyMs: number) => () => void;
  /** One-shot timer (the access-question timeout); returns its cancel function. Tests fire it by hand. */
  schedule?: (run: () => void, afterMs: number) => () => void;
  /** Replaces some of the limits (tests lower them). */
  limits?: Partial<PageRoomLimits>;
  /** Called once with the started rooms (tests look at the bookkeeping). */
  onReady?: (rooms: PageRooms) => void;
  /** Timers of the live documents (projection, state saves, fence renewal, drop); tests fire them by hand. */
  liveSchedule?: LiveScheduler;
  /**
   * The clock of the live documents (their fence lease). Default: `now`. Tests
   * that move the room's clock by minutes without running renewals keep the
   * documents on real time, or every lease would have run out.
   */
  liveNow?: () => number;
};

type Member = {
  socket: Socket;
  userId: string;
  workspaceId: string;
  /** Claims of the handshake token, for the company policy decision. */
  claims: AuthClaims;
  /** A demo session's socket (spec 079 T070): exempt from the company policy as on REST, its session re-resolved per question. */
  caller: PageRoomCaller;
  pageId: string;
  canEdit: boolean;
  /** When the cached answer was asked for (the clock before the question, not after). */
  checkedAt: number;
  /** The re-check in flight for this member, shared by everything that wants one. */
  recheck?: Promise<boolean>;
  /** An explicit re-check was asked for while one was running: the running one repeats. */
  recheckAgain?: boolean;
};

export type PageRooms = {
  fastify: FastifyInstance;
  deps: LiveDeps;
  now: () => number;
  recheckAfterMs: number;
  sweepEveryMs: number;
  limits: PageRoomLimits;
  schedule: (run: () => void, afterMs: number) => () => void;
  /** pageId -> socketId -> member. */
  members: Map<string, Map<string, Member>>;
  /** userId -> that user's members (every page, every socket in this process). */
  byUser: Map<string, Set<Member>>;
  /** socketId -> the pages it is a member of. */
  bySocket: Map<string, Set<string>>;
  /**
   * pageId -> awareness client -> the socket that last spoke for it and the clock relayed (T104): what is
   * removed from the others' screens when that socket leaves the page.
   */
  speakers: Map<string, Map<number, { socketId: string; clock: number }>>;
  /** pageId -> socketId -> userId of the joins that have started and not finished. */
  joinsInFlight: Map<string, Map<string, string>>;
  /** pageId -> sockets that were granted access and are being admitted (they count toward the room's size). */
  reserved: Map<string, Set<string>>;
  /**
   * pageId -> how many explicit re-checks have started while a join of that page was in flight;
   * a join compares it to see one it missed. Present only while a join is in flight.
   */
  recheckRuns: Map<string, number>;
  /** A sweep is running; the next one is skipped. */
  sweeping: boolean;
  /**
   * Shutdown (`flushLiveDocuments`, spec 079 T061): joins are answered `retry`, updates `epoch` (the
   * client keeps them for the next process), awareness is dropped, the sweep is stopped.
   */
  draining: boolean;
  /** After the drain: nothing more is sent to any socket from this process's rooms. */
  silenced: boolean;
  /**
   * `userId pageId` -> the transport cuts (a packet over `MAX_SOCKET_PACKET_BYTES`) of that person's connections to
   * that page within `CUT_WINDOW_MS`, and whether their next join was told (T084). Kept only that long.
   */
  cuts: Map<string, { count: number; at: number; told: boolean }>;
  stop: () => void;
};

/**
 * Whether a disconnect is the transport cutting a packet over the server's limit (`maxHttpBufferSize`): over
 * WebSocket the `ws` library refuses the frame and engine.io closes with `transport error`, the error naming the
 * payload size. (A packet over the limit sent by polling is answered 413 and the client closes by itself: no handler
 * sees it either, and the client cannot tell it from a network failure; the client keeps under the limit.)
 */
export function isPacketCut(reason: unknown, description: unknown): boolean {
  if (reason !== "transport error") return false;
  const code = typeof description === "object" && description !== null && "code" in description ? String(description.code) : "";
  const text = `${description instanceof Error ? description.message : String(description ?? "")} ${code}`;
  return /Max payload size exceeded|WS_ERR_UNSUPPORTED_MESSAGE_LENGTH/.test(text);
}

const cutKey = (userId: string, pageId: string): string => `${userId} ${pageId}`;

/** The cuts of this person on this page that still count; expired ones are forgotten. */
function cutsOf(rooms: PageRooms, userId: string, pageId: string): { count: number; at: number; told: boolean } | null {
  const key = cutKey(userId, pageId);
  const cut = rooms.cuts.get(key);
  if (cut === undefined) return null;
  if (rooms.now() - cut.at >= CUT_WINDOW_MS) {
    rooms.cuts.delete(key);
    return null;
  }
  return cut;
}

const roomsByServer = new WeakMap<Server, PageRooms>();
/** Every started set of rooms, so shutdown can flush their live documents. */
const startedRooms = new Set<PageRooms>();
/** The sweep of each started set of rooms, so the drain can stop it. */
const sweepStops = new WeakMap<PageRooms, () => void>();

/**
 * Shutdown (spec 079 7.6, T061; R-D11): the rooms stop taking joins, updates
 * and awareness, and their sweep stops; every live document this process holds
 * is projected, saved and its fence released (`drainLiveDocs`, bounded by
 * `FLUSH_TOTAL_MS`); then nothing more is sent to any socket. People's tabs
 * keep what was not acknowledged and join the next process, which loads the
 * saved state under the same epoch. Call before the server closes; nothing to
 * do when the realtime layer is off.
 */
export async function flushLiveDocuments(): Promise<void> {
  const all = [...startedRooms];
  for (const rooms of all) {
    rooms.draining = true;
    sweepStops.get(rooms)?.();
  }
  try {
    await Promise.all(all.map((rooms) => drainLiveDocs(rooms.deps)));
  } finally {
    for (const rooms of all) rooms.silenced = true;
  }
}

const roomName = (pageId: string): string => `page:${pageId}`;

function defaultSchedule(run: () => Promise<void> | void, everyMs: number): () => void {
  const timer = setInterval(() => {
    void Promise.resolve(run()).catch(() => undefined);
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

function defaultTimer(run: () => void, afterMs: number): () => void {
  const timer = setTimeout(run, afterMs);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * Starts the page rooms of a socket server: the sweep, and the hook through
 * which granting or revoking a page permission re-checks the room. Call once
 * per server; `stop()` on close.
 */
export function startPageRooms(
  fastify: FastifyInstance,
  io: Server,
  socketService: SocketService,
  options: PageRoomOptions = {},
): PageRooms {
  const existing = roomsByServer.get(io);
  if (existing) return existing;

  const now = options.now ?? Date.now;
  const rooms: PageRooms = {
    fastify,
    deps: {
      prisma: fastify.prisma,
      redis: fastify.redis,
      emitToPage: (pageId, event, payload, excludeSocketId) => {
        if (!rooms.silenced) socketService.emitToPage(pageId, event, payload, excludeSocketId);
      },
      processId: randomUUID(),
      now: options.liveNow ?? now,
      schedule: options.liveSchedule,
      pageUpdated: async ({ pageId }) => {
        if (!rooms.silenced) await emitAboutPage(fastify.prisma, pageId, "page:updated", {}, { socket: socketService });
      },
      // A notice goes to a socket only while it is a member of the page's room.
      emitToSockets: (pageId, socketIds, event, payload) => {
        if (rooms.silenced) return;
        for (const socketId of socketIds) memberOf(rooms, pageId, socketId)?.socket.emit(event, payload);
      },
      log: {
        warn: (obj, msg) => fastify.log.warn(obj, msg),
        error: (obj, msg) => fastify.log.error(obj, msg),
      },
    },
    now,
    recheckAfterMs: options.recheckAfterMs ?? DEFAULT_RECHECK_AFTER_MS,
    sweepEveryMs: options.sweepEveryMs ?? DEFAULT_SWEEP_EVERY_MS,
    limits: { ...PAGE_ROOM_LIMITS, ...options.limits },
    schedule: options.schedule ?? defaultTimer,
    members: new Map(),
    byUser: new Map(),
    bySocket: new Map(),
    speakers: new Map(),
    joinsInFlight: new Map(),
    reserved: new Map(),
    recheckRuns: new Map(),
    sweeping: false,
    draining: false,
    silenced: false,
    cuts: new Map(),
    stop: () => undefined,
  };

  const hooks: AccessChangedHooks = {
    page: (pageId) => recheckPage(rooms, pageId),
    user: (userId) => recheckUser(rooms, userId),
  };
  setAccessChangedHooks(hooks);
  const stopSweep = (options.scheduleEvery ?? defaultSchedule)(() => sweepOnce(rooms), rooms.sweepEveryMs);
  sweepStops.set(rooms, stopSweep);

  rooms.stop = () => {
    stopSweep();
    if (isAccessChangedHooks(hooks)) setAccessChangedHooks(null);
    if (currentLiveDeps() === rooms.deps) setLiveDeps(null);
    rooms.members.clear();
    rooms.byUser.clear();
    rooms.bySocket.clear();
    rooms.speakers.clear();
    roomsByServer.delete(io);
    startedRooms.delete(rooms);
  };
  roomsByServer.set(io, rooms);
  startedRooms.add(rooms);
  // Block-row writers (REST, assistant tools, restore) reach this process's live documents through these deps.
  setLiveDeps(rooms.deps);
  options.onReady?.(rooms);
  return rooms;
}

// ─── Payload checks ──────────────────────────────────────────────────────────

type Ack = (response: unknown) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPageId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PAGE_ID_LENGTH;
}

function asBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
}

function reply(ack: Ack | undefined, response: unknown): void {
  if (ack === undefined) return;
  try {
    ack(response);
  } catch {
    // an ack that throws is the client's problem, never the server's
  }
}

const INVALID = { ok: false, reason: "invalid" } as const;
/**
 * A join this process could not decide (T084, fourth round): the access question did not answer in time, or
 * something failed (the database, the document's build). Nobody is admitted, and it is not a refusal: a refusal
 * tells the tab that the page is not there for this person, and a tab that holds the page's document then leaves
 * live editing. A process that is starting or stopping, or a database that is away for a moment, must not end it:
 * the tab asks again (as it does for a page another process still holds).
 */
const CANNOT_TELL = { ok: false, retry: true } as const;
const FORBIDDEN = { ok: false, reason: "forbidden" } as const;
const RATE_LIMITED = { ok: false, reason: "rate_limited" } as const;

// ─── Membership and re-checks ────────────────────────────────────────────────

function memberOf(rooms: PageRooms, pageId: string, socketId: string): Member | undefined {
  return rooms.members.get(pageId)?.get(socketId);
}

function addMember(rooms: PageRooms, member: Member): void {
  let byPage = rooms.members.get(member.pageId);
  if (!byPage) {
    byPage = new Map();
    rooms.members.set(member.pageId, byPage);
  }
  byPage.set(member.socket.id, member);
  let ofUser = rooms.byUser.get(member.userId);
  if (!ofUser) {
    ofUser = new Set();
    rooms.byUser.set(member.userId, ofUser);
  }
  ofUser.add(member);
  let ofSocket = rooms.bySocket.get(member.socket.id);
  if (!ofSocket) {
    ofSocket = new Set();
    rooms.bySocket.set(member.socket.id, ofSocket);
  }
  ofSocket.add(member.pageId);
}

/** Takes a member out of every index (synchronously); the socket and the live document are the caller's business. */
function deleteMember(rooms: PageRooms, member: Member): void {
  const byPage = rooms.members.get(member.pageId);
  if (byPage?.get(member.socket.id) === member) {
    byPage.delete(member.socket.id);
    if (byPage.size === 0) rooms.members.delete(member.pageId);
  }
  const ofUser = rooms.byUser.get(member.userId);
  if (ofUser) {
    ofUser.delete(member);
    if (ofUser.size === 0) rooms.byUser.delete(member.userId);
  }
  const ofSocket = rooms.bySocket.get(member.socket.id);
  if (ofSocket) {
    ofSocket.delete(member.pageId);
    if (ofSocket.size === 0) rooms.bySocket.delete(member.socket.id);
  }
}

/** The awareness clients one socket may hold on a page (fix round 1 of batch B): its tab's, and a few it replaced. */
export const MAX_AWARENESS_IDS_PER_SOCKET = 4;

/**
 * Whether this socket may speak for awareness client `clientId` on the page, and records it (T104, fix round 1
 * of batch B). A client id belongs to the first socket that speaks for it, until that socket leaves the page or
 * sends its state as removed; another socket naming it is refused (it would move or remove someone else's cursor).
 * A socket that claims more ids than `MAX_AWARENESS_IDS_PER_SOCKET` gives up its oldest, removed from the others'
 * screens (a tab that started a new document after a reset).
 */
function claimSpeaker(rooms: PageRooms, pageId: string, socketId: string, entry: { clientId: number; clock: number; removed: boolean }): boolean {
  let byClient = rooms.speakers.get(pageId);
  const holder = byClient?.get(entry.clientId);
  if (holder !== undefined && holder.socketId !== socketId) return false;
  if (entry.removed) {
    if (holder !== undefined) byClient?.delete(entry.clientId);
    if (byClient?.size === 0) rooms.speakers.delete(pageId);
    return true;
  }
  if (!byClient) {
    byClient = new Map();
    rooms.speakers.set(pageId, byClient);
  }
  if (holder === undefined) {
    const held = [...byClient].filter(([, speaker]) => speaker.socketId === socketId);
    const oldest = held.length >= MAX_AWARENESS_IDS_PER_SOCKET ? held[0] : undefined;
    if (oldest !== undefined) {
      byClient.delete(oldest[0]);
      rooms.deps.emitToPage(pageId, "page:awareness", { pageId, update: removalUpdate([{ clientId: oldest[0], clock: oldest[1].clock }]) }, socketId);
    }
  }
  byClient.set(entry.clientId, { socketId, clock: entry.clock });
  return true;
}

/** The awareness clients this socket last spoke for on the page go from everyone's screen now (T104). */
function removeSpeakers(rooms: PageRooms, pageId: string, socketId: string): void {
  const byClient = rooms.speakers.get(pageId);
  if (!byClient) return;
  const gone: Array<{ clientId: number; clock: number }> = [];
  for (const [clientId, speaker] of byClient) {
    if (speaker.socketId !== socketId) continue;
    gone.push({ clientId, clock: speaker.clock });
    byClient.delete(clientId);
  }
  if (byClient.size === 0) rooms.speakers.delete(pageId);
  if (gone.length > 0) rooms.deps.emitToPage(pageId, "page:awareness", { pageId, update: removalUpdate(gone) }, socketId);
}

/** Takes a socket out of a page's room and live document. True when it was in. */
async function removeMember(rooms: PageRooms, socket: Socket, pageId: string): Promise<boolean> {
  const member = memberOf(rooms, pageId, socket.id);
  if (!member) return false;
  deleteMember(rooms, member);
  setSocketAt(pageId, socket.id, null);
  removeSpeakers(rooms, pageId, socket.id);
  try {
    await socket.leave(roomName(pageId));
  } catch {
    // already gone with the connection
  }
  await leaveLiveDoc(rooms.deps, pageId, socket.id);
  return true;
}

/**
 * One access question, bounded: when it has not answered within the limit the
 * answer is "timeout" and the caller fails closed. An answer that comes after
 * the timeout is ignored (and its failure, if any, is not left unhandled).
 */
async function askAccess(
  rooms: PageRooms,
  pageId: string,
  userId: string,
  workspaceId: string,
  claims: AuthClaims,
  caller: PageRoomCaller,
): Promise<PageRoomAccess | "timeout"> {
  let cancel: () => void = () => undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    cancel = rooms.schedule(() => resolve("timeout"), rooms.limits.accessTimeoutMs);
  });
  const question = pageRoomAccess(rooms.fastify, pageId, userId, workspaceId, claims, caller);
  question.catch(() => undefined);
  try {
    return await Promise.race([question, timeout]);
  } finally {
    cancel();
  }
}

/** The audit row for a decision that blocks or would block (the same writer REST uses; not awaited). */
function recordPolicy(rooms: PageRooms, userId: string, access: PageRoomAccess): void {
  if (!access.policy) return;
  recordPolicyDecision(
    { prisma: rooms.fastify.prisma, redis: rooms.fastify.redis, log: rooms.fastify.log },
    userId,
    access.policy,
  );
}

/** A re-check whose access question did not answer in time: not an answer (review round 1 of T084's fourth round, I3). */
class AccessUndecidedError extends Error {
  constructor() {
    super("page room access question timed out");
    this.name = "AccessUndecidedError";
  }
}

/**
 * One question to `pageRoomAccess`, acted on. A question that does not answer in time throws, as one that fails
 * does: it is a failure to decide, not a refusal. Treated as "no access" it sent `page:access canView:false`, and
 * the tab took the page for gone: "This page is no longer available to you", the editor and any text not stored
 * yet off the screen, for a database that was slow for ten seconds. The callers fail closed as they do for a
 * failed question: whatever asked is refused (an update `forbidden`), and `reevaluate` makes the answer on record
 * stale, so everything the member sends from then on asks again and is refused while it cannot be decided. The tab
 * joins again, and the join admits nobody until the question is answered.
 */
async function askAndApply(rooms: PageRooms, member: Member): Promise<boolean> {
  const askedAt = rooms.now();
  const answer = await askAccess(rooms, member.pageId, member.userId, member.workspaceId, member.claims, member.caller);
  if (memberOf(rooms, member.pageId, member.socket.id) !== member) return false; // left meanwhile
  if (answer === "timeout") throw new AccessUndecidedError();
  const access = answer;
  member.checkedAt = askedAt;
  if (!access.view) {
    // Evicted for policy: leave the same row REST leaves (a re-check that merely confirms records nothing).
    if (access.policy?.outcome.action === "block") recordPolicy(rooms, member.userId, access);
    await removeMember(rooms, member.socket, member.pageId);
    // After a drain the socket is told nothing more (it re-joins the next process, which asks again).
    if (!rooms.silenced) member.socket.emit("page:access", { pageId: member.pageId, canEdit: false, canView: false });
    return false;
  }
  if (access.edit !== member.canEdit) {
    member.canEdit = access.edit;
    if (!rooms.silenced) member.socket.emit("page:access", { pageId: member.pageId, canEdit: access.edit });
  }
  return true;
}

/**
 * Asks again what a joined socket's user may do and acts on a change: a lost
 * edit is told with `page:access {pageId, canEdit:false}`; a lost view takes
 * the socket out of the room and the live document and is told
 * `{pageId, canEdit:false, canView:false}`. Returns whether the socket is still
 * in the room. Throws when the question cannot be answered, or is not answered in time (the caller fails closed).
 *
 * A re-check that cannot be decided leaves the member in the room and makes the answer on record stale (`checkedAt`
 * far in the past; review round 2 of T084's fourth round, N1). Without that the record could still be minutes
 * fresh: a re-check forced by a change of access, failing or timing out, left a person whose edit had just been
 * taken away writing on the old answer, with no question asked, until the record aged out. Stale, every update and
 * awareness asks again first and is refused while undecided, and the sweep asks again at its next run.
 *
 * One question per member is in flight at a time and every caller shares it.
 * `force` (something that decides access was just written) makes a question
 * that is already running repeat once it ends, because its answer may have been
 * read before the write.
 */
function reevaluate(rooms: PageRooms, member: Member, force = false): Promise<boolean> {
  if (member.recheck) {
    if (force) member.recheckAgain = true;
    return member.recheck;
  }
  const run = (async () => {
    try {
      let stillIn: boolean;
      do {
        member.recheckAgain = false;
        stillIn = await askAndApply(rooms, member);
      } while (stillIn && member.recheckAgain);
      return stillIn;
    } catch (err) {
      member.checkedAt = Number.NEGATIVE_INFINITY;
      throw err;
    } finally {
      member.recheck = undefined;
    }
  })();
  member.recheck = run;
  return run;
}

async function reevaluateQuietly(rooms: PageRooms, member: Member, force = false): Promise<void> {
  try {
    await reevaluate(rooms, member, force);
  } catch (err) {
    rooms.fastify.log.warn({ err, pageId: member.pageId }, "page room access re-check failed");
  }
}

/** Something about the page changed: every socket in its room is asked again now. */
async function recheckPage(rooms: PageRooms, pageId: string): Promise<void> {
  // Only a join that is in flight can miss this; no join, nothing to remember.
  if (rooms.joinsInFlight.has(pageId)) rooms.recheckRuns.set(pageId, (rooms.recheckRuns.get(pageId) ?? 0) + 1);
  const members = [...(rooms.members.get(pageId)?.values() ?? [])];
  await Promise.all(members.map((member) => reevaluateQuietly(rooms, member, true)));
}

/** Something about the user changed: every page room their sockets are in (or are joining) is asked again now. */
async function recheckUser(rooms: PageRooms, userId: string): Promise<void> {
  for (const [pageId, joins] of rooms.joinsInFlight) {
    for (const joiningUserId of joins.values()) {
      if (joiningUserId === userId) rooms.recheckRuns.set(pageId, (rooms.recheckRuns.get(pageId) ?? 0) + 1);
    }
  }
  const members = [...(rooms.byUser.get(userId) ?? [])];
  await Promise.all(members.map((member) => reevaluateQuietly(rooms, member, true)));
}

/** Asks again every socket whose answer will be older than the limit before the next sweep. */
async function sweepOnce(rooms: PageRooms): Promise<void> {
  if (rooms.sweeping) return;
  rooms.sweeping = true;
  try {
    const now = rooms.now();
    const due: Member[] = [];
    for (const byPage of rooms.members.values()) {
      for (const member of byPage.values()) {
        if (member.recheck) continue; // its question is already running; never wait on it
        if (now - member.checkedAt + rooms.sweepEveryMs >= rooms.recheckAfterMs) due.push(member);
      }
    }
    await Promise.all(due.map((member) => reevaluateQuietly(rooms, member)));
  } finally {
    rooms.sweeping = false;
  }
}

/** A member whose cached answer is old is asked again; true when it may still act. */
async function ensureFresh(rooms: PageRooms, member: Member): Promise<boolean> {
  if (rooms.now() - member.checkedAt < rooms.recheckAfterMs) return true;
  try {
    return await reevaluate(rooms, member);
  } catch (err) {
    rooms.fastify.log.warn({ err, pageId: member.pageId }, "page room access re-check failed");
    return false; // cannot tell: fail closed
  }
}

// ─── The handlers ────────────────────────────────────────────────────────────

export function registerPageRoom(
  fastify: FastifyInstance,
  io: Server,
  socket: Socket,
  ctx: { userId: string; workspaceId: string; claims?: AuthClaims; caller?: PageRoomCaller; name?: string },
): void {
  const rooms = roomsByServer.get(io) ?? startPageRooms(fastify, io, fastify.socketService);
  const { userId, workspaceId } = ctx;
  /** Who this socket is, as every awareness state it sends says (T104). */
  const speaker: AwarenessUser = { id: userId, name: ctx.name?.trim() || "Someone" };
  const claims: AuthClaims = ctx.claims ?? { fva: null, sid: null };
  const caller: PageRoomCaller = ctx.caller ?? { kind: "clerk" };
  const { limits } = rooms;

  /** Joins in flight by page; `cancelled` is set by a leave or disconnect that arrives meanwhile. */
  const joining = new Map<string, { cancelled: boolean }>();

  // This socket's own budgets (a limit on one socket never touches another's).
  const joinWindow = new SlidingWindow(limits.joinsPerWindow, limits.joinWindowMs);
  const updateBucket = new TokenBucket(limits.updatesPerSecond, limits.updateBurst);
  const updateBytes = new SlidingWindow(limits.updateBytesPerWindow, limits.updateBytesWindowMs);
  const awarenessBucket = new TokenBucket(limits.awarenessPerSecond, limits.awarenessBurst);
  const statusWindow = new SlidingWindow(limits.joinsPerWindow, limits.joinWindowMs);

  /** Wraps a handler so that nothing it does reaches socket.io as an exception or a rejection. */
  const handle =
    (name: string, onError: unknown, run: (data: unknown, ack: Ack | undefined) => Promise<void>) =>
    (...args: unknown[]): void => {
      const last = args[args.length - 1];
      const ack = typeof last === "function" ? (last as Ack) : undefined;
      const data = args.length > 0 && typeof args[0] !== "function" ? args[0] : undefined;
      run(data, ack).catch((err: unknown) => {
        fastify.log.warn({ err, event: name }, "page room handler failed");
        reply(ack, onError);
      });
    };

  socket.on(
    "page:join",
    handle("page:join", CANNOT_TELL, async (data, ack) => {
      if (!isRecord(data) || !isPageId(data["pageId"])) return reply(ack, INVALID);
      // A process that is leaving takes no joins: the client retries and lands on the next one (R-D11).
      if (rooms.draining) return reply(ack, { ok: false, retry: true });
      const pageId = data["pageId"];
      if (joining.has(pageId)) return reply(ack, { ok: false, retry: true });

      // Limits come first: nothing below them touches the database.
      if (!joinWindow.take(rooms.now())) return reply(ack, RATE_LIMITED);
      // A person whose packets to this page the transport keeps cutting is not let in again until the window
      // passes: their page resends what cannot arrive (T084). The bare refusal: the page opens read-only.
      if ((cutsOf(rooms, userId, pageId)?.count ?? 0) >= CUTS_BEFORE_REFUSAL) return reply(ack, { ok: false });
      const held = rooms.bySocket.get(socket.id);
      if (!held?.has(pageId)) {
        const pages = new Set<string>([...(held ?? []), ...joining.keys()]);
        if (pages.size >= limits.maxPagesPerSocket) return reply(ack, { ok: false, reason: "limit" });
      }

      const attempt = { cancelled: false };
      joining.set(pageId, attempt);
      let inFlight = rooms.joinsInFlight.get(pageId);
      if (!inFlight) {
        inFlight = new Map();
        rooms.joinsInFlight.set(pageId, inFlight);
      }
      inFlight.set(socket.id, userId);
      try {
        await join(pageId, attempt, ack);
      } finally {
        joining.delete(pageId);
        rooms.reserved.get(pageId)?.delete(socket.id);
        if (rooms.reserved.get(pageId)?.size === 0) rooms.reserved.delete(pageId);
        inFlight.delete(socket.id);
        if (inFlight.size === 0 && rooms.joinsInFlight.get(pageId) === inFlight) {
          rooms.joinsInFlight.delete(pageId);
          rooms.recheckRuns.delete(pageId);
        }
      }
    }),
  );

  async function join(pageId: string, attempt: { cancelled: boolean }, ack: Ack | undefined): Promise<void> {
    const runsBefore = rooms.recheckRuns.get(pageId) ?? 0;
    const askedAt = rooms.now();
    let answer: PageRoomAccess | "timeout";
    try {
      answer = await askAccess(rooms, pageId, userId, workspaceId, claims, caller);
    } catch (err) {
      await refuseJoin(pageId); // cannot tell: whatever it held is gone
      throw err;
    }
    if (answer === "timeout") {
      fastify.log.warn({ pageId }, "page room access question timed out: nobody admitted, the join is to be asked again");
      await refuseJoin(pageId);
      return reply(ack, CANNOT_TELL);
    }
    const access = answer;
    recordPolicy(rooms, userId, access); // a policy refusal, or a warn decision, leaves the row REST leaves
    // The one answer for a missing page, a deleted one, another workspace's and no access.
    if (!access.view || attempt.cancelled) {
      await refuseJoin(pageId);
      return reply(ack, { ok: false });
    }

    // The room's size is checked after access, so a socket that may not see the page learns nothing from it.
    if (!memberOf(rooms, pageId, socket.id)) {
      const reserved = rooms.reserved.get(pageId) ?? new Set<string>();
      if ((rooms.members.get(pageId)?.size ?? 0) + reserved.size >= limits.maxSocketsPerPage) {
        return reply(ack, { ok: false, reason: "full" });
      }
      reserved.add(socket.id);
      rooms.reserved.set(pageId, reserved);
    }

    const acquired = await acquireLiveDoc(rooms.deps, pageId);
    if ("fenced" in acquired) return reply(ack, { ok: false, retry: true });
    const live = acquired.live;
    live.sockets.add(socket.id);

    // From here the live document holds this socket: whatever goes wrong takes it out again.
    try {
      await socket.join(roomName(pageId));
      if (attempt.cancelled || !socket.connected) {
        await dropFromPage(pageId);
        return reply(ack, { ok: false });
      }

      let member = memberOf(rooms, pageId, socket.id);
      if (member) {
        member.canEdit = access.edit;
        member.checkedAt = askedAt;
      } else {
        member = { socket, userId, workspaceId, claims, caller, pageId, canEdit: access.edit, checkedAt: askedAt };
        addMember(rooms, member);
      }

      // A write that ran while the access was being asked missed this socket: ask again.
      if ((rooms.recheckRuns.get(pageId) ?? 0) !== runsBefore && !(await reevaluate(rooms, member, true))) {
        return reply(ack, { ok: false });
      }

      // What of the state is durable, counted with the state in the same synchronous step (C1).
      const durable = durabilityOf(live) ?? { inc: live.inc, applied: 0, saved: 0 };
      // The transport cut this person's last connection to the page: their tab is told once (T084).
      const cut = cutsOf(rooms, userId, pageId);
      const tellCut = cut !== null && !cut.told;
      if (cut !== null) cut.told = true;
      reply(ack, {
        ok: true,
        canEdit: member.canEdit,
        epoch: live.epoch,
        version: live.projectedVersion,
        state: Y.encodeStateAsUpdate(live.ydoc),
        inc: durable.inc,
        applied: durable.applied,
        saved: durable.saved,
        ...(tellCut ? { cut: true } : {}),
      });
    } catch (err) {
      await dropFromPage(pageId).catch(() => undefined);
      throw err;
    }
  }

  /**
   * A join refused before the socket entered the live document: a refused re-join also ends the
   * membership it would have renewed, but a socket that never held the page leaves no trace and
   * never touches the live document (another socket may be joining it).
   */
  async function refuseJoin(pageId: string): Promise<void> {
    try {
      await removeMember(rooms, socket, pageId);
    } catch {
      // nothing more to take out
    }
  }

  /** Takes this socket out of a page once it has been added to the live document, member or not. */
  async function dropFromPage(pageId: string): Promise<void> {
    if (!(await removeMember(rooms, socket, pageId))) {
      try {
        await socket.leave(roomName(pageId));
      } catch {
        // gone with the connection
      }
      await leaveLiveDoc(rooms.deps, pageId, socket.id);
    }
  }

  socket.on(
    "page:leave",
    handle("page:leave", undefined, async (data) => {
      if (!isRecord(data) || !isPageId(data["pageId"])) return;
      const pageId = data["pageId"];
      const attempt = joining.get(pageId);
      if (attempt) attempt.cancelled = true;
      await removeMember(rooms, socket, pageId);
    }),
  );

  socket.on(
    "page:update",
    handle("page:update", INVALID, async (data, ack) => {
      if (!isRecord(data) || !isPageId(data["pageId"]) || typeof data["epoch"] !== "string") return reply(ack, INVALID);
      const update = asBytes(data["update"]);
      if (update === null) return reply(ack, INVALID);
      const pageId = data["pageId"];
      // Leaving: the client keeps the update and sends it again after it joins the next process (same epoch).
      if (rooms.draining) return reply(ack, { ok: false, reason: "epoch" });

      // Rate and bytes are checked before anything that asks the database; a refused update takes nothing.
      const at = rooms.now();
      if (!updateBucket.has(at) || !updateBytes.fits(at, update.byteLength)) return reply(ack, RATE_LIMITED);
      updateBucket.take(at);
      updateBytes.record(at, update.byteLength);

      const member = memberOf(rooms, pageId, socket.id);
      if (!member) return reply(ack, FORBIDDEN);
      if (update.byteLength > MAX_UPDATE_BYTES) return reply(ack, { ok: false, reason: "too_large" });
      if (!(await ensureFresh(rooms, member))) return reply(ack, FORBIDDEN);
      if (!member.canEdit || memberOf(rooms, pageId, socket.id) !== member) return reply(ack, FORBIDDEN);

      const live = getLiveDoc(pageId);
      if (!live || live.epoch !== data["epoch"]) return reply(ack, { ok: false, reason: "epoch" });

      let n: number;
      try {
        n = await applyClientUpdate(rooms.deps, live, update, userId);
      } catch (err) {
        if (err instanceof LiveDocTooLargeError) return reply(ack, { ok: false, reason: "too_large" });
        // No longer held here (its fence lease ran out): the same answer as a document that is gone; the client re-joins.
        if (err instanceof LiveDocNotHeldError) return reply(ack, { ok: false, reason: "epoch" });
        return reply(ack, INVALID); // Yjs refused the bytes
      }
      rooms.deps.emitToPage(pageId, "page:update", { pageId, update }, socket.id);
      // Applied and sent to the others at once; durable once a `page:saved` of this `inc` names `n` (C1).
      reply(ack, { ok: true, inc: live.inc, n });
    }),
  );

  // What of the page's live document is durable, for a tab whose `page:saved` did not come (C1). No database.
  socket.on(
    "page:status",
    handle("page:status", { ok: false }, async (data, ack) => {
      if (!isRecord(data) || !isPageId(data["pageId"])) return reply(ack, INVALID);
      if (rooms.draining) return reply(ack, { ok: false });
      if (!statusWindow.take(rooms.now())) return reply(ack, RATE_LIMITED);
      const pageId = data["pageId"];
      if (!memberOf(rooms, pageId, socket.id)) return reply(ack, { ok: false });
      const live = getLiveDoc(pageId);
      const durable = live ? durabilityOf(live) : null;
      if (!live || !durable) return reply(ack, { ok: false });
      reply(ack, { ok: true, epoch: live.epoch, inc: durable.inc, applied: durable.applied, saved: durable.saved });
    }),
  );

  socket.on(
    "page:awareness",
    handle("page:awareness", undefined, async (data) => {
      if (!isRecord(data) || !isPageId(data["pageId"])) return;
      const update = asBytes(data["update"]);
      if (update === null || update.byteLength > MAX_AWARENESS_BYTES) return;
      if (rooms.draining) return;
      if (!awarenessBucket.take(rooms.now())) return; // too many: dropped without a word
      const pageId = data["pageId"];
      const member = memberOf(rooms, pageId, socket.id);
      if (!member) return;
      if (!(await ensureFresh(rooms, member))) return;
      if (memberOf(rooms, pageId, socket.id) !== member) return;
      // Who it is comes from the socket; bytes that cannot be read are not relayed (T104). A browser speaks for its
      // own awareness client only: an update naming several, or a client another socket holds, is dropped.
      const stamped = stampAwareness(update, speaker);
      const entry = stamped?.entries.length === 1 ? stamped.entries[0] : undefined;
      if (stamped === null || entry === undefined) return;
      if (!claimSpeaker(rooms, pageId, socket.id, entry)) return;
      // The block this socket's cursor is in, kept only to address `page:notice`.
      setSocketAt(pageId, socket.id, stamped.at);
      rooms.deps.emitToPage(pageId, "page:awareness", { pageId, update: stamped.update }, socket.id);
    }),
  );

  socket.on("disconnect", (reason: unknown, description: unknown) => {
    for (const attempt of joining.values()) attempt.cancelled = true;
    // A packet over the transport's limit closed the connection before any handler saw it (T084): the pages this
    // socket was on remember it for the person's next join, which tells their tab not to send it again.
    if (isPacketCut(reason, description)) {
      const at = rooms.now();
      for (const [key, cut] of rooms.cuts) if (at - cut.at >= CUT_WINDOW_MS) rooms.cuts.delete(key);
      for (const pageId of rooms.bySocket.get(socket.id) ?? []) {
        const cut = cutsOf(rooms, userId, pageId);
        rooms.cuts.set(cutKey(userId, pageId), { count: (cut?.count ?? 0) + 1, at, told: false });
      }
      fastify.log.warn({ userId, pages: [...(rooms.bySocket.get(socket.id) ?? [])] }, "page room: a packet over the transport limit closed a connection");
    }
    for (const pageId of [...(rooms.bySocket.get(socket.id) ?? [])]) {
      void removeMember(rooms, socket, pageId).catch((err: unknown) => {
        fastify.log.warn({ err, pageId }, "page room cleanup failed");
      });
    }
  });
}
