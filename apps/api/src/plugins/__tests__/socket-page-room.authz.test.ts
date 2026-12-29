/**
 * Spec 079, task 9: the page room. A socket reads and changes a page's live
 * document only when its user could read and change that page over REST.
 *
 * Booted like socket-draft-room.authz.test.ts: the real socket plugin on a real
 * HTTP server, real socket.io-client connections, `verifyToken` mocked to hand
 * back each user's clerkId, plus the REST pages route in the same app so the
 * parity test can ask both doors the same question.
 *
 * Time is injected: the plugin gets a clock the test moves and a scheduler the
 * test calls by hand, so the 5-minute re-check never waits on a wall clock.
 *
 * A "nothing arrived" assertion never sleeps: it waits for a later event that
 * the server emits after the one under test, on the same connection, and then
 * looks at what was collected before it.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { HAS_EE_TREE } from "../../__tests__/edition-presence.js";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import { LIVE_UPDATE_MAX_BYTES, PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { Redis } from "ioredis";
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import { applyServerOp, docToBlocks, normalizeBlock, topLevelBlockIds, yDocToDoc } from "@axon/page-doc";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";
import pagesRoute from "../../routes/pages.route.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld, type UserRow } from "../../routes/__tests__/authz-harness.js";
import { grantPermission, revokePermission } from "../../services/page/page-permission.service.js";
import * as registry from "../../services/page/live/registry.js";
import { pageRoomAccess } from "../../services/page/live/access.js";
import policyEnforcementPlugin, { __resetPolicyExistsCacheForTests } from "../policy-enforcement.plugin.js";
import { extractAuthClaims } from "../auth.plugin.js";
import { deletePage, restorePage } from "../../services/page/page.service.js";
import { leaveWorkspace } from "../../services/workspace.service.js";
import workspacesRoute from "../../routes/workspaces.route.js";
import { archiveUser } from "../../services/admin/user-archival.service.js";
import { applyProviderAccountClosure } from "../../services/account/account-closure.service.js";
import { CUT_WINDOW_MS, MAX_AWARENESS_IDS_PER_SOCKET, MAX_UPDATE_BYTES, flushLiveDocuments, type PageRooms } from "../socket-page-room.js";
import { MAX_SOCKET_PACKET_BYTES } from "../socket.plugin.js";
import { FENCE_RENEW_EVERY_MS, fenceKey } from "../../services/page/live/fence.js";
import { recordViolation } from "../../services/policy/violation.service.js";

// The fenced branch cannot be reached through the stub registry (it never
// fences), so `acquireLiveDoc` is wrapped and one test makes a call answer it.
// `leaveLiveDoc` is wrapped so a test can see when a cancelled join has cleaned up.
// `applyClientUpdate` is wrapped so a test can make the registry refuse an update as too large.
vi.mock("../../services/page/live/registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/page/live/registry.js")>();
  return {
    ...actual,
    acquireLiveDoc: vi.fn(actual.acquireLiveDoc),
    leaveLiveDoc: vi.fn(actual.leaveLiveDoc),
    applyClientUpdate: vi.fn(actual.applyClientUpdate),
  };
});

// The violation writer is wrapped so a test can see what the room asks it to record (the real one still runs).
vi.mock("../../services/policy/violation.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/policy/violation.service.js")>();
  return { ...actual, recordViolation: vi.fn(actual.recordViolation) };
});

// The access question is wrapped so a test can hold one answer on a promise it controls and count the questions.
vi.mock("../../services/page/live/access.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/page/live/access.js")>();
  return { ...actual, pageRoomAccess: vi.fn(actual.pageRoomAccess) };
});
const actualAccess = await vi.importActual<typeof import("../../services/page/live/access.js")>("../../services/page/live/access.js");
const actualRegistry = await vi.importActual<typeof import("../../services/page/live/registry.js")>("../../services/page/live/registry.js");


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_page_room_suite";

const sfx = (): string => Math.random().toString(36).slice(2, 9);
/** An accepted update's answer: applied as number `n` of document `inc` (fix round 1 of phases 10-11, C1). */
const UPDATE_OK = { ok: true, inc: expect.any(String), n: expect.any(Number) };
const FIVE_MINUTES = 5 * 60 * 1000;
const MIB = 1024 * 1024;

// ─── App ─────────────────────────────────────────────────────────────────────

let restUserId: string | null = null;
/** The token claims (fva, sid) each user presents, by clerkId: at the handshake and on REST requests alike. */
const claimsByClerkId = new Map<string, { fva?: unknown; sid?: unknown }>();
/** The page rooms the plugin started; a test lowers a limit through it before its sockets connect. */
let rooms: PageRooms | null = null;
const roomsOf = (): PageRooms => {
  if (!rooms) throw new Error("page rooms not started");
  return rooms;
};
let clock = Date.now();
let sweep: (() => Promise<void> | void) | null = null;
/** One-shot timers the room asked for (the access-question timeout); tests fire them by hand. */
type TestTimer = { run: () => void; afterMs: number; cancelled: boolean };
let timers: TestTimer[] = [];
/**
 * Timers of the live documents (Task 10). The drop that follows the last leave
 * (30 s) runs at once, so "the document is forgotten" is about the last leave and
 * not about the clock; projection, state saves and fence renewals never fire here.
 */
/** When a test sets it, every live timer but the drop is held here and fired by the test (fix round 1, C1). */
let heldLiveTimers: Array<{ run: () => void; afterMs: number; cancelled: boolean }> | null = null;
/** When a test sets it, live timers run on the real clock (the save after 1 s, projections, renewals). */
let realLiveTimers = false;
const liveSchedule = (run: () => void, afterMs: number): (() => void) => {
  if (realLiveTimers) {
    const timer = setTimeout(run, afterMs);
    return () => clearTimeout(timer);
  }
  if (heldLiveTimers !== null && afterMs !== actualRegistry.DROP_AFTER_MS) {
    const timer = { run, afterMs, cancelled: false };
    heldLiveTimers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  }
  if (afterMs !== actualRegistry.DROP_AFTER_MS) return () => undefined;
  const timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
};

let app: FastifyInstance;
let redis: Redis;
let port: number;
let world: TwoWorkspaceWorld;
let pageId = "";
let blockIds: string[] = [];
const clients: ClientSocket[] = [];

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();
  claimsByClerkId.clear();
  // The handshake reads the same claims as a request: the token of a test is the person's clerkId.
  verifySessionTokenMock.mockImplementation(async (token: string) => ({
    sub: token,
    ...extractAuthClaims(claimsByClerkId.get(token) ?? {}),
  }));
  rooms = null;
    vi.mocked(pageRoomAccess).mockReset();
  vi.mocked(pageRoomAccess).mockImplementation(actualAccess.pageRoomAccess);
  vi.mocked(registry.acquireLiveDoc).mockReset();
  vi.mocked(registry.acquireLiveDoc).mockImplementation(actualRegistry.acquireLiveDoc);
  vi.mocked(registry.leaveLiveDoc).mockClear();
  vi.mocked(registry.applyClientUpdate).mockReset();
  vi.mocked(registry.applyClientUpdate).mockImplementation(actualRegistry.applyClientUpdate);
  __resetPolicyExistsCacheForTests();
  clock = Date.now();
  sweep = null;
  timers = [];
  vi.mocked(recordViolation).mockClear();

  world = await seedTwoWorkspaces();
  const page = await prisma.page.create({
    data: { workspaceId: world.a.workspace.id, title: "Live", ownerId: world.a.owner.id },
  });
  pageId = page.id;
  blockIds = [];
  for (let i = 0; i < 3; i++) {
    const row = await prisma.pageBlock.create({
      data: {
        pageId,
        type: "paragraph",
        content: { type: "paragraph", content: [{ type: "text", text: `${world.secret} ${i}` }] },
        props: {},
        position: i + 1,
        direction: "auto",
        plainText: `${world.secret} ${i}`,
        createdById: world.a.owner.id,
      },
    });
    blockIds.push(row.id);
  }

  const redisUrl = process.env["REDIS_URL"];
  if (!redisUrl) throw new Error("REDIS_URL must come from the API test global-setup");
  redis = new Redis(redisUrl);

  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.decorateRequest("authClaims", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = restUserId ? await prisma.user.findUnique({ where: { id: restUserId } }) : null;
    request.authKind = "clerk";
    // The current web client declares the page format on every request (spec 079 T106).
    request.headers[PAGE_FORMAT_HEADER] ??= PAGE_FORMAT;
    request.authClaims = extractAuthClaims(request.user ? (claimsByClerkId.get(request.user.clerkId) ?? {}) : {});
  });
  await app.register(socketPlugin, {
    pageRoom: {
      now: () => clock,
      schedule: (run: () => void, afterMs: number) => {
        const timer: TestTimer = { run, afterMs, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      onReady: (started: PageRooms) => {
        rooms = started;
      },
      liveSchedule,
      // the room's clock jumps by minutes and renewals never fire here: the documents' lease stays on real time
      liveNow: () => Date.now(),
      scheduleEvery: (fn: () => Promise<void> | void) => {
        sweep = fn;
        return () => {
          sweep = null;
        };
      },
    },
  });
  // As the real server registers it: SSO / two-factor policy runs before every route.
  await app.register(policyEnforcementPlugin);
  await app.register(pagesRoute);
  await app.register(workspacesRoute);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
});

afterEach(async () => {
  heldLiveTimers = null;
  realLiveTimers = false;
  for (const c of clients.splice(0)) c.disconnect();
  await app.close();
  await redis.quit();
  restUserId = null;
});

afterAll(() => {
  vi.restoreAllMocks();
});

// ─── Client helpers ──────────────────────────────────────────────────────────

function connect(user: { clerkId: string }, workspaceId: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: user.clerkId },
      query: { workspaceId },
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
    });
    clients.push(client);
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve(client);
      else reject(new Error("expected socket to connect and stay connected"));
    };
    const timer = setTimeout(() => settle(client.connected === true), 800);
    client.on("disconnect", () => settle(false));
    client.on("connect_error", () => settle(false));
  });
}

type Ack = Record<string, unknown>;

function request(client: ClientSocket, event: string, payload: unknown): Promise<Ack> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack timed out`)), 5000);
    client.emit(event, payload, (ack: Ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

type JoinAck = { ok: true; canEdit: boolean; epoch: string; version: number; state: Uint8Array };

async function joinOk(client: ClientSocket, id = pageId): Promise<JoinAck> {
  const ack = await request(client, "page:join", { pageId: id });
  expect(ack["ok"], `join refused: ${JSON.stringify(ack)}`).toBe(true);
  return ack as unknown as JoinAck;
}

/** Everything a client receives for one event name, in order. */
function collect<T>(client: ClientSocket, event: string): T[] {
  const seen: T[] = [];
  client.on(event, (payload: T) => seen.push(payload));
  return seen;
}

async function waitFor(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function onceEvent<T>(client: ClientSocket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} event arrived`)), 5000);
    client.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

