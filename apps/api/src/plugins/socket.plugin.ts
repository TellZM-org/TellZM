import fp from "fastify-plugin";
import { fireAndForget } from "../lib/fire-and-forget.js";
import type { FastifyInstance } from "fastify";
import { Server } from "socket.io";
import { isConfigured as authIsConfigured, verifySessionToken as authVerifySessionToken } from "../edition/auth.js";
import { SocketService } from "../lib/socket-service.js";
import { setRealtimeIo } from "../lib/realtime-io-slot.js";
import { assertCallerIsDraftMember } from "../routes/process-instance-drafts.route.js";
import { registerPageRoom, startPageRooms, type PageRoomOptions } from "./socket-page-room.js";
import { startProjectRooms } from "./socket-project-rooms.js";
import { setBoardAccessHook } from "../services/page/live/access-notify.js";
import { extractAuthClaims, type AuthClaims } from "./auth.plugin.js";
import { getPort } from "../edition/registry.js";
import { demoSocketsEnabled, resolveToken } from "../edition/demo.js";
import { evaluateRequestPolicy } from "../services/policy/policy-gate.service.js";
import {
  isLocalSessionLive,
  sessionRoom,
  sweepStaleLocalSessionSockets,
} from "../services/auth/session-cutoff.service.js";
import type { Socket } from "socket.io";
import type { WhiteboardAccessLevel } from "@axon/shared-types";
import {
  WHITEBOARD_ROOM_ACCESS_TTL_MS,
  createWhiteboardRoomAccessCache,
  resolveWhiteboardRoomAccess,
} from "../lib/whiteboard-room-access.js";

/**
 * Spec 079 T070 — demo sessions on the live connection, UAT only. A demo
 * socket is refused by default: it gets the page room of its own sandbox (and
 * the workspace room's broadcasts, which the page editor reads `page:updated`
 * from to refresh embedded islands) and nothing else. The only other handlers
 * a demo socket has answer a join or lock request with a refusal, so the
 * client's ack does not hang; every other event of the connection has no
 * handler on a demo socket and is dropped. The test pins `eventNames()`.
 */
const DEMO_REFUSED_ACKS: Readonly<Record<string, (data: unknown) => unknown>> = {
  "draft:join": () => false,
  "whiteboard:join": () => false,
  "whiteboard:lock_request": (data) => ({ granted: false, state: { whiteboardId: whiteboardIdOf(data), holderUserId: null } }),
  "whiteboard:lock_takeover": (data) => ({ granted: false, state: { whiteboardId: whiteboardIdOf(data), holderUserId: null } }),
};

/** setTimeout's ceiling; a demo session lasts 24 h, far below it. */
const MAX_TIMER_MS = 2_147_483_647;

/** The name shown for a person in a live page: their name, else their email, as the web client shows it (spec 079 T104). */
function displayName(user: { name: string | null; email: string }): string {
  return user.name?.trim() || user.email || "Someone";
}

function whiteboardIdOf(data: unknown): unknown {
  return typeof data === "object" && data !== null && "whiteboardId" in data ? data.whiteboardId : undefined;
}

/**
 * Largest single socket.io packet the server accepts: 1.5 MiB (1,572,864 bytes).
 * socket.io's default (`maxHttpBufferSize`) is 1e6 bytes and a longer packet
 * closes the connection before any handler runs. The page room refuses a
 * `page:update` over `LIVE_UPDATE_MAX_BYTES` (1 MiB) with an ack, which needs
 * the packet to arrive; the limit applies to every handler on this server, not
 * only the page room (spec 079, task 9).
 *
 * The web client sends no update over 1 MiB (T084): a local change over it is
 * taken back on the person's screen, and what goes in one send (a batch, what a
 * tab owes after a reconnect) is cut into parts under it. Over WebSocket an
 * update travels as its own binary frame: 1 MiB plus nothing. Over HTTP long
 * polling binary is sent as base64 (4/3) with the event's text packet in the
 * same body: about 1.34 MiB. Both arrive. A packet over this limit from a client
 * that does not keep under it closes the connection; the page room remembers the
 * cut and tells the person's next join (`cut`), so their tab does not send it
 * again, and refuses their joins of the page for a while after repeated cuts.
 */
export const MAX_SOCKET_PACKET_BYTES = 1_572_864;

/**
 * The socket servers of this process, so the shutdown can close their connections right after the live drain, and
 * whether each still takes new connections.
 */
const servers = new Map<Server, { leaving: boolean }>();

/**
 * From the start of a shutdown this process takes no new socket connection (T084, fourth round): the handshake is
 * answered 403, which a socket.io client takes as a failed attempt and tries again later, by when the next process
 * answers. Connections that exist stay until `closeSocketTransports`.
 *
 * Found on UAT: the sockets were closed right after the live drain, and the process went on accepting connections
 * until its server closed (the workers drain first, up to 25 s; about a second there). A tab that reconnected in
 * that time was on a process that could only answer its joins `retry`, read every query again (the web app does on
 * each reconnect) against an API about to go, and was cut again. A handshake that was under way when the server
 * closed kept the server from closing at all: a long-polling connection made after the last close of the
 * transports is nobody's to close, and the HTTP server waits for it (39 s on a local stack, until the tab left).
 */
export function refuseNewSocketConnections(): void {
  for (const state of servers.values()) state.leaving = true;
}