/** A client-side copy of the document from a join ack. */
function docFrom(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

/** The update that adds one paragraph at the top of the client's copy. */
function typeParagraph(doc: Y.Doc, text: string): Uint8Array {
  let captured: Uint8Array | null = null;
  const listener = (update: Uint8Array): void => {
    captured = update;
  };
  doc.on("update", listener);
  const block = normalizeBlock({ id: `typed-${sfx()}`, type: "paragraph", content: text, props: {} });
  const result = applyServerOp(doc, { op: "insert", index: 0, block }, "test-client");
  doc.off("update", listener);
  if (!result.ok || captured === null) throw new Error("could not build a client update");
  return captured;
}

const sendUpdate = (client: ClientSocket, epoch: string, update: unknown, id: unknown = pageId): Promise<Ack> =>
  request(client, "page:update", { pageId: id, epoch, update });

function liveBlockIds(): (string | null)[] {
  const live = registry.getLiveDoc(pageId);
  if (!live) throw new Error("no live document");
  return topLevelBlockIds(live.ydoc);
}

/** Gives `user` an explicit page grant. */
async function grant(user: UserRow, level: string): Promise<string> {
  const result = await grantPermission(prisma, {
    pageId,
    subjectType: "user",
    subjectId: user.id,
    level,
    grantedById: world.a.owner.id,
  });
  if (!("data" in result)) throw new Error("grant failed");
  return result.data.id;
}

// ─── Join ────────────────────────────────────────────────────────────────────

describe("page:join", () => {
  it("answers canEdit, epoch, version and a state that decodes to the page's blocks", async () => {
    const owner = await connect(world.a.owner, world.a.workspace.id);
    const ack = await joinOk(owner);
    expect(ack.canEdit).toBe(true);
    expect(typeof ack.epoch).toBe("string");
    expect(ack.epoch.length).toBeGreaterThan(0);
    const page = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
    expect(ack.version).toBe(page.contentVersion);
    const blocks = docToBlocks(yDocToDoc(docFrom(ack.state)));
    expect(blocks.map((b) => b.id)).toEqual(blockIds);
  });

  it("admits a viewer with canEdit false", async () => {
    const viewer = await connect(world.a.member, world.a.workspace.id);
    expect((await joinOk(viewer)).canEdit).toBe(false);
  });

  it("refuses a missing page, a deleted page, a page in another workspace and a user who lost access with the same bare ack and no event", async () => {
    const deleted = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: "Gone", ownerId: world.a.owner.id, deletedAt: new Date() },
    });

    // 1. another workspace: B's owner, connected for B, asks for A's page.
    const stranger = await connect(world.b.owner, world.b.workspace.id);
    // 2. a member of A connected for A, who is then archived (what archiveUser leaves behind).
    const archived = await connect(world.a.member, world.a.workspace.id);
    await prisma.workspaceMember.updateMany({ where: { userId: world.a.member.id }, data: { isActive: false } });
    // 3 and 4. missing and deleted pages, asked by someone who may otherwise join.
    const owner = await connect(world.a.owner, world.a.workspace.id);

    const events: string[] = [];
    for (const c of [stranger, archived, owner]) c.onAny((name: string) => events.push(name));

    const acks = [
      await request(stranger, "page:join", { pageId }),
      await request(archived, "page:join", { pageId }),
      await request(owner, "page:join", { pageId: "no-such-page" }),
      await request(owner, "page:join", { pageId: deleted.id }),
    ];
    const bodies = acks.map((a) => JSON.stringify(a));
    expect(bodies).toEqual(Array(4).fill('{"ok":false}'));
    expect(events).toEqual([]);
    expect(registry.getLiveDoc(pageId)).toBeUndefined();
  });

  it("a member of both workspaces, connected for B, cannot join A's page; connected for A it can", async () => {
    const both = await prisma.user.create({
      data: { clerkId: `both_${sfx()}`, email: `both-${sfx()}@local`, name: "Both" },
    });
    const memberRole = await prisma.workspaceRole.findUniqueOrThrow({
      where: { workspaceId_name: { workspaceId: world.a.workspace.id, name: "Member" } },
    });
    const ownerRole = await prisma.workspaceRole.findUniqueOrThrow({
      where: { workspaceId_name: { workspaceId: world.b.workspace.id, name: "Owner" } },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: world.a.workspace.id, userId: both.id, role: "MEMBER", isActive: true, roleId: memberRole.id },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: world.b.workspace.id, userId: both.id, role: "OWNER", isActive: true, roleId: ownerRole.id },
    });

    const forB = await connect(both, world.b.workspace.id);
    expect(await request(forB, "page:join", { pageId })).toEqual({ ok: false });
    const forA = await connect(both, world.a.workspace.id);
    expect((await joinOk(forA)).canEdit).toBe(false); // CONTROL: the same user is admitted through A
  });

  it("does not admit an archived user: the socket is refused at connect, so there is nothing to join with", async () => {
    await prisma.workspaceMember.updateMany({ where: { userId: world.a.member.id }, data: { isActive: false } });
    await expect(connect(world.a.member, world.a.workspace.id)).rejects.toThrow();
  });

  it("answers {ok:false, retry:true} when another process holds the document", async () => {
    vi.mocked(registry.acquireLiveDoc).mockResolvedValueOnce({ fenced: true });
    const owner = await connect(world.a.owner, world.a.workspace.id);
    const ack = await request(owner, "page:join", { pageId });
    expect(ack).toEqual({ ok: false, retry: true });
    // Not in the room: nothing is relayed to it, and it may not update.
    const refused = await sendUpdate(owner, "whatever", new Uint8Array([0, 0]));
    expect(refused).toEqual({ ok: false, reason: "forbidden" });
    // The next attempt joins normally.
    expect((await joinOk(owner)).canEdit).toBe(true);
  });

  it("answers invalid for a payload that is not {pageId: string}", async () => {
    const owner = await connect(world.a.owner, world.a.workspace.id);
    for (const bad of [undefined, null, 5, "x", {}, { pageId: 7 }, { pageId: "" }, { pageId: "p".repeat(500) }]) {
      expect(await request(owner, "page:join", bad), JSON.stringify(bad)).toEqual({ ok: false, reason: "invalid" });
    }
    expect((await joinOk(owner)).canEdit).toBe(true);
  });
});

// ─── Update, relay, presence ─────────────────────────────────────────────────

describe("page:update", () => {
  it("applies an editor's update, relays it to the others and does not echo it to the sender", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const editorJoin = await joinOk(editor);
    await joinOk(viewer);

    const echoed = collect<{ pageId: string; update: Uint8Array }>(editor, "page:update");
    const relayed = collect<{ pageId: string; update: Uint8Array }>(viewer, "page:update");

    const update = typeParagraph(docFrom(editorJoin.state), "hello");
    expect(await sendUpdate(editor, editorJoin.epoch, update)).toEqual(UPDATE_OK);

    await waitFor(() => relayed.length === 1, "the relay");
    expect(relayed[0]?.pageId).toBe(pageId);
    expect(Buffer.from(relayed[0]!.update).equals(Buffer.from(update))).toBe(true);
    expect(echoed).toEqual([]);
    expect(liveBlockIds()).toHaveLength(blockIds.length + 1);
  });

  it("refuses a viewer's update: forbidden, not applied, not relayed", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const other = await connect(world.a.limited, world.a.workspace.id);
    const editorJoin = await joinOk(editor);
    const viewerJoin = await joinOk(viewer);
    await joinOk(other);
    expect(viewerJoin.canEdit).toBe(false);

    const seenByOther = collect<unknown>(other, "page:update");
    const seenByEditor = collect<unknown>(editor, "page:update");

    const update = typeParagraph(docFrom(viewerJoin.state), "sneaky");
    expect(await sendUpdate(viewer, viewerJoin.epoch, update)).toEqual({ ok: false, reason: "forbidden" });
    expect(liveBlockIds()).toEqual(blockIds);

    // Later events on the same connections: the editor's own accepted update.
    const good = typeParagraph(docFrom(editorJoin.state), "fine");
    expect(await sendUpdate(editor, editorJoin.epoch, good)).toEqual(UPDATE_OK);
    await waitFor(() => seenByOther.length >= 1, "the editor's relay");
    expect(seenByOther).toHaveLength(1);
    expect(seenByEditor).toEqual([]);
  });

  it("refuses an update from a socket that has not joined that page", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joiner = await connect(world.a.limited, world.a.workspace.id);
    const joined = await joinOk(joiner);
    const update = typeParagraph(docFrom(joined.state), "no join");
    expect(await sendUpdate(editor, joined.epoch, update)).toEqual({ ok: false, reason: "forbidden" });
    expect(liveBlockIds()).toEqual(blockIds);
  });

  it("refuses an update for a page this socket did not join even though it joined another", async () => {
    const second = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: "Second", ownerId: world.a.owner.id },
    });
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(editor);
    const update = typeParagraph(docFrom(joined.state), "wrong page");
    expect(await sendUpdate(editor, joined.epoch, update, second.id)).toEqual({ ok: false, reason: "forbidden" });
  });

  it("refuses an update made against another epoch", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(editor);
    const update = typeParagraph(docFrom(joined.state), "stale");
    expect(await sendUpdate(editor, "an-older-epoch", update)).toEqual({ ok: false, reason: "epoch" });
    expect(liveBlockIds()).toEqual(blockIds);
  });

  it("refuses an update over 1 MiB as too_large, applies and relays nothing", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const joined = await joinOk(editor);
    await joinOk(viewer);
    const relayed = collect<unknown>(viewer, "page:update");

    // 1.1 MiB: over the limit, and over socket.io's own default buffer of 1e6 bytes.
    expect(await sendUpdate(editor, joined.epoch, Buffer.alloc(Math.floor(1.1 * MIB), 1))).toEqual({
      ok: false,
      reason: "too_large",
    });
    // The limit is exact: one byte over is too large, 1 MiB itself is read as an update (and is not one).
    expect(await sendUpdate(editor, joined.epoch, Buffer.alloc(MIB + 1, 1))).toEqual({ ok: false, reason: "too_large" });
    expect(await sendUpdate(editor, joined.epoch, Buffer.alloc(MIB, 255))).toEqual({ ok: false, reason: "invalid" });

    const good = typeParagraph(docFrom(joined.state), "after");
    expect(await sendUpdate(editor, joined.epoch, good)).toEqual(UPDATE_OK);
    await waitFor(() => relayed.length >= 1, "the accepted relay");
    expect(relayed).toHaveLength(1);
    expect(liveBlockIds()).toHaveLength(blockIds.length + 1);
  });

  it("answers too_large when the live document refuses an update for its size ceiling, and relays nothing", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const joined = await joinOk(editor);
    await joinOk(viewer);
    const relayed = collect<unknown>(viewer, "page:update");
    vi.mocked(registry.applyClientUpdate).mockRejectedValueOnce(new registry.LiveDocTooLargeError());

    const update = typeParagraph(docFrom(joined.state), "past the ceiling");
    expect(await sendUpdate(editor, joined.epoch, update)).toEqual({ ok: false, reason: "too_large" });
    expect(liveBlockIds()).toEqual(blockIds);

    const good = typeParagraph(docFrom(joined.state), "after");
    expect(await sendUpdate(editor, joined.epoch, good)).toEqual(UPDATE_OK);
    await waitFor(() => relayed.length >= 1, "the accepted relay");
    expect(relayed).toHaveLength(1);
  });

  it("answers epoch when the document stopped being held here as the update arrived (its fence lease ran out)", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const joined = await joinOk(editor);
    await joinOk(viewer);
    const relayed = collect<unknown>(viewer, "page:update");
    vi.mocked(registry.applyClientUpdate).mockRejectedValueOnce(new registry.LiveDocNotHeldError());

    const update = typeParagraph(docFrom(joined.state), "too late");
    expect(await sendUpdate(editor, joined.epoch, update)).toEqual({ ok: false, reason: "epoch" });
    expect(relayed).toHaveLength(0);
  });

  it("answers invalid for malformed payloads and bytes Yjs refuses, and keeps serving", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(editor);
    const good = typeParagraph(docFrom(joined.state), "survivor");

    const invalid = { ok: false, reason: "invalid" };
    expect(await request(editor, "page:update", undefined)).toEqual(invalid);
    expect(await request(editor, "page:update", "text")).toEqual(invalid);
    expect(await request(editor, "page:update", { epoch: joined.epoch, update: good })).toEqual(invalid); // no pageId
    expect(await request(editor, "page:update", { pageId: "", epoch: joined.epoch, update: good })).toEqual(invalid);
    expect(await request(editor, "page:update", { pageId, epoch: 5, update: good })).toEqual(invalid);
    expect(await request(editor, "page:update", { pageId, update: good })).toEqual(invalid); // no epoch
    expect(await sendUpdate(editor, joined.epoch, "not bytes")).toEqual(invalid);
    expect(await sendUpdate(editor, joined.epoch, { bytes: [1, 2, 3] })).toEqual(invalid);
    expect(await sendUpdate(editor, joined.epoch, Buffer.from([255, 255, 255, 255, 255, 255, 255]))).toEqual(invalid);
    expect(liveBlockIds()).toEqual(blockIds);

    // No ack function at all: tolerated, and the connection still works.
    editor.emit("page:update", { pageId, epoch: joined.epoch, update: "x" });
    editor.emit("page:update", 12, "not a function");
    expect(await sendUpdate(editor, joined.epoch, good)).toEqual(UPDATE_OK);
    expect(liveBlockIds()).toHaveLength(blockIds.length + 1);
  });
});

describe("page:awareness", () => {
  it("relays a viewer's awareness to the room without echoing it, and never relays an update from the viewer", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(viewer);
    const toEditor = collect<{ pageId: string; update: Uint8Array }>(editor, "page:awareness");
    const toViewer = collect<unknown>(viewer, "page:awareness");

    viewer.emit("page:awareness", { pageId, update: awarenessAt(blockIds[0]!) });
    await waitFor(() => toEditor.length === 1, "awareness relay");
    expect(toEditor[0]?.pageId).toBe(pageId);
    expect(statesOf(toEditor)[0]?.["at"]).toBe(blockIds[0]);
    expect(toViewer).toEqual([]);
  });

  it("drops awareness over 64 KiB, from a socket that has not joined, and malformed", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const outsider = await connect(world.a.limited, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(viewer);
    const toEditor = collect<{ update: Uint8Array }>(editor, "page:awareness");

    viewer.emit("page:awareness", { pageId, update: Buffer.alloc(64 * 1024 + 1, 7) });
    outsider.emit("page:awareness", { pageId, update: Buffer.from([9]) });
    viewer.emit("page:awareness", { pageId });
    viewer.emit("page:awareness", "junk");
    viewer.emit("page:awareness", { pageId, update: "text" });
    // Bytes that cannot be read are not relayed (T104): a receiver would apply what it read before the error.
    viewer.emit("page:awareness", { pageId, update: Buffer.alloc(1024, 3) });
    // The exact limit passes, and being sent after the others on the same connection it orders them.
    const exact = awarenessOfSize(64 * 1024);
    expect(exact.byteLength).toBe(64 * 1024);
    viewer.emit("page:awareness", { pageId, update: exact });
    await waitFor(() => toEditor.length >= 1, "the one awareness that is allowed");
    expect(toEditor).toHaveLength(1);
    expect(statesOf(toEditor)[0]?.["pad"]).toEqual(expect.any(String));
  });

  it("T104: every state it relays carries the socket's own user id and name, whatever the browser wrote; the colour stays", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(viewer);
    const toEditor = collect<{ pageId: string; update: Uint8Array }>(editor, "page:awareness");

    viewer.emit("page:awareness", { pageId, update: awarenessAs({ id: world.a.owner.id, name: "The Owner", color: "#123456", admin: true }, blockIds[1]!) });
    await waitFor(() => toEditor.length === 1, "the relay");
    const [state] = statesOf(toEditor);
    expect(state?.["user"]).toEqual({ id: world.a.member.id, name: world.a.member.name, color: "#123456" });
    expect(state?.["at"]).toBe(blockIds[1]);

    // No user at all, or a user that is not an object: the room's user all the same; a colour that is no short string is dropped.
    viewer.emit("page:awareness", { pageId, update: awarenessAs("nobody", null) });
    viewer.emit("page:awareness", { pageId, update: awarenessAs({ name: "x", color: "#".repeat(500) }, null) });
    await waitFor(() => toEditor.length === 3, "two more relays");
    for (const relayed of statesOf(toEditor).slice(1)) expect(relayed["user"]).toEqual({ id: world.a.member.id, name: world.a.member.name });
  });

  it("T104: a person without a name is shown without their address (spec 088)", async () => {
    await prisma.user.update({ where: { id: world.a.member.id }, data: { name: null } });
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(viewer);
    const toEditor = collect<{ pageId: string; update: Uint8Array }>(editor, "page:awareness");
    viewer.emit("page:awareness", { pageId, update: awarenessAs({ id: "x", name: "Mallory" }, null) });
    await waitFor(() => toEditor.length === 1, "the relay");
    expect(statesOf(toEditor)[0]?.["user"]).toEqual({ id: world.a.member.id, name: "Someone" });
  });

  for (const how of ["disconnects", "leaves the page", "loses access to the page"] as const) {
    it(`T104: a socket that ${how}: its cursor leaves the others' screens at once, and comes back at a higher clock`, async () => {
      const editor = await connect(world.a.owner, world.a.workspace.id);
      const viewer = await connect(world.a.member, world.a.workspace.id);
      await joinOk(editor);
      await joinOk(viewer);
      const seen = receiver(editor);
      const doc = new Y.Doc();
      const sender = new Awareness(doc);
      sender.setLocalState({ user: { id: "u", name: "n", color: "#7C6FF7" }, at: blockIds[0] });
      viewer.emit("page:awareness", { pageId, update: encodeAwarenessUpdate(sender, [doc.clientID]) });
      await waitFor(() => seen.awareness.getStates().has(doc.clientID), "the viewer's cursor on the editor's screen");

      if (how === "disconnects") viewer.disconnect();
      else if (how === "leaves the page") viewer.emit("page:leave", { pageId });
      else await prisma.workspaceMember.updateMany({ where: { userId: world.a.member.id }, data: { isActive: false } }).then(() => grant(world.a.limited, "view"));
      // At once: long before the protocol's own 30 s timeout.
      await waitFor(() => !seen.awareness.getStates().has(doc.clientID), "the cursor to go");
      expect(registry.socketsAt(pageId, blockIds[0]!)).toEqual([]);

      if (how === "leaves the page") {
        // The same client joins again and speaks at a higher clock: it is shown again.
        await joinOk(viewer);
        sender.setLocalState(sender.getLocalState());
        viewer.emit("page:awareness", { pageId, update: encodeAwarenessUpdate(sender, [doc.clientID]) });
        await waitFor(() => seen.awareness.getStates().has(doc.clientID), "the cursor back");
      }
      seen.close();
      sender.destroy();
      doc.destroy();
    });
  }

  it("T104: the removal names only the clients the leaving socket spoke for, at the clock it was last relayed", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const other = await connect(world.a.limited, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(viewer);
    await joinOk(other);
    const seen = receiver(editor);
    viewer.emit("page:awareness", { pageId, update: awarenessAt(blockIds[0]!) });
    other.emit("page:awareness", { pageId, update: awarenessAt(blockIds[1]!) });
    const others = () => [...seen.awareness.getStates()].filter(([id]) => id !== seen.awareness.clientID).map(([, state]) => state);
    await waitFor(() => others().length === 2, "both cursors on the editor's screen");
    viewer.disconnect();
    await waitFor(() => others().length === 1, "the viewer's cursor to go");
    expect(others().map((state) => (state["user"] as { id: string }).id)).toEqual([world.a.limited.id]);
    seen.close();
  });
});

describe("page:awareness: a client id belongs to the socket that first speaks for it (batch B fix round 1, item 3)", () => {
  /** An awareness of its own for a given client id, as a tab holds it. */
  function tab(clientId: number) {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    const awareness = new Awareness(doc);
    return {
      awareness,
      say: (state: Record<string, unknown> | null) => {
        awareness.setLocalState(state);
        return encodeAwarenessUpdate(awareness, [clientId]);
      },
      close: () => {
        awareness.destroy();
        doc.destroy();
      },
    };
  }
  const VICTIM = 424242;

  async function room3() {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const victim = await connect(world.a.member, world.a.workspace.id);
    const attacker = await connect(world.a.limited, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(victim);
    await joinOk(attacker);
    const seen = receiver(editor);
    const victimTab = tab(VICTIM);
    victim.emit("page:awareness", { pageId, update: victimTab.say({ user: { color: "#111111" }, at: blockIds[0] }) });
    await waitFor(() => seen.awareness.getStates().has(VICTIM), "the victim's cursor");
    return { editor, victim, attacker, seen, victimTab };
  }

  it("another socket cannot move someone's cursor under their client id; their own next move still shows", async () => {
    const { victim, attacker, seen, victimTab } = await room3();
    const forged = tab(VICTIM);
    forged.awareness.setLocalState({ x: 1 });
    forged.awareness.setLocalState({ x: 2 });
    attacker.emit("page:awareness", { pageId, update: forged.say({ user: {}, at: blockIds[2] }) });
    // Ordered behind it on the attacker's own connection: a relay of a client the attacker holds.
    const mine = tab(777);
    attacker.emit("page:awareness", { pageId, update: mine.say({ at: null }) });
    await waitFor(() => seen.awareness.getStates().has(777), "the attacker's own cursor");
    expect(seen.awareness.getStates().get(VICTIM)?.["at"]).toBe(blockIds[0]);
    expect(seen.awareness.getStates().get(VICTIM)?.["user"]).toMatchObject({ id: world.a.member.id });
    expect(registry.socketsAt(pageId, blockIds[2]!)).toEqual([]);
    victim.emit("page:awareness", { pageId, update: victimTab.say({ at: blockIds[1] }) });
    await waitFor(() => seen.awareness.getStates().get(VICTIM)?.["at"] === blockIds[1], "the victim's own move");
    for (const t of [forged, mine, victimTab]) t.close();
    seen.close();
  });

  it("another socket cannot remove someone's cursor with a null state; the victim's leave still removes it", async () => {
    const { victim, attacker, seen, victimTab } = await room3();
    const forged = tab(VICTIM);
    for (let i = 0; i < 5; i++) forged.awareness.setLocalState({ i });
    attacker.emit("page:awareness", { pageId, update: forged.say(null) });
    const mine = tab(778);
    attacker.emit("page:awareness", { pageId, update: mine.say({ at: null }) });
    await waitFor(() => seen.awareness.getStates().has(778), "the attacker's own cursor");
    expect(seen.awareness.getStates().has(VICTIM)).toBe(true);

    victim.emit("page:leave", { pageId });
    await waitFor(() => !seen.awareness.getStates().has(VICTIM), "the victim's cursor to go with the victim");
    for (const t of [forged, mine, victimTab]) t.close();
    seen.close();
  });

  it("an update naming several clients is dropped, and so the ids a socket holds stay few", async () => {
    const { attacker, seen } = await room3();
    const many = tab(1000);
    many.awareness.setLocalState({ at: null });
    for (let id = 1001; id < 1200; id++) {
      many.awareness.states.set(id, { at: null });
      many.awareness.meta.set(id, { clock: 1, lastUpdated: Date.now() });
    }
    const ids = Array.from({ length: 200 }, (_, i) => 1000 + i);
    attacker.emit("page:awareness", { pageId, update: encodeAwarenessUpdate(many.awareness, ids) });
    const mine = tab(779);
    attacker.emit("page:awareness", { pageId, update: mine.say({ at: null }) });
    await waitFor(() => seen.awareness.getStates().has(779), "the attacker's own cursor");
    expect(seen.awareness.getStates().has(1000)).toBe(false);
    expect(seen.awareness.getStates().has(1100)).toBe(false);
    // One socket holds at most a few ids on a page: the oldest goes from the others' screens.
    for (let id = 2000; id < 2010; id++) attacker.emit("page:awareness", { pageId, update: tab(id).say({ at: null }) });
    await waitFor(() => seen.awareness.getStates().has(2009), "the last of them");
    const held = [...(roomsOf().speakers.get(pageId)?.values() ?? [])].filter((s) => s.socketId === attacker.id);
    expect(held).toHaveLength(MAX_AWARENESS_IDS_PER_SOCKET);
    expect([...seen.awareness.getStates().keys()].filter((id) => id >= 2000 && id < 2010)).toHaveLength(MAX_AWARENESS_IDS_PER_SOCKET);
    many.close();
    mine.close();
    seen.close();
  });

  it("a tab that reconnects on a new socket speaks for its client id again once the old socket is gone", async () => {
    const { victim, seen, victimTab } = await room3();
    victim.disconnect();
    await waitFor(() => !seen.awareness.getStates().has(VICTIM), "the old socket's cursor to go");
    const again = await connect(world.a.member, world.a.workspace.id);
    await joinOk(again);
    // The web provider sets its state again after a join: a higher clock.
    again.emit("page:awareness", { pageId, update: victimTab.say({ at: blockIds[2] }) });
    await waitFor(() => seen.awareness.getStates().get(VICTIM)?.["at"] === blockIds[2], "the cursor back on the new socket");
    victimTab.close();
    seen.close();
  });
});

/** The states of the awareness updates a client received, in order. */
function statesOf(received: Array<{ update: Uint8Array }>): Array<Record<string, unknown>> {
  return received.flatMap(({ update }) => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    applyAwarenessUpdate(awareness, update, null);
    const states = [...awareness.getStates()].filter(([id]) => id !== doc.clientID).map(([, state]) => state);
    awareness.destroy();
    doc.destroy();
    return states;
  });
}

/** An awareness of the client's own that applies every `page:awareness` it receives, as the browser does. */
function receiver(client: ClientSocket): { awareness: Awareness; close: () => void } {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const listener = (payload: { update: Uint8Array }) => applyAwarenessUpdate(awareness, new Uint8Array(payload.update), "remote");
  client.on("page:awareness", listener);
  return {
    awareness,
    close: () => {
      client.off("page:awareness", listener);
      awareness.destroy();
      doc.destroy();
    },
  };
}

/** An awareness update whose state names `user` as given. */
function awarenessAs(user: unknown, at: string | null): Uint8Array {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.setLocalState({ user, at });
  const update = encodeAwarenessUpdate(awareness, [doc.clientID]);
  awareness.destroy();
  doc.destroy();
  return update;
}

/** A readable awareness update of exactly `bytes` bytes. */
function awarenessOfSize(bytes: number): Uint8Array {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  let pad = 0;
  for (let i = 0; i < 4; i++) {
    awareness.setLocalState({ user: { id: "u", name: "n" }, at: null, pad: "x".repeat(pad) });
    pad += bytes - encodeAwarenessUpdate(awareness, [doc.clientID]).byteLength;
  }
  const update = encodeAwarenessUpdate(awareness, [doc.clientID]);
  awareness.destroy();
  doc.destroy();
  return update;
}

/** An awareness update as the browser sends it: `{ user, at }`. */
function awarenessAt(at: string | null): Uint8Array {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.setLocalState({ user: { id: "u", name: "Someone", color: "#7C6FF7" }, at });
  const update = encodeAwarenessUpdate(awareness, [doc.clientID]);
  awareness.destroy();
  doc.destroy();
  return update;
}