/**
 * Closes the transport of every socket connection of this process (T084): a transport close, so browsers reconnect
 * by themselves, to the next process. The API's shutdown calls it right after the live drain, before the workers
 * (up to 25 s); the plugin's `preClose` does the same when the server is closed any other way. No connection is
 * taken after it (`refuseNewSocketConnections`).
 */
export function closeSocketTransports(): void {
  refuseNewSocketConnections();
  for (const io of servers.keys()) io.engine.close();
}

const LOCAL_SESSION_SWEEP_MS = 60_000;

export type SocketPluginOptions = {
  /** Clock, re-check window and sweep of the page room; tests inject them. */
  pageRoom?: PageRoomOptions;
  /** How often live local sessions are re-checked (default 60 s). */
  localSessionSweepMs?: number;
  /** How often the rooms of projects are compared with everybody's access (default 60 s). */
  projectRoomSweepMs?: number;
  /** Tests only: each demo socket once its handlers are registered (spec 079 T070). */
  onDemoSocket?: (socket: Socket) => void;
  /** How long a socket's whiteboard access is trusted before it is checked again (default 30 s). */
  whiteboardAccessTtlMs?: number;
  /** A whiteboard access lookup that has not settled by then fails and the event is refused (default 5 s). */
  whiteboardAccessLookupTimeoutMs?: number;
  /** Board events one socket may have waiting; further events are dropped (default 500). */
  boardQueueMaxEvents?: number;
  /** Payload bytes one socket may have waiting; further events are dropped (default 8 MiB). */
  boardQueueMaxBytes?: number;
};

/** A socket's dropped board events are logged at most this often. */
const BOARD_QUEUE_DROP_LOG_MS = 5_000;

const BOARD_QUEUE_MAX_EVENTS = 500;
const BOARD_QUEUE_MAX_BYTES = 8 * 1024 * 1024;

/** Approximate size of an event payload held in a socket's board queue. */
function payloadBytes(data: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(data) ?? "");
  } catch {
    return 0;
  }
}

/**
 * Review R3 (spec 078 T076, F3): a draft room is reachable only when
 *   1. the draft belongs to the workspace this socket connected for, AND
 *   2. the user passes the same ACL the REST draft routes use
 *      (`assertCallerIsDraftMember` — draft exists + ACTIVE membership of the
 *      draft's workspace; the rule is reused, not duplicated).
 * Both refusal kinds (missing draft, foreign draft, non-member) answer the
 * same generic ack(false)/silence — a probe learns nothing.
 */
async function draftRoomAllowed(
  fastify: FastifyInstance,
  draftId: string,
  userId: string,
  socketWorkspaceId: string,
): Promise<boolean> {
  const acl = await assertCallerIsDraftMember(fastify, draftId, userId);
  return acl.ok && acl.workspaceId === socketWorkspaceId;
}