describe("page:notice (T015)", () => {
  it("a server write to the block a socket's cursor is in tells that socket, by name, and no one else", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(viewer);
    const toEditor = collect<unknown>(editor, "page:awareness");
    const editorNotices = collect<unknown>(editor, "page:notice");
    const viewerNotices = collect<unknown>(viewer, "page:notice");
    viewer.emit("page:awareness", { pageId, update: awarenessAt(blockIds[1]!) });
    await waitFor(() => toEditor.length === 1, "the awareness relay");
    expect(registry.socketsAt(pageId, blockIds[1]!)).toEqual([viewer.id]);

    restUserId = world.a.owner.id;
    const res = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[1]}`, payload: { content: "rewritten" } });
    expect(res.statusCode, res.body).toBe(200);

    await waitFor(() => viewerNotices.length === 1, "the notice");
    expect(viewerNotices).toEqual([{ pageId, blockId: blockIds[1], kind: "replaced", actorName: world.a.owner.name }]);
    expect(editorNotices).toEqual([]);
  });

  it("an undecodable awareness update is not relayed and records no cursor; a leave forgets the cursor", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(editor);
    await joinOk(viewer);
    const toEditor = collect<unknown>(editor, "page:awareness");
    viewer.emit("page:awareness", { pageId, update: Buffer.from([1, 2, 3, 4]) });
    // Sent after it on the same connection, this one orders it: the undecodable one was dropped.
    viewer.emit("page:awareness", { pageId, update: awarenessAt(blockIds[1]!) });
    await waitFor(() => toEditor.length === 1, "the first relay");
    expect(registry.socketsAt(pageId, blockIds[0]!)).toEqual([]);

    viewer.emit("page:awareness", { pageId, update: awarenessAt(blockIds[0]!) });
    await waitFor(() => toEditor.length === 2, "the second relay");
    expect(registry.socketsAt(pageId, blockIds[0]!)).toEqual([viewer.id]);
    viewer.emit("page:awareness", { pageId, update: awarenessAt(null) });
    await waitFor(() => toEditor.length === 3, "the third relay");
    expect(registry.socketsAt(pageId, blockIds[0]!)).toEqual([]);

    viewer.emit("page:awareness", { pageId, update: awarenessAt(blockIds[0]!) });
    await waitFor(() => toEditor.length === 4, "the fourth relay");
    viewer.emit("page:leave", { pageId });
    await waitFor(() => registry.getLiveDoc(pageId)?.sockets.size === 1, "the leave");
    expect(registry.socketsAt(pageId, blockIds[0]!)).toEqual([]);
  });

  it("the room hands block writers its live deps while it runs, and takes them back when it stops", async () => {
    expect(registry.currentLiveDeps()).toBe(roomsOf().deps);
    roomsOf().stop();
    expect(registry.currentLiveDeps()).toBeNull();
  });
});

// ─── Durable before "Saved" (fix round 1 of phases 10-11, C1) ────────────────

/** The part of the web's PageLiveProvider this test drives (the real class, loaded from apps/web at run time). */
type LiveProviderLike = {
  doc: Y.Doc;
  connect(): Promise<unknown>;
  getState(): { save: string; phase: string; unconfirmed: boolean };
  hasUnconfirmedChanges(): boolean;
  destroy(): void;
};
type LiveProviderClass = new (socket: ClientSocket, pageId: string, user: { id: string; name: string; color: string }) => LiveProviderLike;

/** Fires the held live timers that are due (save, projection), and what they start, until none is left. */
async function fireHeldLiveTimers(): Promise<void> {
  for (let round = 0; round < 10 && heldLiveTimers; round++) {
    const due = heldLiveTimers.splice(0).filter((t) => !t.cancelled && t.afterMs !== FENCE_RENEW_EVERY_MS);
    if (due.length === 0) break;
    for (const t of due) t.run();
    await actualRegistry.whenLiveWorkSettled();
  }
}

describe("durable before Saved (fix round 1, C1)", () => {
  it("with the real provider and registry: U1 acknowledged then lost to a kill is sent again on the re-join; U1 and U2 are stored and nothing is pending", async () => {
    heldLiveTimers = [];
    const webFile = new URL("../../../../web/src/components/pages/doc/PageLiveProvider.ts", import.meta.url).pathname;
    const { PageLiveProvider } = (await import(/* @vite-ignore */ webFile)) as { PageLiveProvider: LiveProviderClass };
    const client = await connect(world.a.owner, world.a.workspace.id);
    const provider = new PageLiveProvider(client, pageId, { id: world.a.owner.id, name: "Owner", color: "#7C6FF7" });
    await provider.connect();
    const typeAtEnd = (text: string) => {
      const first = provider.doc.getXmlFragment("default").get(0) as Y.XmlElement;
      const t = first.get(0) as Y.XmlText;
      provider.doc.transact(() => t.insert(t.length, text));
    };
    const serverText = () => registry.getLiveDoc(pageId)?.ydoc.getXmlFragment("default").toString() ?? "";

    // U0, acknowledged and saved: "Saved".
    typeAtEnd(" U0");
    await waitFor(() => serverText().includes("U0"), "U0 on the server");
    await new Promise((r) => setTimeout(r, 50)); // the acknowledgement arrives
    expect(provider.getState().save).toBe("saving"); // acknowledged in memory is not stored
    await fireHeldLiveTimers();
    await waitFor(() => provider.getState().save === "saved", "U0 saved");

    // U1, acknowledged, not saved: the process is killed (its memory gone, nothing projected or saved).
    typeAtEnd(" U1");
    await waitFor(() => serverText().includes("U1"), "U1 on the server");
    await new Promise((r) => setTimeout(r, 50));
    expect(provider.getState().save).toBe("saving");
    const epochBefore = registry.getLiveDoc(pageId)?.epoch;
    heldLiveTimers = [];
    actualRegistry.__resetLiveRegistryForTests();
    registry.setLiveDeps(roomsOf().deps);
    expect(provider.hasUnconfirmedChanges()).toBe(true);

    // The tab re-joins the next process: the saved state (U0), the same epoch.
    client.disconnect();
    client.connect();
    await waitFor(() => client.connected && registry.getLiveDoc(pageId) !== undefined, "the re-join");
    await waitFor(() => serverText().includes("U1"), "U1 sent again");
    expect(registry.getLiveDoc(pageId)?.epoch).toBe(epochBefore);

    // U2 after the restart; then the save and the projection run.
    typeAtEnd(" U2");
    await waitFor(() => serverText().includes("U2"), "U2 on the server");
    await fireHeldLiveTimers();
    const live = registry.getLiveDoc(pageId);
    if (!live) throw new Error("no live document");
    await actualRegistry.projectNow(roomsOf().deps, live);
    await fireHeldLiveTimers();
    await waitFor(() => provider.getState().save === "saved", "U2 saved");

    const state = await prisma.pageCollabState.findUniqueOrThrow({ where: { pageId } });
    const stored = new Y.Doc();
    Y.applyUpdate(stored, new Uint8Array(state.state));
    expect(stored.store.pendingStructs).toBeNull();
    expect(stored.getXmlFragment("default").toString()).toContain("U0 U1 U2");
    const first = await prisma.pageBlock.findUniqueOrThrow({ where: { id: blockIds[0]! } });
    expect(first.plainText).toContain("U0 U1 U2");
    expect(provider.hasUnconfirmedChanges()).toBe(false);
    provider.destroy();
  });
});

describe("durable before Saved: timing with a healthy database (fix round 1, C1)", () => {
  it("measures the time from the last keystroke to Saved, and continuous typing does not starve the save", async () => {
    realLiveTimers = true;
    const webFile = new URL("../../../../web/src/components/pages/doc/PageLiveProvider.ts", import.meta.url).pathname;
    const { PageLiveProvider } = (await import(/* @vite-ignore */ webFile)) as { PageLiveProvider: LiveProviderClass };
    const client = await connect(world.a.owner, world.a.workspace.id);
    const saves: number[] = [];
    client.on("page:saved", () => saves.push(Date.now()));
    const provider = new PageLiveProvider(client, pageId, { id: world.a.owner.id, name: "Owner", color: "#7C6FF7" });
    await provider.connect();
    const t = (provider.doc.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const type = (text: string): void => provider.doc.transact(() => t.insert(t.length, text));
    const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    // What this test may wait on is the server's timers and the database, on a machine that can be busy (fix round 5):
    // nothing below asserts that a timer fired on time. "Saved" is bounded well above the state save's 1 s and below
    // the next things that could bring it (the forced projection at 10 s, the drop at 30 s), so it still says that
    // Saved comes from the ordinary state save, within seconds.
    const SAVED_WITHIN_MS = 8_000;
    expect(SAVED_WITHIN_MS).toBeLessThan(actualRegistry.PROJECT_FORCE_MS);
    /** Waits for Saved, longer than the bound so a slow run reports its time and not a timeout; answers the time since `since`. */
    const untilSaved = async (since: number, what: string): Promise<number> => {
      const deadline = Date.now() + 20_000;
      while (provider.getState().save !== "saved") {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await pause(15);
      }
      return Date.now() - since;
    };

    // Continuous typing, one character every 30 ms, for 3 s and then for as long as no state save has arrived (at
    // most 15 s): a save that typing starved never arrives while the typing goes on, however long it does.
    const started = Date.now();
    for (;;) {
      const elapsed = Date.now() - started;
      if (elapsed >= 3_000 && (saves.length > 0 || elapsed >= 15_000)) break;
      type("x");
      await pause(30);
    }
    const typedFor = Date.now() - started;
    // Counted and followed by one more keystroke with no await between: every one of these arrived during the typing.
    const savesWhileTyping = saves.length;
    type("x");
    const lastKey = Date.now();
    // Read before anything else can run: a state save that commits during a wait cannot have answered for this keystroke.
    expect(provider.getState().save).toBe("saving");
    const toSaved = await untilSaved(lastKey, "Saved after the last keystroke");
    process.stderr.write(`[C1] last keystroke to Saved: ${toSaved} ms; state saves during ${typedFor} ms of typing: ${savesWhileTyping}\n`);
    expect(savesWhileTyping).toBeGreaterThanOrEqual(1);
    expect(toSaved).toBeLessThan(SAVED_WITHIN_MS);
    // Single keystrokes after a pause: the time a person waits for "Saved".
    const single: number[] = [];
    for (let i = 0; i < 5; i++) {
      await pause(1_500);
      const at = Date.now();
      type("y");
      expect(provider.getState().save).toBe("saving");
      single.push(await untilSaved(at, "Saved after one keystroke"));
    }
    process.stderr.write(`[C1] one keystroke after a pause to Saved: ${single.join(", ")} ms\n`);
    for (const ms of single) expect(ms).toBeLessThan(SAVED_WITHIN_MS);
    provider.destroy();
    // Longer than the suite's 30 s: on a busy machine every wait above may take its whole allowance.
  }, 180_000);
});

describe("shutdown drain (T061)", () => {
  it("stores what was typed and releases the fence; then joins are told to retry, updates are kept by their sender, and nothing more is sent", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const editorJoin = await joinOk(editor);
    await joinOk(viewer);
    const doc = docFrom(editorJoin.state);
    expect(await sendUpdate(editor, editorJoin.epoch, typeParagraph(doc, "typed before the drain"))).toEqual(UPDATE_OK);
    expect(await redis.get(fenceKey(pageId))).not.toBeNull();

    await flushLiveDocuments();
    expect(roomsOf().draining).toBe(true);
    // Projected into the rows and released, for the next process to load.
    const rows = await prisma.pageBlock.findMany({ where: { pageId }, orderBy: { position: "asc" } });
    expect(rows[0]?.plainText).toBe("typed before the drain");
    expect(await redis.get(fenceKey(pageId))).toBeNull();
    expect(registry.getLiveDoc(pageId)).toBeUndefined();

    const toViewer: unknown[] = [];
    for (const event of ["page:update", "page:awareness", "page:reset", "page:access", "page:notice"]) viewer.on(event, (p: unknown) => toViewer.push(p));
    const asked = vi.mocked(pageRoomAccess).mock.calls.length;
    // A join is told to retry, without asking the database anything.
    expect(await request(editor, "page:join", { pageId })).toEqual({ ok: false, retry: true });
    expect(vi.mocked(pageRoomAccess).mock.calls.length).toBe(asked);
    // An update is answered "epoch": the client keeps it and sends it after it joins the next process.
    expect(await sendUpdate(editor, editorJoin.epoch, typeParagraph(doc, "typed during the drain"))).toEqual({ ok: false, reason: "epoch" });
    editor.emit("page:awareness", { pageId, update: Buffer.from([1, 2, 3]) });
    await new Promise((r) => setTimeout(r, 200));
    expect(toViewer).toEqual([]);
    expect(registry.getLiveDoc(pageId)).toBeUndefined();
  });
});

describe("leaving", () => {
  it("page:leave stops relays to the socket, refuses its updates and removes it from the live document", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const leaver = await connect(world.a.limited, world.a.workspace.id);
    const editorJoin = await joinOk(editor);
    const leaverJoin = await joinOk(leaver);
    const seen = collect<unknown>(leaver, "page:update");

    leaver.emit("page:leave", { pageId });
    leaver.emit("page:leave", "garbage");
    await waitFor(() => registry.getLiveDoc(pageId)?.sockets.size === 1, "the leave");

    const update = typeParagraph(docFrom(editorJoin.state), "after leave");
    expect(await sendUpdate(editor, editorJoin.epoch, update)).toEqual(UPDATE_OK);
    expect(await sendUpdate(leaver, leaverJoin.epoch, typeParagraph(docFrom(leaverJoin.state), "x"))).toEqual({
      ok: false,
      reason: "forbidden",
    });
    // The leaver's own ack came after the editor's accepted update, so a relay to it would be in `seen` by now.
    expect(seen).toEqual([]);
  });

  it("a disconnect removes the socket from the live document and forgets the document with the last one", async () => {
    const a = await connect(world.a.owner, world.a.workspace.id);
    const b = await connect(world.a.limited, world.a.workspace.id);
    await joinOk(a);
    await joinOk(b);
    expect(registry.getLiveDoc(pageId)?.sockets.size).toBe(2);
    a.disconnect();
    await waitFor(() => registry.getLiveDoc(pageId)?.sockets.size === 1, "the first disconnect");
    b.disconnect();
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the document to be forgotten");
  });
});

// ─── Access changes ──────────────────────────────────────────────────────────

describe("access changes", () => {
  it("revoking an editor's grant refuses the next update at once and tells the socket", async () => {
    const permissionId = await grant(world.a.limited, "edit");
    const editor = await connect(world.a.limited, world.a.workspace.id);
    const joined = await joinOk(editor);
    expect(joined.canEdit).toBe(true);
    const notice = onceEvent<{ pageId: string; canEdit: boolean }>(editor, "page:access");

    await revokePermission(prisma, permissionId);
    expect(await notice).toEqual({ pageId, canEdit: false });
    const update = typeParagraph(docFrom(joined.state), "too late");
    expect(await sendUpdate(editor, joined.epoch, update)).toEqual({ ok: false, reason: "forbidden" });
    expect(liveBlockIds()).toEqual(blockIds);
  });

  it("granting edit upgrades a viewer in the room, and its update is then accepted", async () => {
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const joined = await joinOk(viewer);
    expect(joined.canEdit).toBe(false);
    const notice = onceEvent<{ pageId: string; canEdit: boolean }>(viewer, "page:access");

    await grant(world.a.member, "edit");
    expect(await notice).toEqual({ pageId, canEdit: true });
    expect(await sendUpdate(viewer, joined.epoch, typeParagraph(docFrom(joined.state), "now allowed"))).toEqual(UPDATE_OK);
  });

  it("a socket whose user lost access to the workspace leaves the room at once, hears canView false and receives nothing more", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const editorJoin = await joinOk(editor);
    const viewerJoin = await joinOk(viewer);
    const relayed = collect<unknown>(viewer, "page:update");
    const notice = onceEvent<Record<string, unknown>>(viewer, "page:access");

    await prisma.workspaceMember.updateMany({ where: { userId: world.a.member.id }, data: { isActive: false } });
    await grant(world.a.limited, "view"); // any grant or revoke on the page re-checks the whole room

    expect(await notice).toEqual({ pageId, canEdit: false, canView: false });
    await waitFor(() => registry.getLiveDoc(pageId)?.sockets.size === 1, "the viewer to leave the live document");

    expect(await sendUpdate(editor, editorJoin.epoch, typeParagraph(docFrom(editorJoin.state), "private"))).toEqual(UPDATE_OK);
    // The editor's connection is not the viewer's, so order the check on the viewer's own.
    expect(await sendUpdate(viewer, viewerJoin.epoch, new Uint8Array([0, 0]))).toEqual({ ok: false, reason: "forbidden" });
    expect(relayed).toEqual([]);
  });

  it("re-checks an editor whose permission changed directly in the database once the answer is 5 minutes old, on its next update", async () => {
    const permissionId = await grant(world.a.limited, "edit");
    const editor = await connect(world.a.limited, world.a.workspace.id);
    const joined = await joinOk(editor);
    const notices = collect<{ canEdit: boolean }>(editor, "page:access");

    // No service call, so nobody told the room.
    await prisma.pagePermission.delete({ where: { id: permissionId } });

    clock += FIVE_MINUTES - 1000;
    expect(await sendUpdate(editor, joined.epoch, typeParagraph(docFrom(joined.state), "inside the window"))).toEqual(UPDATE_OK);
    expect(notices).toEqual([]);

    clock += 2000; // the cached answer is now older than 5 minutes
    const late = await sendUpdate(editor, joined.epoch, typeParagraph(docFrom(joined.state), "after the window"));
    expect(late).toEqual({ ok: false, reason: "forbidden" });
    await waitFor(() => notices.length === 1, "page:access");
    expect(notices[0]).toEqual({ pageId, canEdit: false });
  });

  it("re-checks a socket that sends nothing in the room sweep, for edit and for view", async () => {
    const permissionId = await grant(world.a.limited, "edit");
    const silentEditor = await connect(world.a.limited, world.a.workspace.id);
    const silentViewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(silentEditor);
    await joinOk(silentViewer);
    const editorNotice = collect<Record<string, unknown>>(silentEditor, "page:access");
    const viewerNotice = collect<Record<string, unknown>>(silentViewer, "page:access");

    await prisma.pagePermission.delete({ where: { id: permissionId } });
    await prisma.workspaceMember.updateMany({ where: { userId: world.a.member.id }, data: { isActive: false } });
    expect(sweep, "the plugin must have scheduled the sweep through the injected scheduler").not.toBeNull();

    await sweep?.();
    expect(editorNotice, "nothing is due before the window has passed").toEqual([]);
    expect(viewerNotice).toEqual([]);

    clock += FIVE_MINUTES + 1000;
    await sweep?.();
    await waitFor(() => editorNotice.length === 1 && viewerNotice.length === 1, "both notices");
    expect(editorNotice[0]).toEqual({ pageId, canEdit: false });
    expect(viewerNotice[0]).toEqual({ pageId, canEdit: false, canView: false });
    await waitFor(() => registry.getLiveDoc(pageId)?.sockets.size === 1, "the viewer to leave the live document");
  });

  it("drops an archived user's page room on the sweep: deactivated membership and a deleted user", async () => {
    const viewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(viewer);
    const notice = collect<Record<string, unknown>>(viewer, "page:access");
    // What archiveUser leaves behind: the membership deactivated, the user soft-deleted.
    await prisma.workspaceMember.updateMany({ where: { userId: world.a.member.id }, data: { isActive: false } });
    await prisma.user.update({ where: { id: world.a.member.id }, data: { deletedAt: new Date() } });
    clock += FIVE_MINUTES + 1000;
    await sweep?.();
    await waitFor(() => notice.length === 1, "page:access");
    expect(notice[0]).toEqual({ pageId, canEdit: false, canView: false });
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the page room to be emptied");
  });
});

// ─── Parity with REST ────────────────────────────────────────────────────────

describe("parity: a socket update is accepted if and only if PATCH of a block is", () => {
  type Actor = { label: string; user: UserRow; workspaceId: string; prepare?: () => Promise<void> };

  async function restAllows(user: UserRow): Promise<boolean> {
    restUserId = user.id;
    const res = await app.inject({
      method: "PATCH",
      url: `/pages/${pageId}/blocks/${blockIds[0]}`,
      payload: { content: `patched by ${user.id}` },
    });
    restUserId = null;
    return res.statusCode === 200;
  }

  async function socketAccepts(user: UserRow, workspaceId: string): Promise<boolean> {
    let client: ClientSocket;
    try {
      client = await connect(user, workspaceId);
    } catch {
      return false; // refused at connect
    }
    const joined = await request(client, "page:join", { pageId });
    if (joined["ok"] !== true) return false;
    const { epoch, state } = joined as unknown as JoinAck;
    const ack = await sendUpdate(client, epoch, typeParagraph(docFrom(state), `parity ${sfx()}`));
    return ack["ok"] === true;
  }

  it("agrees for every actor of the two-workspace world and for explicit grants", async () => {
    const actors: Actor[] = [
      { label: "owner of A", user: world.a.owner, workspaceId: world.a.workspace.id },
      { label: "member of A (view by default)", user: world.a.member, workspaceId: world.a.workspace.id },
      { label: "guest of A", user: world.a.guest, workspaceId: world.a.workspace.id },
      { label: "limited member of A", user: world.a.limited, workspaceId: world.a.workspace.id },
      { label: "owner of B (stranger)", user: world.b.owner, workspaceId: world.b.workspace.id },
      { label: "demo visitor (stranger)", user: world.demo.user, workspaceId: world.demo.workspace.id },
      {
        label: "member of A with an edit grant",
        user: world.a.member,
        workspaceId: world.a.workspace.id,
        prepare: async () => {
          await grant(world.a.member, "edit");
        },
      },
      {
        label: "guest of A with a comment grant",
        user: world.a.guest,
        workspaceId: world.a.workspace.id,
        prepare: async () => {
          await grant(world.a.guest, "comment");
        },
      },
      {
        label: "guest of A with an edit grant",
        user: world.a.guest,
        workspaceId: world.a.workspace.id,
        prepare: async () => {
          await grant(world.a.guest, "edit");
        },
      },
    ];

    const results: { label: string; rest: boolean; socket: boolean }[] = [];
    for (const actor of actors) {
      await actor.prepare?.();
      results.push({ label: actor.label, rest: await restAllows(actor.user), socket: await socketAccepts(actor.user, actor.workspaceId) });
    }
    expect(results.map((r) => `${r.label}: rest=${r.rest} socket=${r.socket}`)).toEqual(
      results.map((r) => `${r.label}: rest=${r.rest} socket=${r.rest}`),
    );
    // The world is not degenerate: someone can edit and someone cannot.
    expect(results.some((r) => r.rest)).toBe(true);
    expect(results.some((r) => !r.rest)).toBe(true);
  });
});

// ─── Fix round 1 ─────────────────────────────────────────────────────────────

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Holds the NEXT access question on a promise the test controls. The real answer is read first, so
 * what is released later is a stale answer (the state before whatever the test did meanwhile).
 */
function holdNextAccess() {
  const entered = deferred();
  const gate = deferred();
  vi.mocked(pageRoomAccess).mockImplementationOnce(async (...args) => {
    const answer = await actualAccess.pageRoomAccess(...args);
    entered.resolve();
    await gate.promise;
    return answer;
  });
  return { entered: entered.promise, release: gate.resolve };
}

/** Holds the next `acquireLiveDoc` on a controllable promise. */
function holdNextAcquire() {
  const entered = deferred();
  const gate = deferred();
  vi.mocked(registry.acquireLiveDoc).mockImplementationOnce(async (deps, id) => {
    entered.resolve();
    await gate.promise;
    return actualRegistry.acquireLiveDoc(deps, id);
  });
  return { entered: entered.promise, release: gate.resolve };
}

/** A round trip on this connection: when it returns, the server has started everything sent before it. */
const barrier = (client: ClientSocket): Promise<Ack> => request(client, "page:join", { pageId: "__barrier__" });

const accessCallsFor = (id: string): number =>
  vi.mocked(pageRoomAccess).mock.calls.filter((call) => call[1] === id).length;

async function makePages(count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    ids.push((await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: `P${i}`, ownerId: world.a.owner.id } })).id);
  }
  return ids;
}

const GARBAGE = Buffer.from([255, 255, 255, 255, 255, 255, 255]);

// ─── Finding 2: company SSO / two-factor policy ──────────────────────────────

describe.skipIf(!HAS_EE_TREE)("company auth policy: the room reaches the decision the REST page routes reach", () => {
  async function setPolicy(mode: { ssoMode?: string; mfaMode?: string }): Promise<void> {
    await prisma.companyAuthPolicy.upsert({
      where: { companyId: world.a.company.id },
      create: { companyId: world.a.company.id, ssoMode: mode.ssoMode ?? "off", mfaMode: mode.mfaMode ?? "off" },
      update: { ssoMode: mode.ssoMode ?? "off", mfaMode: mode.mfaMode ?? "off" },
    });
    __resetPolicyExistsCacheForTests();
  }

  async function restPatch(): Promise<number> {
    restUserId = world.a.owner.id;
    const res = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[0]}`, payload: { content: "policy probe" } });
    restUserId = null;
    return res.statusCode;
  }

  async function socketJoins(): Promise<boolean> {
    const client = await connect(world.a.owner, world.a.workspace.id);
    const ack = await request(client, "page:join", { pageId });
    client.disconnect();
    return ack["ok"] === true;
  }

  const noSecondFactor = { fva: [5, -1], sid: null };
  const withSecondFactor = { fva: [5, 10], sid: null };

  it("two-factor enforced and not satisfied: REST answers 403, a new connection is refused, and a join over one from before is the bare refusal", async () => {
    claimsByClerkId.set(world.a.owner.clerkId, noSecondFactor);
    const client = await connect(world.a.owner, world.a.workspace.id);
    await setPolicy({ mfaMode: "enforce" });
    expect(await restPatch()).toBe(403);
    await expect(connect(world.a.owner, world.a.workspace.id)).rejects.toThrow("expected socket to connect");
    expect(await request(client, "page:join", { pageId })).toEqual({ ok: false });
  });

  it("two-factor enforced and satisfied: both allow", async () => {
    await setPolicy({ mfaMode: "enforce" });
    claimsByClerkId.set(world.a.owner.clerkId, withSecondFactor);
    expect(await restPatch()).toBe(200);
    expect(await socketJoins()).toBe(true);
  });

  it("the same policy in report (warn) mode: both allow", async () => {
    await setPolicy({ mfaMode: "warn" });
    claimsByClerkId.set(world.a.owner.clerkId, noSecondFactor);
    expect(await restPatch()).toBe(200);
    expect(await socketJoins()).toBe(true);
  });

  it("SSO enforced for a session that did not sign in through SSO: both refuse; with the policy off both allow", async () => {
    claimsByClerkId.set(world.a.owner.clerkId, withSecondFactor);
    const client = await connect(world.a.owner, world.a.workspace.id);
    await setPolicy({ ssoMode: "enforce" });
    expect(await restPatch()).toBe(403);
    expect(await request(client, "page:join", { pageId })).toEqual({ ok: false });
    await expect(socketJoins()).rejects.toThrow("expected socket to connect");
    await setPolicy({});
    expect(await restPatch()).toBe(200);
    expect(await socketJoins()).toBe(true);
  });

  it("a policy that turns on after the join evicts the socket on the next re-check like a lost view", async () => {
    claimsByClerkId.set(world.a.owner.clerkId, noSecondFactor);
    const owner = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(owner);
    const notices = collect<Record<string, unknown>>(owner, "page:access");
    await setPolicy({ mfaMode: "enforce" });

    clock += FIVE_MINUTES + 1000;
    const refused = await sendUpdate(owner, joined.epoch, typeParagraph(docFrom(joined.state), "after policy"));
    expect(refused).toEqual({ ok: false, reason: "forbidden" });
    await waitFor(() => notices.length === 1, "page:access");
    expect(notices[0]).toEqual({ pageId, canEdit: false, canView: false });
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the room to be left");
  });
});