export default fp<SocketPluginOptions>(async function socketPlugin(fastify: FastifyInstance, opts: SocketPluginOptions = {}) {
  const taking = { leaving: false };
  const whiteboardAccessTtlMs = opts.whiteboardAccessTtlMs ?? WHITEBOARD_ROOM_ACCESS_TTL_MS;
  const boardQueueMaxEvents = opts.boardQueueMaxEvents ?? BOARD_QUEUE_MAX_EVENTS;
  const boardQueueMaxBytes = opts.boardQueueMaxBytes ?? BOARD_QUEUE_MAX_BYTES;
  const io = new Server(fastify.server, {
    maxHttpBufferSize: MAX_SOCKET_PACKET_BYTES,
    // Asked for a handshake only, never for a request of a connection that exists. A process that is leaving
    // refuses it (`refuseNewSocketConnections`).
    allowRequest: (_request, decide) => decide(null, !taking.leaving),
    cors: {
      origin: process.env["APP_URL"] ?? "http://localhost:3000",
      methods: ["GET", "POST"],
    },
  });

  servers.set(io, taking);
  setRealtimeIo(io);
  const socketService = new SocketService(io, fastify.log);
  const pageRooms = startPageRooms(fastify, io, socketService, opts.pageRoom);
  const projectRooms = startProjectRooms(fastify, io, opts.projectRoomSweepMs);
  setBoardAccessHook((changedUserId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (changedUserId !== null && socket.data["userId"] !== changedUserId) continue;
      const recheck: unknown = socket.data["recheckBoards"];
      if (typeof recheck === "function") recheck();
    }
  });
  const localSessionSweepMs = opts.localSessionSweepMs ?? LOCAL_SESSION_SWEEP_MS;
  let sessionSweeper: NodeJS.Timeout | undefined;
  if (getPort("auth").localAccounts) {
    sessionSweeper = setInterval(() => {
      void sweepStaleLocalSessionSockets({ prisma: fastify.prisma, log: fastify.log });
    }, localSessionSweepMs);
    sessionSweeper.unref?.();
  }
  // Spec 079 T070 — read once, when the plugin registers, the same way the
  // companion route reads it (demo.route.ts). Unset (production), a `demo:`
  // token takes the Clerk path below and is refused exactly as before.
  const demoSockets = demoSocketsEnabled();

  // Feature 053 US4 — server-side typing-presence registry.
  // Maps socketId → Map<"draftId|stageRef|fieldKey", { lastSeenAt, draftId, stageRef, fieldKey, userId, name }>.
  // A 5s sweeper evicts entries older than 3s and broadcasts `isTyping=false` to
  // the affected draft room so co-editors clear the badge even if the typing
  // socket dropped without emitting a stop event.
  type TypingEntry = {
    lastSeenAt: number;
    draftId: string;
    stageRef: string;
    fieldKey: string;
    userId: string;
    name: string | null;
  };
  const typingBySocket = new Map<string, Map<string, TypingEntry>>();
  const TYPING_TTL_MS = 3_000;
  const TYPING_SWEEP_MS = 5_000;

  const typingSweeper = setInterval(() => {
    const now = Date.now();
    for (const [socketId, entries] of typingBySocket.entries()) {
      for (const [key, entry] of entries.entries()) {
        if (now - entry.lastSeenAt > TYPING_TTL_MS) {
          io.to(`draft:${entry.draftId}`).emit("draft:typing", {
            draftId: entry.draftId,
            stageRef: entry.stageRef,
            fieldKey: entry.fieldKey,
            isTyping: false,
            by: { id: entry.userId, name: entry.name },
          });
          entries.delete(key);
        }
      }
      if (entries.size === 0) typingBySocket.delete(socketId);
    }
  }, TYPING_SWEEP_MS);

  // Feature 066 Phase 3 — per-board advisory edit lock (drawio). Ephemeral,
  // in-memory, server-authoritative. Mirrors the typing-presence registry
  // above: a module-level Map keyed by whiteboardId, a sweeper that frees
  // expired entries and broadcasts the free state, and per-socket handlers
  // inside the connection handler below.
  type LockEntry = { holderUserId: string; holderSocketId: string; holderName: string | null; expiresAt: number };
  const boardLocks = new Map<string, LockEntry>();
  const LOCK_TTL_MS = 30_000;
  const LOCK_SWEEP_MS = 5_000;

  const lockSweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, l] of boardLocks) {
      if (l.expiresAt <= now) {
        boardLocks.delete(id);
        io.to(`whiteboard:${id}`).emit("whiteboard:lock_state", { whiteboardId: id, holderUserId: null });
      }
    }
  }, LOCK_SWEEP_MS);

  const lockStateFor = (id: string) => {
    const l = boardLocks.get(id);
    return l && l.expiresAt > Date.now()
      ? { whiteboardId: id, holderUserId: l.holderUserId, holderName: l.holderName, expiresAt: l.expiresAt }
      : { whiteboardId: id, holderUserId: null };
  };

  // Auth middleware
  io.use(async (socket, next) => {
    const token = socket.handshake.auth["token"] as string | undefined;
    // Spec 079 T070 — a demo session, only where DEMO_COMPANION_ENABLED=1:
    // resolved by the auth plugin's own lookup (resolveToken) and marked
    // as a demo socket, a machine identity like its REST requests.
    if (demoSockets && typeof token === "string" && token.startsWith("demo:")) {
      let resolved: Awaited<ReturnType<typeof resolveToken>>;
      try {
        resolved = await resolveToken(fastify.prisma, token);
      } catch {
        // The session could not be looked up (the database): not a refusal of the token (T084, fourth round). The web
        // client takes UNAUTHORIZED for a demo token as final and drops its socket, which ends live editing in every
        // open page; UNAVAILABLE it tries again.
        return next(new Error("UNAVAILABLE"));
      }
      if (!resolved?.user) return next(new Error("UNAUTHORIZED"));
      socket.data["userId"] = resolved.user.id;
      socket.data["userName"] = displayName(resolved.user);
      socket.data["demo"] = true;
      socket.data["demoToken"] = token;
      socket.data["demoExpiresAt"] = resolved.expiresAt.getTime();
      return next();
    }
    if (!token || !authIsConfigured()) {
      return next(new Error("UNAUTHORIZED"));
    }

    let verified: Awaited<ReturnType<typeof authVerifySessionToken>>;
    try {
      verified = await authVerifySessionToken(token);
    } catch {
      return next(new Error("UNAUTHORIZED"));
    }
    // Resolve the session subject id to our internal User.id (same lookup shape
    // auth.plugin.ts uses). WorkspaceMember.userId / the draft:typing load all
    // key on User.id, not the Clerk subject — see 067.
    let user: { id: string; name: string | null; email: string } | null;
    try {
      user = await fastify.prisma.user.findFirst({
        where: { clerkId: verified.sub, deletedAt: null },
        select: { id: true, name: true, email: true },
      });
    } catch {
      // The person could not be looked up (the database): not a refusal of their sign-in (T084, fourth round). A
      // second UNAUTHORIZED in a row tells the web client the session ended; UNAVAILABLE it tries again.
      return next(new Error("UNAVAILABLE"));
    }
    if (!user) {
      return next(new Error("UNAUTHORIZED"));
    }
    socket.data["userId"] = user.id;
    // The name others see on this person's cursor in a live page (spec 079 T104), never the browser's word.
    socket.data["userName"] = displayName(user);
    // What the company SSO / two-factor policy decides on, kept for the page room.
    socket.data["authClaims"] = { fva: verified.fva, sid: verified.sid } satisfies AuthClaims;

    try {
      if (!(await isLocalSessionLive(fastify.prisma, verified.sid, user.id))) return next(new Error("UNAUTHORIZED"));
    } catch {
      return next(new Error("UNAVAILABLE"));
    }

    next();
  });

  /**
   * `isActive: true` is required, not just presence of a row: archiveUser
   * (services/admin/user-archival.service.ts) flips every WorkspaceMember row to
   * isActive: false on archival without ever deleting it, so an archived user
   * still has a row here, and a token that hasn't expired yet. A deleted
   * company takes its workspaces with it (spec 081 T058).
   */
  const maySeeWorkspace = async (userId: string, workspaceId: string): Promise<boolean> =>
    (await fastify.prisma.workspaceMember.findFirst({
      where: {
        workspaceId,
        userId,
        isActive: true,
        user: { deletedAt: null },
        workspace: { deletedAt: null, company: { deletedAt: null } },
      },
      select: { id: true },
    })) !== null;

  // Workspace membership, checked before the connection exists (spec 079, fix round 1, I2). It used to run in
  // the connection handler, awaited before any handler was registered, so an event a client sent the moment
  // it was connected (a `page:join` on reconnecting) arrived with no handler and got no answer. Done here,
  // no event of a socket is handled before it passed, and the connection handler registers everything at once.
  // A refusal is a connect error, which a socket.io client does not retry by itself: FORBIDDEN for no workspace
  // or no membership, UNAVAILABLE when the membership could not be checked.
  io.use(async (socket, next) => {
    const userId = socket.data["userId"] as string;
    const workspaceId = socket.handshake.query["workspaceId"];
    if (typeof workspaceId !== "string" || workspaceId === "") return next(new Error("FORBIDDEN"));

    try {
      if (!(await maySeeWorkspace(userId, workspaceId))) return next(new Error("FORBIDDEN"));
    } catch {
      // The check could not be made (the database): nobody is admitted, and the client tries again (fix round 3,
      // N4). FORBIDDEN, which the web client takes as final, is kept for "not a member".
      return next(new Error("UNAVAILABLE"));
    }
    socket.data["workspaceId"] = workspaceId;
    next();
  });

  // The company's rule for signing in, as every REST route asks it (spec 081 T114). It cannot fail: where the
  // rule cannot be read, it lets in and logs it. Two-step missing is UNAUTHORIZED, which the web tries again:
  // the person can set it up in this very tab.
  io.use(async (socket, next) => {
    if (socket.data["demo"] === true) return next();
    const userId = socket.data["userId"] as string;
    const claims = (socket.data["authClaims"] as AuthClaims | undefined) ?? { fva: null, sid: null };
    const workspaceId = socket.data["workspaceId"] as string;
    const decision = await evaluateRequestPolicy(
      { prisma: fastify.prisma, redis: fastify.redis, log: fastify.log },
      userId,
      claims,
      { workspaceId },
    );
    if (decision?.outcome.action === "block") {
      return next(new Error(decision.outcome.control === "sso" ? "FORBIDDEN" : "UNAUTHORIZED"));
    }
    next();
  });

  io.use(async (socket, next) => {
    try {
      await projectRooms.prepare(socket);
    } catch {
      return next(new Error("UNAVAILABLE"));
    }
    next();
  });

  /**
   * Spec 079 T070 — a demo socket's whole surface. The page room, asked as a
   * demo caller (exempt from the company policy as on REST, its session
   * resolved again on every question); the workspace room's broadcasts
   * (receive only: the sandbox data its REST reads reach anyway); refusals for
   * join and lock requests; nothing else. No presence broadcast, no
   * user-socket registration. Closed when the session ends.
   */
  const connectDemoSocket = (socket: Socket, userId: string, workspaceId: string): void => {
    const token = String(socket.data["demoToken"]);
    // The session's end (the earlier of its own and its owner's, phase 13 fix
    // round 1): the socket is closed then. A session removed earlier is caught
    // by the page room, which resolves the session again on every question.
    const endsIn = Math.max(0, Number(socket.data["demoExpiresAt"]) - Date.now());
    const expiry = setTimeout(() => socket.disconnect(true), Math.min(endsIn, MAX_TIMER_MS));
    void Promise.resolve(socket.join(`workspace:${workspaceId}`)).catch((err: unknown) =>
      fastify.log.warn({ err, socketId: socket.id }, "workspace room join failed"),
    );
    projectRooms.join(socket);
    registerPageRoom(fastify, io, socket, { userId, workspaceId, caller: { kind: "demo", token }, name: String(socket.data["userName"] ?? "") });
    for (const [event, answer] of Object.entries(DEMO_REFUSED_ACKS)) {
      socket.on(event, (data: unknown, ack?: unknown) => {
        if (typeof ack === "function") ack(answer(data));
      });
    }
    fastify.log.info({ userId, workspaceId, socketId: socket.id }, "Demo socket connected");
    socket.on("disconnect", () => {
      clearTimeout(expiry);
      fastify.log.info({ userId, socketId: socket.id }, "Demo socket disconnected");
    });
    opts.onDemoSocket?.(socket);
  };

  io.on("connection", (socket) => {
    const userId = socket.data["userId"] as string;
    const workspaceId = socket.data["workspaceId"] as string;
    if (socket.data["demo"] === true) {
      connectDemoSocket(socket, userId, workspaceId);
      return;
    }

    // Join the workspace's room and the person's own (services/access-cutoff.service.ts finds the socket
    // there). Nothing waits for it: every handler below is registered in this same turn.
    const room = `workspace:${workspaceId}`;
    const sessionId = (socket.data["authClaims"] as AuthClaims | undefined)?.sid ?? null;
    const rooms = [room, `user:${userId}`];
    if (getPort("auth").localAccounts && sessionId) rooms.push(sessionRoom(sessionId));
    const joined = Promise.resolve(socket.join(rooms));
    projectRooms.join(socket);
    // Asked once more from inside the rooms: somebody removed, or signed out, between the first answer and the
    // join was not in a room yet when their connections were ended, and would stay.
    joined
      .then(async () => (await maySeeWorkspace(userId, workspaceId)) && (await isLocalSessionLive(fastify.prisma, sessionId, userId)))
      .then((may) => {
        if (!may) socket.disconnect(true);
      })
      .catch((err: unknown) => fastify.log.warn({ err, socketId: socket.id }, "workspace room join or second membership check failed"));
    socketService.registerSocket(userId, socket.id);

    fastify.log.info({ userId, workspaceId, socketId: socket.id }, "Socket connected");

    // Broadcast presence on connect
    socket.to(room).emit("presence:update", { userId, view: "unknown" });

    // Handle presence ping
    socket.on("presence:ping", (data: { view: string }) => {
      socket.to(room).emit("presence:update", { userId, view: data.view });
    });

    // Spec 079 — page rooms: the live, co-edited document of a page. Access is
    // decided per page by the same rule the REST block routes apply; the
    // handlers and their disconnect cleanup live in socket-page-room.ts.
    const authClaims = (socket.data["authClaims"] as AuthClaims | undefined) ?? { fva: null, sid: null };
    registerPageRoom(fastify, io, socket, { userId, workspaceId, claims: authClaims, name: String(socket.data["userName"] ?? "") });

    // Feature 053 — Draft co-edit rooms.
    // Client joins `draft:{draftId}` after fetching the draft. Review R3
    // (spec 078 T076, F3): the workspace room alone is NOT the ACL gate — the
    // draft must belong to THIS socket's workspace and the user must pass the
    // same assertCallerIsDraftMember rule the REST draft routes use. A refused
    // join acks false only: no difference between a missing and a foreign
    // draft. After joining, the client receives `draft:updated`,
    // `draft:submitted`, `draft:discarded`, `draft:revision_restored`, and
    // `draft:typing` events.
    socket.on("draft:join", async (data: { draftId: string }, ack?: (ok: boolean) => void) => {
      if (!data?.draftId) {
        ack?.(false);
        return;
      }
      const allowed = await draftRoomAllowed(fastify, data.draftId, userId, workspaceId);
      if (!allowed) {
        ack?.(false);
        return;
      }
      await socket.join(`draft:${data.draftId}`);
      ack?.(true);
    });

    socket.on("draft:leave", async (data: { draftId: string }) => {
      if (!data?.draftId) return;
      await socket.leave(`draft:${data.draftId}`);
    });

    // Feature 066 — per-board `whiteboard:{id}` rooms + ephemeral cursor
    // presence. Client joins after opening a whiteboard editor.
    //
    // Access (hotfix): the room follows the board's own access rules, the
    // ones the REST read and save paths use (lib/whiteboard-room-access.ts →
    // getWhiteboardAccess): the board must be in THIS socket's workspace, and
    //   - join and presence need view access; a refused join acks false
    //     exactly like a missing board;
    //   - drawio_patch, drawio_resync, lock_request and lock_takeover need
    //     edit access; a refused one is not relayed (locks ack granted:false);
    //   - lock_heartbeat / lock_release stay holder-only.
    // The level is cached per socket per board for `whiteboardAccessTtlMs`
    // (30 s), so a patch stream costs no query; a timer re-checks every
    // joined board on the same period and drops the socket from a board it
    // may no longer view (silently, as a refused join), and frees a lock it
    // may no longer edit with. The timer runs OUTSIDE the event queue, so a
    // socket cannot hold it off by flooding its own queue. A lookup that has
    // not settled after 5 s fails and the event is refused.
    //
    // Every board event of one socket runs in arrival order through
    // `inOrder`: the access lookups are async, and without the queue a patch
    // could overtake an earlier one, a lock_release could run before the
    // lock_request it follows, and the presence ping the client sends right
    // after `whiteboard:join` (without waiting for its ack) would be handled
    // before the join finished and dropped. The queue is bounded: above
    // `boardQueueMaxEvents` waiting events or `boardQueueMaxBytes` of waiting
    // payload a further event is dropped (a join or lock request is answered
    // as refused) and logged at most every 5 s per socket. The socket is NOT
    // disconnected: the web client does not reconnect after a server-side
    // disconnect, and an allowed editor can fill the queue during a database
    // stall. A queued event whose socket has disconnected does nothing.
    //
    // `joinedBoards` drives `whiteboard:presence_left` on disconnect/leave
    // and is the proof of admission for every other board event.
    const joinedBoards = new Set<string>();
    const boardAccess = createWhiteboardRoomAccessCache(
      (id) => resolveWhiteboardRoomAccess(fastify.prisma, userId, workspaceId, id),
      { ttlMs: whiteboardAccessTtlMs, lookupTimeoutMs: opts.whiteboardAccessLookupTimeoutMs },
    );

    let boardQueue: Promise<void> = Promise.resolve();
    let queuedEvents = 0;
    let queuedBytes = 0;
    let droppedSinceLog = 0;
    let lastDropLogAt = 0;
    const inOrder = (task: () => Promise<void> | void, data?: unknown, refuse?: () => void) => {
      if (!socket.connected) return;
      const bytes = data === undefined ? 0 : payloadBytes(data);
      if (queuedEvents + 1 > boardQueueMaxEvents || queuedBytes + bytes > boardQueueMaxBytes) {
        refuse?.();
        droppedSinceLog += 1;
        const at = Date.now();
        if (at - lastDropLogAt >= BOARD_QUEUE_DROP_LOG_MS) {
          fastify.log.warn(
            { userId, socketId: socket.id, dropped: droppedSinceLog, queuedEvents, queuedBytes },
            "whiteboard socket event queue over its limit; dropping events",
          );
          lastDropLogAt = at;
          droppedSinceLog = 0;
        }
        return;
      }
      queuedEvents += 1;
      queuedBytes += bytes;
      boardQueue = boardQueue
        .then(() => (socket.connected ? task() : undefined))
        .catch((err: unknown) => {
          fastify.log.warn({ err, userId, socketId: socket.id }, "whiteboard socket event failed");
        })
        .finally(() => {
          queuedEvents -= 1;
          queuedBytes -= bytes;
        });
    };

    const releaseLockHeldHere = (id: string) => {
      const l = boardLocks.get(id);
      if (l && l.holderSocketId === socket.id) {
        boardLocks.delete(id);
        io.to(`whiteboard:${id}`).emit("whiteboard:lock_state", { whiteboardId: id, holderUserId: null });
      }
    };

    const leaveBoard = async (id: string) => {
      // Before the await: the re-check runs beside the queue, so a second
      // caller must already see the board as left.
      joinedBoards.delete(id);
      boardAccess.forget(id);
      await socket.leave(`whiteboard:${id}`);
      socket.to(`whiteboard:${id}`).emit("whiteboard:presence_left", { whiteboardId: id, userId });
      // Feature 066 Phase 3 — leaving the board releases any lock this socket
      // holds on it, same as an outright disconnect (below).
      releaseLockHeldHere(id);
    };

    /**
     * The socket's current level on a board it joined, or null when it did
     * not join it, lost view access (it is then dropped from the board) or
     * the lookup failed (refused this time, not dropped).
     */
    const joinedBoardAccess = async (
      id: string | undefined,
      opts?: { fresh?: boolean },
    ): Promise<Exclude<WhiteboardAccessLevel, "NONE"> | null> => {
      if (!id || !joinedBoards.has(id)) return null;
      let level: WhiteboardAccessLevel;
      try {
        level = await boardAccess.get(id, opts);
      } catch (err) {
        fastify.log.warn({ err, userId, whiteboardId: id }, "whiteboard access check failed");
        return null;
      }
      if (!joinedBoards.has(id)) return null;
      if (level === "NONE") {
        await leaveBoard(id);
        return null;
      }
      if (level !== "EDIT") releaseLockHeldHere(id);
      return level;
    };

    // Not through `inOrder` (see above). One pass at a time.
    let rechecking = false;
    let recheckAgain = false;
    /** After a change of access: nothing known before it counts, also not in a pass that is under way. */
    const recheckBoards = (): void => {
      for (const id of joinedBoards) boardAccess.forget(id);
      recheckAgain = rechecking;
      if (!rechecking) runRecheck();
    };
    socket.data["recheckBoards"] = recheckBoards;
    const accessRecheck = setInterval(() => {
      if (!socket.connected) {
        clearInterval(accessRecheck);
        return;
      }
      if (!rechecking) runRecheck();
    }, whiteboardAccessTtlMs);
    accessRecheck.unref?.();
    function runRecheck(): void {
      if (joinedBoards.size === 0) return;
      rechecking = true;
      (async () => {
        for (const id of [...joinedBoards]) await joinedBoardAccess(id, { fresh: true });
      })()
        .catch((err: unknown) => {
          fastify.log.warn({ err, userId, socketId: socket.id }, "whiteboard access re-check failed");
        })
        .finally(() => {
          rechecking = false;
          if (recheckAgain) {
            recheckAgain = false;
            runRecheck();
          }
        });
    }

    socket.on("whiteboard:join", (data: { whiteboardId: string }, ack?: (ok: boolean) => void) => {
      inOrder(async () => {
        const id = data?.whiteboardId;
        if (!id) {
          ack?.(false);
          return;
        }
        let level: WhiteboardAccessLevel = "NONE";
        try {
          level = await boardAccess.get(id, { fresh: true });
        } catch (err) {
          fastify.log.warn({ err, userId, whiteboardId: id }, "whiteboard access check failed");
        }
        if (level === "NONE" || !socket.connected) {
          if (joinedBoards.has(id)) await leaveBoard(id);
          else boardAccess.forget(id);
          ack?.(false);
          return;
        }
        await socket.join(`whiteboard:${id}`);
        joinedBoards.add(id);
        ack?.(true);
        // Presence is fire-and-forget with no server-side snapshot: a socket
        // that was alone in the room when it last pinged has no reason to ping
        // again, so a later joiner would otherwise never learn about it. Ask
        // every other current member to re-announce themselves to the newcomer
        // (see useWhiteboardRoom's whiteboard:presence_request handler).
        socket.to(`whiteboard:${id}`).emit("whiteboard:presence_request", { whiteboardId: id });
        // Feature 066 Phase 3 — a late joiner needs to learn the board is
        // already locked (or free) rather than waiting for the next lock_state
        // broadcast, which may never come if nothing changes.
        socket.emit("whiteboard:lock_state", lockStateFor(id));
      }, data, () => ack?.(false));
    });

    socket.on("whiteboard:leave", (data: { whiteboardId: string }) => {
      inOrder(async () => {
        const id = data?.whiteboardId;
        if (!id || !joinedBoards.has(id)) return;
        await leaveBoard(id);
      }, data);
    });

    // Feature 066 Phase 3 — per-board advisory edit lock (drawio). Server is
    // the single authority: the ack's `granted` reflects whether THIS socket
    // now holds the lock, so the client never has to infer holding from a
    // holderUserId it can't map to itself. Requesting or taking over needs
    // edit access; a viewer is told the current state with granted:false.
    const heldBy = (id: string) => boardLocks.get(id)?.holderSocketId === socket.id;
    const lockRefusal = (id: string | undefined, level: WhiteboardAccessLevel | null) => ({
      granted: false,
      state: id && level ? lockStateFor(id) : { whiteboardId: id, holderUserId: null },
    });

    socket.on(
      "whiteboard:lock_request",
      (data: { whiteboardId: string; name?: string | null }, ack?: (r: unknown) => void) => inOrder(async () => {
        const id = data?.whiteboardId;
        const level = await joinedBoardAccess(id);
        if (!id || level !== "EDIT") {
          ack?.(lockRefusal(id, level));
          return;
        }
        // Again, synchronously with the set: a re-check drop between the
        // access check and here must not leave a lock behind.
        if (!joinedBoards.has(id)) {
          ack?.(lockRefusal(id, null));
          return;
        }
        const cur = boardLocks.get(id);
        if (!cur || cur.expiresAt <= Date.now()) {
          boardLocks.set(id, {
            holderUserId: userId,
            holderSocketId: socket.id,
            holderName: data.name ?? null,
            expiresAt: Date.now() + LOCK_TTL_MS,
          });
          io.to(`whiteboard:${id}`).emit("whiteboard:lock_state", lockStateFor(id));
        }
        ack?.({ granted: heldBy(id), state: lockStateFor(id) });
      }, data, () => ack?.(lockRefusal(data?.whiteboardId, null))),
    );

    socket.on(
      "whiteboard:lock_takeover",
      (data: { whiteboardId: string; name?: string | null }, ack?: (r: unknown) => void) => inOrder(async () => {
        const id = data?.whiteboardId;
        const level = await joinedBoardAccess(id);
        if (!id || level !== "EDIT") {
          ack?.(lockRefusal(id, level));
          return;
        }
        if (!joinedBoards.has(id)) {
          ack?.(lockRefusal(id, null));
          return;
        }
        boardLocks.set(id, {
          holderUserId: userId,
          holderSocketId: socket.id,
          holderName: data.name ?? null,
          expiresAt: Date.now() + LOCK_TTL_MS,
        });
        io.to(`whiteboard:${id}`).emit("whiteboard:lock_state", lockStateFor(id));
        ack?.({ granted: heldBy(id), state: lockStateFor(id) });
      }, data, () => ack?.(lockRefusal(data?.whiteboardId, null))),
    );

    // Holder-only, and in order with the lock_request / lock_takeover before
    // them (a release must not overtake the request it follows).
    socket.on("whiteboard:lock_heartbeat", (data: { whiteboardId: string }) => {
      inOrder(() => {
        const id = data?.whiteboardId;
        const l = id ? boardLocks.get(id) : undefined;
        // Holder-only, and only while still in the board: a lock must not be
        // kept alive by a socket the board has dropped.
        if (id && l && l.holderSocketId === socket.id && joinedBoards.has(id)) l.expiresAt = Date.now() + LOCK_TTL_MS;
      }, data);
    });

    socket.on("whiteboard:lock_release", (data: { whiteboardId: string }) => {
      inOrder(() => {
        const id = data?.whiteboardId;
        if (id) releaseLockHeldHere(id);
      }, data);
    });

    // Presence needs view access only (a joined board, still viewable).
    socket.on(
      "whiteboard:presence",
      (data: {
        whiteboardId: string;
        x: number;
        y: number;
        selectedIds?: string[];
        name?: string | null;
        color?: string;
      }) => inOrder(async () => {
        const id = data?.whiteboardId;
        if (!id || !(await joinedBoardAccess(id))) return; // only relay for boards this socket joined
        socket.to(`whiteboard:${id}`).emit("whiteboard:presence", {
          whiteboardId: id,
          userId,
          name: data.name ?? null,
          color: data.color,
          x: data.x,
          y: data.y,
          selectedIds: data.selectedIds ?? [],
        });
      }, data),
    );

    // Feature 068 US1 — drawio co-edit patch relay. The server is a
    // pass-through: it never parses drawio's patch/checksum internals. It
    // relays only for a joined board this socket may EDIT (hotfix: this was
    // advisory before — a viewer's patch reached every open editor, whose
    // autosave then stored it) and re-broadcasts to the board room EXCLUDING
    // the sender, stamping the originating user's id as `actorId`. Durable
    // writes are still permission-checked on the REST save path. Inert when
    // REALTIME_ENABLED is off (the plugin isn't registered at all).
    socket.on(
      "whiteboard:drawio_patch",
      (data: { whiteboardId: string; patch: unknown; checksum: string; clientId?: unknown; seq: number }) => inOrder(async () => {
        const id = data?.whiteboardId;
        if (!id || (await joinedBoardAccess(id)) !== "EDIT") return;
        socket.to(`whiteboard:${id}`).emit("whiteboard:drawio_patch", {
          whiteboardId: id,
          actorId: userId,
          patch: data.patch,
          checksum: data.checksum,
          // Which open editor it is: one person can have several, each with its own numbers.
          clientId: typeof data.clientId === "string" ? data.clientId.slice(0, 64) : undefined,
          seq: data.seq,
        });
      }, data),
    );

    // Feature 068 US2 — divergence-recovery signal. A client that can't
    // reconcile (checksum mismatch / reconnect), or that observed an
    // out-of-band edit, asks the room to reset-to-truth. Pure pass-through,
    // sender-excluded, edit access required (an `mcp_edit` resync makes every
    // open editor reload).
    socket.on(
      "whiteboard:drawio_resync",
      (data: { whiteboardId: string; reason: string }) => inOrder(async () => {
        const id = data?.whiteboardId;
        if (!id || (await joinedBoardAccess(id)) !== "EDIT") return;
        socket.to(`whiteboard:${id}`).emit("whiteboard:drawio_resync", {
          whiteboardId: id,
          reason: data.reason,
        });
      }, data),
    );

    // Feature 053 US4 — typing presence (ephemeral, no persistence).
    // Server broadcasts typing state to other room members. Review R3 (spec
    // 078 T076, F3): the same draft-room ACL as draft:join gates the relay —
    // a socket that was never admitted must not type into a foreign room.
    socket.on("draft:typing", (data: { draftId: string; stageRef: string; fieldKey: string; isTyping: boolean }) => {
      if (!data?.draftId || !data?.stageRef || !data?.fieldKey) return;
      // Only a socket that draft:join admitted may type into the room. The
      // room set is the proof of admission, so no query per keystroke.
      if (!socket.rooms.has(`draft:${data.draftId}`)) return;
      // Defense in depth only: the isActive membership gate above already
      // keeps an archived user's socket from being connected in the first
      // place (archival deactivates every membership row), so this filter
      // should never actually change behavior. Kept for consistency with
      // every other user load this feature touches.
      fireAndForget(fastify.prisma.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { name: true, email: true },
      }).then((u) => {
        const name = u?.name ?? u?.email ?? null;
        socket.to(`draft:${data.draftId}`).emit("draft:typing", {
          draftId: data.draftId,
          stageRef: data.stageRef,
          fieldKey: data.fieldKey,
          isTyping: !!data.isTyping,
          by: { id: userId, name },
        });
        // Maintain server-side registry so we can clean up after a dropped socket.
        let entries = typingBySocket.get(socket.id);
        const key = `${data.draftId}|${data.stageRef}|${data.fieldKey}`;
        if (data.isTyping) {
          if (!entries) {
            entries = new Map();
            typingBySocket.set(socket.id, entries);
          }
          entries.set(key, {
            lastSeenAt: Date.now(),
            draftId: data.draftId,
            stageRef: data.stageRef,
            fieldKey: data.fieldKey,
            userId,
            name,
          });
        } else if (entries) {
          entries.delete(key);
          if (entries.size === 0) typingBySocket.delete(socket.id);
        }
      }), "socket:draft-typing-user-lookup");
    });

    // Handle disconnect
    socket.on("disconnect", () => {
      clearInterval(accessRecheck);
      socketService.unregisterSocket(userId, socket.id);
      io.to(room).emit("presence:update", { userId, view: null });
      // Emit isTyping=false for every still-active typing entry on this socket.
      const entries = typingBySocket.get(socket.id);
      if (entries) {
        for (const entry of entries.values()) {
          io.to(`draft:${entry.draftId}`).emit("draft:typing", {
            draftId: entry.draftId,
            stageRef: entry.stageRef,
            fieldKey: entry.fieldKey,
            isTyping: false,
            by: { id: entry.userId, name: entry.name },
          });
        }
        typingBySocket.delete(socket.id);
      }
      // Feature 066 — notify every board this socket had joined that its
      // presence is gone, in case it dropped without emitting whiteboard:leave.
      for (const id of joinedBoards) {
        io.to(`whiteboard:${id}`).emit("whiteboard:presence_left", { whiteboardId: id, userId });
      }
      // Feature 066 Phase 3 — release any lock this socket held, in case it
      // dropped without emitting whiteboard:lock_release/leave.
      for (const [id, l] of boardLocks) {
        if (l.holderSocketId === socket.id) {
          boardLocks.delete(id);
          io.to(`whiteboard:${id}`).emit("whiteboard:lock_state", { whiteboardId: id, holderUserId: null });
        }
      }
      // A board event still in flight (or queued) when the socket went away
      // finds no joined board and does nothing: no ghost presence, no lock
      // taken by a socket that no longer exists.
      joinedBoards.clear();
      fastify.log.info({ userId, socketId: socket.id }, "Socket disconnected");
    });
  });

  fastify.decorate("socketService", socketService);

  // Spec 079 T084, item 4: the HTTP server does not close while a socket is connected, and `onClose` runs only after
  // it has, so with people connected `fastify.close()` waited for them to leave (57.8 s on a local stack; on UAT the
  // platform killed the process at 10 s). Every socket, on either transport, is disconnected before the server stops
  // listening. The API's shutdown drains the live pages before it closes the server, so nothing is cut short here:
  // the tabs keep what was not acknowledged and join the next process. Only the transports are closed: a socket.io
  // "disconnect" from the server would tell the browser not to reconnect, and the tabs must reconnect by themselves.
  fastify.addHook("preClose", (done) => {
    taking.leaving = true;
    io.engine.close();
    done();
  });

  fastify.addHook("onClose", async () => {
    clearInterval(typingSweeper);
    clearInterval(lockSweeper);
    if (sessionSweeper) clearInterval(sessionSweeper);
    pageRooms.stop();
    projectRooms.stop();
    setBoardAccessHook(null);
    servers.delete(io);
    setRealtimeIo(null);
    io.close();
    fastify.log.info("Socket.io server closed");
  });
});