// ─── Finding 3: limits ───────────────────────────────────────────────────────

describe("limits", () => {
  it("a socket joins at most 20 pages; the 21st is refused before any access question and a freed slot can be used", async () => {
    const pages = await makePages(21);
    const client = await connect(world.a.owner, world.a.workspace.id);
    for (const id of pages.slice(0, 20)) await joinOk(client, id);
    const before = vi.mocked(pageRoomAccess).mock.calls.length;
    expect(await request(client, "page:join", { pageId: pages[20] })).toEqual({ ok: false, reason: "limit" });
    expect(vi.mocked(pageRoomAccess).mock.calls.length).toBe(before);

    // Joining a page it already holds is not a new page.
    expect((await request(client, "page:join", { pageId: pages[0] }))["ok"]).toBe(true);
    client.emit("page:leave", { pageId: pages[0] });
    await waitFor(() => registry.getLiveDoc(pages[0]!) === undefined, "the leave");
    expect((await request(client, "page:join", { pageId: pages[20] }))["ok"]).toBe(true);
  });

  it("a page holds at most 100 sockets in this process; the refusal comes after access, so a stranger still gets the bare refusal", async () => {
    roomsOf().limits.maxSocketsPerPage = 2;
    const first = await connect(world.a.owner, world.a.workspace.id);
    const second = await connect(world.a.limited, world.a.workspace.id);
    const third = await connect(world.a.member, world.a.workspace.id);
    const stranger = await connect(world.b.owner, world.b.workspace.id);
    await joinOk(first);
    await joinOk(second);
    expect(await request(third, "page:join", { pageId })).toEqual({ ok: false, reason: "full" });
    // Not told "full": a socket that may not see the page gets the one refusal.
    expect(await request(stranger, "page:join", { pageId })).toEqual({ ok: false });
    // A socket already in the room is not shut out of it by the count.
    expect((await request(first, "page:join", { pageId }))["ok"]).toBe(true);
    // Room frees up.
    second.emit("page:leave", { pageId });
    await waitFor(() => registry.getLiveDoc(pageId)?.sockets.size === 1, "the leave");
    expect((await request(third, "page:join", { pageId }))["ok"]).toBe(true);
  });

  it("page:join is limited to 30 a minute per socket, recovers when the window passes, and another socket is unaffected", async () => {
    const busy = await connect(world.a.owner, world.a.workspace.id);
    const calm = await connect(world.a.limited, world.a.workspace.id);
    for (let i = 0; i < 30; i++) expect((await request(busy, "page:join", { pageId }))["ok"]).toBe(true);
    const before = vi.mocked(pageRoomAccess).mock.calls.length;
    expect(await request(busy, "page:join", { pageId })).toEqual({ ok: false, reason: "rate_limited" });
    expect(vi.mocked(pageRoomAccess).mock.calls.length).toBe(before);
    expect((await request(calm, "page:join", { pageId }))["ok"]).toBe(true);

    clock += 61_000;
    expect((await request(busy, "page:join", { pageId }))["ok"]).toBe(true);
  });

  it("page:update is limited to a burst of 120 then 60 a second: not applied, not relayed, still connected, recovers", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const other = await connect(world.a.limited, world.a.workspace.id);
    const watcher = await connect(world.a.member, world.a.workspace.id);
    const joined = await joinOk(editor);
    const otherJoin = await joinOk(other);
    await joinOk(watcher);
    const relayed = collect<unknown>(watcher, "page:update");

    for (let i = 0; i < 120; i++) {
      expect(await sendUpdate(editor, joined.epoch, GARBAGE)).toEqual({ ok: false, reason: "invalid" });
    }
    const good = typeParagraph(docFrom(joined.state), "limited");
    expect(await sendUpdate(editor, joined.epoch, good)).toEqual({ ok: false, reason: "rate_limited" });
    expect(liveBlockIds()).toEqual(blockIds);
    expect(editor.connected).toBe(true);

    // Another socket has its own budget (it only has view access, so what it learns is "forbidden", not "rate_limited").
    expect(await sendUpdate(other, otherJoin.epoch, typeParagraph(docFrom(otherJoin.state), "unaffected"))).toEqual({ ok: false, reason: "forbidden" });

    // A second later the sustained rate has refilled 60 tokens.
    clock += 1000;
    expect(await sendUpdate(editor, joined.epoch, good)).toEqual(UPDATE_OK);
    await barrier(watcher);
    expect(relayed).toHaveLength(1);
  });

  it("a limited update costs no access question even when the cached answer is stale", async () => {
    Object.assign(roomsOf().limits, { updatesPerSecond: 0.1, updateBurst: 1 });
    roomsOf().recheckAfterMs = 2000;
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(editor);
    expect(await sendUpdate(editor, joined.epoch, GARBAGE)).toEqual({ ok: false, reason: "invalid" });
    clock += 2500; // the cached answer is stale; the bucket has refilled only a quarter of a token
    vi.mocked(pageRoomAccess).mockClear();
    expect(await sendUpdate(editor, joined.epoch, GARBAGE)).toEqual({ ok: false, reason: "rate_limited" });
    expect(accessCallsFor(pageId)).toBe(0);
  });

  it("page:update bytes are limited to 8 MiB in 10 seconds", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(editor);
    const oneMiB = Buffer.alloc(MIB, 255);
    for (let i = 0; i < 8; i++) expect(await sendUpdate(editor, joined.epoch, oneMiB)).toEqual({ ok: false, reason: "invalid" });
    expect(await sendUpdate(editor, joined.epoch, oneMiB)).toEqual({ ok: false, reason: "rate_limited" });
    // Small updates share the same budget; nothing fits until the window moves.
    expect(await sendUpdate(editor, joined.epoch, GARBAGE)).toEqual({ ok: false, reason: "rate_limited" });
    clock += 10_001;
    expect(await sendUpdate(editor, joined.epoch, oneMiB)).toEqual({ ok: false, reason: "invalid" });
  });

  it("page:awareness is limited to a burst of 60 then 30 a second, dropped silently, and recovers", async () => {
    const sender = await connect(world.a.owner, world.a.workspace.id);
    const receiver = await connect(world.a.limited, world.a.workspace.id);
    await joinOk(sender);
    await joinOk(receiver);
    const seen = collect<unknown>(receiver, "page:awareness");

    // Readable updates: one that cannot be read is never relayed (T104).
    const update = awarenessAt(null);
    for (let i = 0; i < 70; i++) sender.emit("page:awareness", { pageId, update });
    await barrier(sender);
    await barrier(receiver);
    expect(seen).toHaveLength(60);

    clock += 1000;
    for (let i = 0; i < 40; i++) sender.emit("page:awareness", { pageId, update });
    await barrier(sender);
    await barrier(receiver);
    expect(seen).toHaveLength(90);
  });
});

// ─── Finding 4: immediate re-evaluation ──────────────────────────────────────

describe("an access-changing write re-evaluates the room at once, without the clock", () => {
  async function joinedViewer() {
    const viewer = await connect(world.a.member, world.a.workspace.id);
    const joined = await joinOk(viewer);
    const notice = onceEvent<Record<string, unknown>>(viewer, "page:access");
    return { viewer, joined, notice };
  }

  it("deleting a page (and archiving it, which is the same write) evicts every socket in its room", async () => {
    const { viewer, notice } = await joinedViewer();
    const editor = await connect(world.a.owner, world.a.workspace.id);
    await joinOk(editor);
    const editorNotice = onceEvent<Record<string, unknown>>(editor, "page:access");
    expect(await deletePage(prisma, pageId, world.a.owner.id)).toEqual({ data: { deleted: true } });
    expect(await notice).toEqual({ pageId, canEdit: false, canView: false });
    expect(await editorNotice).toEqual({ pageId, canEdit: false, canView: false });
    expect(viewer.connected).toBe(true);
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the room to empty");
  });

  it("deleting a parent page evicts the sockets of its descendant pages", async () => {
    const child = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, title: "Child", ownerId: world.a.owner.id, parentPageId: pageId },
    });
    const viewer = await connect(world.a.member, world.a.workspace.id);
    await joinOk(viewer, child.id);
    const notice = onceEvent<Record<string, unknown>>(viewer, "page:access");
    await deletePage(prisma, pageId, world.a.owner.id);
    expect(await notice).toEqual({ pageId: child.id, canEdit: false, canView: false });
  });

  it("a member leaving the workspace evicts their sockets from every page room", async () => {
    const { notice } = await joinedViewer();
    expect(await leaveWorkspace(prisma, world.a.workspace.id, world.a.member.id)).toEqual({ data: { ok: true } });
    expect(await notice).toEqual({ pageId, canEdit: false, canView: false });
  });

  it("deactivating and removing a member (the admin routes) evict their sockets", async () => {
    const { notice } = await joinedViewer();
    restUserId = world.a.owner.id;
    const membership = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: world.a.workspace.id, userId: world.a.member.id } });
    const deactivated = await app.inject({ method: "POST", url: `/workspaces/${world.a.workspace.id}/members/${membership.id}/deactivate` });
    expect(deactivated.statusCode, deactivated.body).toBe(200);
    expect(await notice).toEqual({ pageId, canEdit: false, canView: false });

    const second = await connect(world.a.limited, world.a.workspace.id);
    await joinOk(second);
    const secondNotice = onceEvent<Record<string, unknown>>(second, "page:access");
    const limitedRow = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: world.a.workspace.id, userId: world.a.limited.id } });
    const removed = await app.inject({ method: "DELETE", url: `/workspaces/${world.a.workspace.id}/members/${limitedRow.id}` });
    expect(removed.statusCode, removed.body).toBe(204);
    expect(await secondNotice).toEqual({ pageId, canEdit: false, canView: false });
  });

  it("archiving a user evicts their sockets", async () => {
    const { notice } = await joinedViewer();
    const result = await archiveUser(
      prisma,
      world.a.member.id,
      { reassignments: [] },
      { id: "test-actor", email: "actor@example.com", name: "Actor" },
    );
    expect("data" in result).toBe(true);
    expect(await notice).toEqual({ pageId, canEdit: false, canView: false });
  });

  it("closing an account evicts the user's sockets", async () => {
    const { notice } = await joinedViewer();
    await applyProviderAccountClosure(prisma, world.a.member.id);
    expect(await notice).toEqual({ pageId, canEdit: false, canView: false });
  });
});

// ─── Findings 5 to 7 and 9 ───────────────────────────────────────────────────

describe("membership bookkeeping", () => {
  it("a refused re-join drops the earlier membership: no cached canEdit survives", async () => {
    await grant(world.a.limited, "edit");
    const editor = await connect(world.a.limited, world.a.workspace.id);
    const joined = await joinOk(editor);
    await prisma.workspaceMember.updateMany({ where: { userId: world.a.limited.id }, data: { isActive: false } });

    expect(await request(editor, "page:join", { pageId })).toEqual({ ok: false });
    expect(await sendUpdate(editor, joined.epoch, typeParagraph(docFrom(joined.state), "stale cache"))).toEqual({ ok: false, reason: "forbidden" });
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the live document to be dropped");
    expect(rooms?.members.size).toBe(0);
  });

  it("one access question serves a burst of messages at the stale moment, and the sweep does not overlap itself", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(editor);
    clock += FIVE_MINUTES + 1000;
    vi.mocked(pageRoomAccess).mockClear();
    const held = holdNextAccess();

    const update = sendUpdate(editor, joined.epoch, typeParagraph(docFrom(joined.state), "burst"));
    for (let i = 0; i < 5; i++) editor.emit("page:awareness", { pageId, update: Buffer.from([i]) });
    editor.emit("page:update", { pageId, epoch: joined.epoch, update: GARBAGE });
    await held.entered;
    await barrier(editor); // every message above has been started by now
    expect(accessCallsFor(pageId)).toBe(1);
    held.release();
    expect(await update).toEqual(UPDATE_OK);
    expect(accessCallsFor(pageId)).toBe(1);

    // The sweep: a second run while the first is still asking does not ask again.
    clock += FIVE_MINUTES + 1000;
    vi.mocked(pageRoomAccess).mockClear();
    const sweepHeld = holdNextAccess();
    const first = sweep?.();
    await sweepHeld.entered;
    await sweep?.();
    expect(accessCallsFor(pageId)).toBe(1);
    sweepHeld.release();
    await first;
    expect(accessCallsFor(pageId)).toBe(1);
  });

  it("leaves nothing behind once everyone has left: no members, no joins in flight, no indexes", async () => {
    const a = await connect(world.a.owner, world.a.workspace.id);
    const b = await connect(world.a.limited, world.a.workspace.id);
    await joinOk(a);
    await joinOk(b);
    await grant(world.a.member, "view"); // a re-check of a populated room
    a.disconnect();
    b.disconnect();
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the room to empty");
    await waitFor(() => rooms !== null && rooms.members.size === 0 && rooms.byUser.size === 0 && rooms.joinsInFlight.size === 0, "the bookkeeping to empty");
  });

  it("rejects a packet over the server's 1.5 MiB limit by closing the connection, and answers too_large below it", async () => {
    const editor = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(editor);
    expect(await sendUpdate(editor, joined.epoch, Buffer.alloc(1_500_000, 1))).toEqual({ ok: false, reason: "too_large" });
    const closed = new Promise<void>((resolve) => editor.once("disconnect", () => resolve()));
    editor.emit("page:update", { pageId, epoch: joined.epoch, update: Buffer.alloc(1_572_864 + 4096, 1) });
    await closed;
    expect(editor.connected).toBe(false);
  });

  it("T084: a cut packet is told to the person's next join of the page, once; repeated cuts refuse their joins for a while", async () => {
    const cutOnce = async (): Promise<void> => {
      const client = await connect(world.a.owner, world.a.workspace.id);
      const joined = await joinOk(client);
      const closed = new Promise<void>((resolve) => client.once("disconnect", () => resolve()));
      client.emit("page:update", { pageId, epoch: joined.epoch, update: Buffer.alloc(MAX_SOCKET_PACKET_BYTES + 4096, 1) });
      await closed;
    };
    await cutOnce();
    // The next join is told; the one after is not (the tab has taken it as refused).
    const back = await connect(world.a.owner, world.a.workspace.id);
    const told = await request(back, "page:join", { pageId });
    expect(told).toMatchObject({ ok: true, cut: true });
    const again = await connect(world.a.owner, world.a.workspace.id);
    expect((await request(again, "page:join", { pageId }))["cut"]).toBeUndefined();
    // Another person of the page is not told.
    const other = await connect(world.a.member, world.a.workspace.id);
    expect((await request(other, "page:join", { pageId }))["cut"]).toBeUndefined();
    // A page that keeps sending what is cut (an older client): after the third cut its joins are refused ...
    await cutOnce();
    await cutOnce();
    const refused = await connect(world.a.owner, world.a.workspace.id);
    expect(await request(refused, "page:join", { pageId })).toEqual({ ok: false });
    // ... until the window has passed.
    clock += CUT_WINDOW_MS;
    const later = await connect(world.a.owner, world.a.workspace.id);
    const after = await request(later, "page:join", { pageId });
    expect(after["ok"]).toBe(true);
    expect(after["cut"]).toBeUndefined();
  });

  it("T084: an ordinary disconnect is no cut", async () => {
    const client = await connect(world.a.owner, world.a.workspace.id);
    await joinOk(client);
    client.disconnect();
    const back = await connect(world.a.owner, world.a.workspace.id);
    expect((await request(back, "page:join", { pageId }))["cut"]).toBeUndefined();
  });

  it("T084: the transport takes the largest update a client sends, also base64-encoded for long polling", () => {
    expect(MAX_UPDATE_BYTES).toBe(LIVE_UPDATE_MAX_BYTES);
    // base64 (4/3) plus the event's text packet and the polling framing, with room to spare.
    expect(Math.ceil(LIVE_UPDATE_MAX_BYTES / 3) * 4 + 16 * 1024).toBeLessThan(MAX_SOCKET_PACKET_BYTES);
  });
});

// ─── Finding 10: races ───────────────────────────────────────────────────────

describe("races", () => {
  it("a join that overlaps a revoke asks again and answers with the access after the revoke", async () => {
    const permissionId = await grant(world.a.limited, "edit");
    const client = await connect(world.a.limited, world.a.workspace.id);
    const held = holdNextAccess(); // the join's answer: edit, read before the revoke
    const join = request(client, "page:join", { pageId });
    await held.entered;
    await revokePermission(prisma, permissionId);
    held.release();
    const ack = await join;
    expect(ack["ok"]).toBe(true);
    expect(ack["canEdit"]).toBe(false);
    // The join is over: nothing about it is remembered.
    await waitFor(() => roomsOf().recheckRuns.size === 0 && roomsOf().joinsInFlight.size === 0 && roomsOf().reserved.size === 0, "the join's bookkeeping to go");
  });

  it("a second join while one is in flight answers retry, and the first completes", async () => {
    const client = await connect(world.a.owner, world.a.workspace.id);
    const held = holdNextAccess();
    const first = request(client, "page:join", { pageId });
    await held.entered;
    expect(await request(client, "page:join", { pageId })).toEqual({ ok: false, retry: true });
    held.release();
    expect((await first)["ok"]).toBe(true);
  });

  it("a leave that arrives while the access is being asked cancels the join and leaves nothing", async () => {
    const client = await connect(world.a.owner, world.a.workspace.id);
    const held = holdNextAccess();
    const join = request(client, "page:join", { pageId });
    await held.entered;
    client.emit("page:leave", { pageId });
    await barrier(client);
    held.release();
    expect(await join).toEqual({ ok: false });
    expect(registry.getLiveDoc(pageId)).toBeUndefined();
    expect(rooms?.members.size).toBe(0);
  });

  it("a leave that arrives while the document is being acquired takes the socket back out of it", async () => {
    const client = await connect(world.a.owner, world.a.workspace.id);
    const held = holdNextAcquire();
    const join = request(client, "page:join", { pageId });
    await held.entered;
    client.emit("page:leave", { pageId });
    await barrier(client);
    held.release();
    expect(await join).toEqual({ ok: false });
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the live document to be dropped");
    expect(rooms?.members.size).toBe(0);
  });

  it("a disconnect while the document is being acquired leaves no socket in it", async () => {
    const watcher = await connect(world.a.limited, world.a.workspace.id);
    const client = await connect(world.a.owner, world.a.workspace.id);
    const held = holdNextAcquire();
    client.emit("page:join", { pageId });
    await held.entered;
    const gone = onceEvent<{ userId: string; view: string | null }>(watcher, "presence:update");
    client.disconnect();
    expect((await gone).view).toBeNull(); // the server has seen the disconnect
    vi.mocked(registry.leaveLiveDoc).mockClear();
    held.release();
    await waitFor(() => vi.mocked(registry.leaveLiveDoc).mock.calls.length > 0, "the cancelled join to clean up");
    await waitFor(() => registry.getLiveDoc(pageId) === undefined, "the live document to be dropped");
    expect(rooms?.members.size).toBe(0);
  });
});

// ─── Fix round 2 ─────────────────────────────────────────────────────────────

/** Fires the access-question timeouts that are still waiting. */
function fireAccessTimeouts(): number {
  const waiting = timers.filter((t) => !t.cancelled && t.afterMs === 10_000);
  for (const t of waiting) {
    t.cancelled = true;
    t.run();
  }
  return waiting.length;
}

/** The next `acquireLiveDoc` builds the document, then waits: the socket is not yet in it. */
function holdNextAcquireAfterBuild() {
  const entered = deferred();
  const gate = deferred();
  vi.mocked(registry.acquireLiveDoc).mockImplementationOnce(async (deps, id) => {
    const acquired = await actualRegistry.acquireLiveDoc(deps, id);
    entered.resolve();
    await gate.promise;
    return acquired;
  });
  return { entered: entered.promise, release: gate.resolve };
}

const accessCallsForUser = (id: string, userId: string): number =>
  vi.mocked(pageRoomAccess).mock.calls.filter((call) => call[1] === id && call[2] === userId).length;

describe("an access question that never settles", () => {
  it("does not stop the sweep: a held re-check of A leaves B to be re-checked; the timeout refuses A's update and does not take the page from A", async () => {
    const a = await connect(world.a.owner, world.a.workspace.id);
    const b = await connect(world.a.limited, world.a.workspace.id);
    const aJoin = await joinOk(a);
    await joinOk(b);
    const aNotice = collect<Record<string, unknown>>(a, "page:access");

    clock += FIVE_MINUTES + 1000;
    vi.mocked(pageRoomAccess).mockClear();
    const held = holdNextAccess();
    // A's own message starts the re-check that hangs.
    const typed = typeParagraph(docFrom(aJoin.state), "hung");
    const aUpdate = sendUpdate(a, aJoin.epoch, typed);
    await held.entered;
    expect(accessCallsForUser(pageId, world.a.owner.id)).toBe(1);

    // The sweep skips A (its question is running) and still re-checks B; it does not wait for A.
    await sweep?.();
    expect(accessCallsForUser(pageId, world.a.owner.id)).toBe(1);
    expect(accessCallsForUser(pageId, world.a.limited.id)).toBe(1);
    expect(roomsOf().sweeping).toBe(false);

    // The timeout fires: fail closed for what A sent (refused, nothing applied). It is not an answer about A's
    // access (review round 1 of T084's fourth round, I3): A is not told the page is gone, and stays in the room
    // with the answer on record as old as it was.
    expect(fireAccessTimeouts()).toBe(1);
    expect(await aUpdate).toEqual({ ok: false, reason: "forbidden" });
    await barrier(a);
    expect(aNotice).toEqual([]);
    expect(roomsOf().members.get(pageId)?.has(a.id as string)).toBe(true);
    expect(registry.getLiveDoc(pageId)?.ydoc.getXmlFragment("default").toString()).not.toContain("hung");

    // The late answer of the hung question changes nothing.
    held.release();
    await barrier(a);
    expect(aNotice).toEqual([]);
    expect(liveBlockIds()).toEqual(blockIds);

    // The next thing A sends asks again; answered, A edits as before, and what was refused is taken now.
    expect(await sendUpdate(a, aJoin.epoch, typed)).toEqual(UPDATE_OK);
    expect(registry.getLiveDoc(pageId)?.ydoc.getXmlFragment("default").toString()).toContain("hung");
    expect(aNotice).toEqual([]);
  });

  it("I3: a re-check by the sweep that times out sends no page:access and keeps the member; a real loss of access still evicts", async () => {
    const a = await connect(world.a.owner, world.a.workspace.id);
    await joinOk(a);
    const aNotice = collect<Record<string, unknown>>(a, "page:access");
    clock += FIVE_MINUTES + 1000;
    const held = holdNextAccess();
    const swept = sweep?.();
    await held.entered;
    expect(fireAccessTimeouts()).toBe(1);
    await swept;
    await barrier(a);
    expect(aNotice).toEqual([]);
    expect(roomsOf().members.get(pageId)?.has(a.id as string)).toBe(true);
    held.release();
    // A question that is answered "no" is a refusal as before.
    vi.mocked(pageRoomAccess).mockResolvedValueOnce({ view: false, edit: false });
    await sweep?.();
    await waitFor(() => aNotice.length === 1, "page:access");
    expect(aNotice[0]).toEqual({ pageId, canEdit: false, canView: false });
    expect(roomsOf().members.get(pageId)?.has(a.id as string)).toBeFalsy();
  });

  it("N1: access is taken away and the re-check that follows cannot be decided: the person's updates are refused from then on, they are not evicted, and the sweep evicts once the database answers", async () => {
    const permissionId = await grant(world.a.limited, "edit");
    const editor = await connect(world.a.limited, world.a.workspace.id);
    const joined = await joinOk(editor);
    expect(joined.canEdit).toBe(true);
    const notices = collect<Record<string, unknown>>(editor, "page:access");

    // The grant is revoked; every member is asked again at once, and that question hangs until its timeout.
    const held = holdNextAccess();
    await revokePermission(prisma, permissionId);
    await held.entered;
    expect(fireAccessTimeouts()).toBe(1);
    held.release();
    await barrier(editor);
    expect(notices).toEqual([]);
    expect(roomsOf().members.get(pageId)?.has(editor.id as string)).toBe(true);

    // The answer on record was minutes fresh. It must not be believed any more: the next update asks again, and
    // while that cannot be decided either it is refused and nothing is applied.
    vi.mocked(pageRoomAccess).mockClear();
    const heldAgain = holdNextAccess();
    const update = typeParagraph(docFrom(joined.state), "after the revoke");
    const sent = sendUpdate(editor, joined.epoch, update);
    await heldAgain.entered;
    expect(accessCallsForUser(pageId, world.a.limited.id)).toBe(1);
    expect(fireAccessTimeouts()).toBe(1);
    expect(await sent).toEqual({ ok: false, reason: "forbidden" });
    heldAgain.release();
    await barrier(editor);
    expect(liveBlockIds()).toEqual(blockIds);
    expect(registry.getLiveDoc(pageId)?.ydoc.getXmlFragment("default").toString()).not.toContain("after the revoke");
    // Not evicted, and not told the page is gone: still a reader.
    expect(notices).toEqual([]);
    expect(roomsOf().members.get(pageId)?.has(editor.id as string)).toBe(true);

    // The database answers again. The sweep asks at its next run, with no five minutes to wait: the lost edit is told.
    await sweep?.();
    await waitFor(() => notices.length === 1, "page:access after the sweep");
    expect(notices[0]).toEqual({ pageId, canEdit: false });
    expect(await sendUpdate(editor, joined.epoch, update)).toEqual({ ok: false, reason: "forbidden" });
    expect(liveBlockIds()).toEqual(blockIds);
  });

  it("N1: the same when the question fails instead of hanging; and a lost view is evicted by the next sweep", async () => {
    const permissionId = await grant(world.a.limited, "edit");
    const editor = await connect(world.a.limited, world.a.workspace.id);
    const joined = await joinOk(editor);
    const notices = collect<Record<string, unknown>>(editor, "page:access");

    vi.mocked(pageRoomAccess).mockClear();
    vi.mocked(pageRoomAccess).mockRejectedValueOnce(new Error("the database is away"));
    await revokePermission(prisma, permissionId);
    await waitFor(() => accessCallsForUser(pageId, world.a.limited.id) === 1, "the failed re-check");
    await barrier(editor);
    expect(notices).toEqual([]);

    // The next update asks again (the database answers now): no edit any more.
    const update = typeParagraph(docFrom(joined.state), "after the revoke");
    expect(await sendUpdate(editor, joined.epoch, update)).toEqual({ ok: false, reason: "forbidden" });
    expect(accessCallsForUser(pageId, world.a.limited.id)).toBe(2);
    expect(liveBlockIds()).toEqual(blockIds);
    expect(notices).toEqual([{ pageId, canEdit: false }]);

    // The person's membership of the workspace goes too, and the re-check that a change of the page's access forces
    // fails: they stay for now, the record is stale, and the sweep that follows asks without waiting five minutes
    // and takes them out.
    await prisma.workspaceMember.updateMany({ where: { userId: world.a.limited.id }, data: { isActive: false } });
    vi.mocked(pageRoomAccess).mockClear();
    vi.mocked(pageRoomAccess).mockRejectedValueOnce(new Error("the database is away"));
    await grant(world.a.member, "view");
    await waitFor(() => accessCallsForUser(pageId, world.a.limited.id) === 1, "the failed forced re-check");
    await barrier(editor);
    expect(notices).toHaveLength(1);
    expect(roomsOf().members.get(pageId)?.has(editor.id as string)).toBe(true);
    await sweep?.();
    await waitFor(() => notices.length === 2, "the eviction");
    expect(notices[1]).toEqual({ pageId, canEdit: false, canView: false });
    expect(roomsOf().members.get(pageId)?.has(editor.id as string)).toBeFalsy();
  });

  it("a join whose access question hangs is told to ask again at the timeout, never refused, and leaves nothing behind; the late answer is ignored", async () => {
    const client = await connect(world.a.owner, world.a.workspace.id);
    const held = holdNextAccess();
    const join = request(client, "page:join", { pageId });
    await held.entered;
    expect(roomsOf().joinsInFlight.size).toBe(1);

    expect(fireAccessTimeouts()).toBe(1);
    // Not the bare refusal: that says the page is not there for this person, and a tab holding the page's document
    // would leave live editing for a database that was slow for a moment (T084, fourth round).
    expect(await join).toEqual({ ok: false, retry: true });
    expect(roomsOf().members.size).toBe(0);
    expect(roomsOf().reserved.size).toBe(0);
    expect(roomsOf().joinsInFlight.size).toBe(0);
    expect(roomsOf().recheckRuns.size).toBe(0);

    held.release(); // the answer arrives late: nothing is joined
    await barrier(client);
    expect(roomsOf().members.size).toBe(0);
    expect(registry.getLiveDoc(pageId)).toBeUndefined();
    // And the socket can join again afterwards.
    expect((await request(client, "page:join", { pageId }))["ok"]).toBe(true);
  });

  it("T084 round 4: a join that fails (the database is away) is told to ask again, never refused; nobody is admitted and the next join works", async () => {
    const client = await connect(world.a.owner, world.a.workspace.id);
    vi.mocked(pageRoomAccess).mockRejectedValueOnce(new Error("the database is away"));
    expect(await request(client, "page:join", { pageId })).toEqual({ ok: false, retry: true });
    expect(roomsOf().members.size).toBe(0);
    expect(roomsOf().reserved.size).toBe(0);
    expect(roomsOf().joinsInFlight.size).toBe(0);
    expect(registry.getLiveDoc(pageId)).toBeUndefined();
    // A member whose re-join fails the same way loses the membership it would have renewed (fail closed), and is
    // still told to ask again.
    expect((await request(client, "page:join", { pageId }))["ok"]).toBe(true);
    vi.mocked(pageRoomAccess).mockRejectedValueOnce(new Error("the database is away"));
    expect(await request(client, "page:join", { pageId })).toEqual({ ok: false, retry: true });
    expect(roomsOf().members.size).toBe(0);
    expect((await request(client, "page:join", { pageId }))["ok"]).toBe(true);
    // Someone with no access is still refused, with the one bare answer.
    const outsider = await connect(world.b.owner, world.b.workspace.id);
    expect(await request(outsider, "page:join", { pageId })).toEqual({ ok: false });
  });

  it("a question that settles in time cancels its timer", async () => {
    const client = await connect(world.a.owner, world.a.workspace.id);
    await joinOk(client);
    expect(timers.filter((t) => t.afterMs === 10_000 && !t.cancelled)).toHaveLength(0);
    expect(timers.filter((t) => t.afterMs === 10_000).length).toBeGreaterThan(0);
  });
});

describe("a refused join does not touch a document it never entered", () => {
  it("an outsider's refused join does not drop the document another member is joining", async () => {
    const a = await connect(world.a.owner, world.a.workspace.id);
    const outsider = await connect(world.b.owner, world.b.workspace.id);
    const held = holdNextAcquireAfterBuild();
    const aJoin = request(a, "page:join", { pageId });
    await held.entered; // the document exists, A's socket is not in it yet

    expect(await request(outsider, "page:join", { pageId })).toEqual({ ok: false });
    expect(registry.getLiveDoc(pageId)).toBeDefined();
    expect(vi.mocked(registry.leaveLiveDoc)).not.toHaveBeenCalled();

    held.release();
    const joined = (await aJoin) as unknown as JoinAck;
    expect(joined.ok).toBe(true);
    expect(registry.getLiveDoc(pageId)?.epoch).toBe(joined.epoch);
    expect(await sendUpdate(a, joined.epoch, typeParagraph(docFrom(joined.state), "still here"))).toEqual(UPDATE_OK);
  });

  it("leaveLiveDoc for a socket that is not in the document changes nothing", async () => {
    const a = await connect(world.a.owner, world.a.workspace.id);
    await joinOk(a);
    await actualRegistry.leaveLiveDoc({} as never, pageId, "not-a-member-socket");
    expect(registry.getLiveDoc(pageId)).toBeDefined();
  });
});

describe.skipIf(!HAS_EE_TREE)("policy decisions leave the same audit row REST leaves", () => {
  const noSecondFactor = { fva: [5, -1], sid: null };
  const withSecondFactor = { fva: [5, 10], sid: null };

  async function setPolicy(mfaMode: string): Promise<void> {
    await prisma.companyAuthPolicy.upsert({
      where: { companyId: world.a.company.id },
      create: { companyId: world.a.company.id, ssoMode: "off", mfaMode },
      update: { ssoMode: "off", mfaMode },
    });
    __resetPolicyExistsCacheForTests();
  }

  const rows = () => prisma.authPolicyViolation.findMany({ where: { userId: world.a.owner.id } });

  it("a join refused by an enforced policy records one enforce row, through recordViolation", async () => {
    claimsByClerkId.set(world.a.owner.clerkId, noSecondFactor);
    const client = await connect(world.a.owner, world.a.workspace.id);
    await setPolicy("enforce");
    expect(await request(client, "page:join", { pageId })).toEqual({ ok: false });
    expect(recordViolation).toHaveBeenCalledTimes(1);
    // A page route names no company, so (as on REST) the row carries no company: "".
    expect(recordViolation).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      companyId: null,
      userId: world.a.owner.id,
      control: "mfa",
      mode: "enforce",
    });
    await waitFor(async () => (await rows()).length === 1, "the violation row");
    const written = await rows();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ companyId: "", control: "mfa", mode: "enforce" });
  });

  it("a join allowed under a warn decision records one warn row", async () => {
    await setPolicy("warn");
    claimsByClerkId.set(world.a.owner.clerkId, noSecondFactor);
    const client = await connect(world.a.owner, world.a.workspace.id);
    expect((await request(client, "page:join", { pageId }))["ok"]).toBe(true);
    expect(recordViolation).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordViolation).mock.calls[0]?.[2]).toMatchObject({ control: "mfa", mode: "warn" });
    await waitFor(async () => (await rows()).length === 1, "the violation row");
    expect(await rows()).toHaveLength(1);
  });

  it("a join that satisfies the policy records nothing", async () => {
    await setPolicy("enforce");
    claimsByClerkId.set(world.a.owner.clerkId, withSecondFactor);
    const client = await connect(world.a.owner, world.a.workspace.id);
    expect((await request(client, "page:join", { pageId }))["ok"]).toBe(true);
    expect(recordViolation).not.toHaveBeenCalled();
    expect(await rows()).toHaveLength(0);
  });

  it("an eviction for policy records one enforce row; a warn re-check that merely confirms records none", async () => {
    claimsByClerkId.set(world.a.owner.clerkId, noSecondFactor);
    const owner = await connect(world.a.owner, world.a.workspace.id);
    const joined = await joinOk(owner);
    expect(recordViolation).not.toHaveBeenCalled();

    await setPolicy("warn");
    clock += FIVE_MINUTES + 1000;
    expect(await sendUpdate(owner, joined.epoch, typeParagraph(docFrom(joined.state), "warned"))).toEqual(UPDATE_OK);
    expect(recordViolation).not.toHaveBeenCalled();

    await setPolicy("enforce");
    clock += FIVE_MINUTES + 1000;
    expect(await sendUpdate(owner, joined.epoch, typeParagraph(docFrom(joined.state), "enforced"))).toEqual({ ok: false, reason: "forbidden" });
    expect(recordViolation).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordViolation).mock.calls[0]?.[2]).toMatchObject({ control: "mfa", mode: "enforce", userId: world.a.owner.id });
  });
});
