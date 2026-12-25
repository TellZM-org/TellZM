/**
 * Spec 079, T012: `PUT /pages/:pageId/document`, the editor's save when the
 * live layer is off. Who may call it, the version rule, and the live-session
 * rule (R-D14): never while a live document of the page is in use, here or in
 * another process.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { Server } from "socket.io";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { normalizeBlock } from "@axon/page-doc";
import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";
import { SocketService } from "../../lib/socket-service.js";
import { setRealtimeSocketService } from "../../lib/realtime-slot.js";
import { seedTwoWorkspaces, setActingUser, teardownAuthzHarness, expectRefused, type TwoWorkspaceWorld } from "./authz-harness.js";
import { grantPermission } from "../../services/page/page-permission.service.js";
import {
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  getLiveDoc,
  projectNow,
  setLiveDeps,
} from "../../services/page/live/registry.js";
import { fenceKey } from "../../services/page/live/fence.js";
import { ClientDoc, ManualTime, makeDeps, testRedis } from "../../services/page/live/__tests__/live-test-kit.js";

let world: TwoWorkspaceWorld;
let app: FastifyInstance;
let io: Server;
let socketService: SocketService;
let redis: Redis;
let time: ManualTime;
let actingId = "";
let pageId = "";
let blockIds: string[] = [];

const TEXTS = ["one", "two", "three"];

async function rows() {
  return prisma.pageBlock.findMany({ where: { pageId }, orderBy: { position: "asc" } });
}

async function version(): Promise<number> {
  return (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).contentVersion;
}

/** The page as the editor would send it, the first block's text replaced. */
async function body(baseVersion: number, firstText = "edited") {
  const current = await rows();
  return {
    baseVersion,
    blocks: current.map((r, i) => {
      const block = normalizeBlock({ id: r.id, type: r.type, content: i === 0 ? firstText : r.plainText, props: {} });
      return { id: block.id, type: block.type, content: block.content, props: block.props, direction: block.direction };
    }),
  };
}

function put(payload: unknown, headers: Record<string, string> = {}) {
  return app.inject({ method: "PUT", url: `/pages/${pageId}/document`, payload: payload as object, headers });
}

function errorCode(res: { json(): unknown }): unknown {
  const parsed = res.json();
  return typeof parsed === "object" && parsed !== null && "error" in parsed
    ? (parsed as { error: { code: unknown } }).error.code
    : undefined;
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const page = await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "Doc", ownerId: world.a.owner.id } });
  pageId = page.id;
  blockIds = [];
  for (const [i, text] of TEXTS.entries()) {
    const canonical = normalizeBlock({ id: "x", type: "paragraph", content: `${world.secret} ${text}`, props: {} });
    const row = await prisma.pageBlock.create({
      data: { pageId, type: "paragraph", content: canonical.content as object, props: {}, position: i, direction: "auto", plainText: `${world.secret} ${text}`, createdById: world.a.owner.id },
    });
    blockIds.push(row.id);
  }
  // `limited` (a plain member) edits through a page grant; `member` has only the default view.
  const granted = await grantPermission(prisma, { pageId, subjectType: "user", subjectId: world.a.limited.id, level: "edit", grantedById: world.a.owner.id });
  if (!("data" in granted)) throw new Error("grant failed");

  redis = testRedis();
  time = new ManualTime();
  // Never attached to a server: nothing to close (its close() expects an engine).
  io = new Server();
  socketService = new SocketService(io);
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  app.decorate("socketService", socketService);
  setRealtimeSocketService(() => socketService);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = actingId ? await prisma.user.findUnique({ where: { id: actingId } }) : null;
    request.authKind = "clerk";
    // The current web client declares the page format on every request (spec 079 T106).
    request.headers[PAGE_FORMAT_HEADER] ??= PAGE_FORMAT;
  });
  await app.register(pagesRoute);
  await app.ready();
  actingId = world.a.limited.id;
  setActingUser(world.a.limited);
});

afterEach(async () => {
  setRealtimeSocketService(null);
  vi.restoreAllMocks();
  __resetLiveRegistryForTests();
  await app.close();
  await redis.quit();
});

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("PUT /pages/:pageId/document — who may call it", () => {
  it("a stranger (demo user of another sandbox) gets the 404 a missing page gets", async () => {
    actingId = world.demo.user.id;
    const before = await rows();
    expectRefused(await put(await body(await version())));
    expect(await rows()).toEqual(before);
  });

  it("a member of another workspace gets 404", async () => {
    actingId = world.b.owner.id;
    const before = await rows();
    expectRefused(await put(await body(await version())));
    expect(await rows()).toEqual(before);
  });

  it("a viewer gets 403 and nothing is written", async () => {
    actingId = world.a.member.id;
    const before = await rows();
    const res = await put(await body(await version()));
    expect(res.statusCode).toBe(403);
    expect(await rows()).toEqual(before);
  });

  it("an editor gets 200 {version}", async () => {
    const res = await put(await body(await version()));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ success: true, data: { version: await version() } });
  });

  it("a soft-deleted page answers 404", async () => {
    await prisma.page.update({ where: { id: pageId }, data: { deletedAt: new Date(), deletedById: world.a.owner.id } });
    const res = await put(await body(await version()));
    expect(res.statusCode).toBe(404);
  });
});

describe("PUT /pages/:pageId/document — the version rule", () => {
  it("a stale baseVersion answers 409 PAGE_VERSION_CONFLICT and the rows are unchanged", async () => {
    const v = await version();
    const stale = await body(v);
    await prisma.page.update({ where: { id: pageId }, data: { contentVersion: { increment: 1 } } });
    const before = await rows();
    const res = await put(stale);
    expect(res.statusCode, res.body).toBe(409);
    expect(errorCode(res)).toBe("PAGE_VERSION_CONFLICT");
    expect(await rows()).toEqual(before);
  });

  it("the current baseVersion replaces the rows, keeps the ids, and answers the stored contentVersion", async () => {
    const before = await version();
    const res = await put(await body(before, "replaced text"));
    expect(res.statusCode, res.body).toBe(200);
    const after = await rows();
    expect(after.map((r) => r.id)).toEqual(blockIds);
    expect(after[0]!.plainText).toBe("replaced text");
    const stored = await version();
    expect(stored).toBeGreaterThan(before);
    expect((res.json() as { data: { version: number } }).data.version).toBe(stored);
  });

  it("text the database cannot store (U+0000, a lone surrogate) is stored without it, not refused (fix round 3 of phases 10-11, R3)", async () => {
    const before = await version();
    const res = await put(await body(before, "a\u0000b \uD800c"));
    expect(res.statusCode, res.body).toBe(200);
    expect((await rows())[0]!.plainText).toBe("ab \uFFFDc");
  });

  it("content the row builder does not recognise answers 400 INVALID_BLOCK_CONTENT and nothing is written", async () => {
    const v = await version();
    const payload = await body(v);
    payload.blocks[1] = { ...payload.blocks[1]!, content: { type: "paragraph", content: [{ type: "notANode", text: "x" }] } };
    const before = await rows();
    const res = await put(payload);
    expect(res.statusCode, res.body).toBe(400);
    expect(errorCode(res)).toBe("INVALID_BLOCK_CONTENT");
    expect(await rows()).toEqual(before);
    expect(await version()).toBe(v);
  });

  it("the caller's own socket (X-Socket-Id) is left out of page:updated; the rest of the workspace room gets it", async () => {
    const emit = vi.spyOn(socketService, "emitToWorkspace");
    const res = await put(await body(await version()), { "x-socket-id": "socket-of-the-caller" });
    expect(res.statusCode, res.body).toBe(200);
    expect(emit.mock.calls).toEqual([[world.a.workspace.id, "page:updated", { pageId }, "socket-of-the-caller"]]);
  });
});

describe("PUT /pages/:pageId/document — never while a live document is in use", () => {
  it("a socket on the page's live document here: 409 PAGE_LIVE_SESSION, rows unchanged", async () => {
    const kit = makeDeps(redis, time);
    setLiveDeps(kit.deps);
    const acquired = await acquireLiveDoc(kit.deps, pageId);
    if (!("live" in acquired)) throw new Error("expected to own the page");
    acquired.live.sockets.add("socket-1");
    const before = await rows();
    const res = await put(await body(await version()));
    expect(res.statusCode, res.body).toBe(409);
    expect(errorCode(res)).toBe("PAGE_LIVE_SESSION");
    expect(await rows()).toEqual(before);
  });

  it("an idle live document here (lingering after the last socket) is projected and dropped, then the version rule applies", async () => {
    const kit = makeDeps(redis, time);
    setLiveDeps(kit.deps);
    const acquired = await acquireLiveDoc(kit.deps, pageId);
    if (!("live" in acquired)) throw new Error("expected to own the page");
    acquired.live.sockets.add("socket-1");
    acquired.live.sockets.delete("socket-1");

    const res = await put(await body(await version(), "after idle"));
    expect(res.statusCode, res.body).toBe(200);
    expect(getLiveDoc(pageId)).toBeUndefined();
    expect(await redis.get(fenceKey(pageId))).toBeNull();
    expect((await rows())[0]!.plainText).toBe("after idle");
  });

  it("an idle live document with unprojected typing: the typing is stored first, so a save read before it conflicts", async () => {
    const kit = makeDeps(redis, time);
    setLiveDeps(kit.deps);
    const acquired = await acquireLiveDoc(kit.deps, pageId);
    if (!("live" in acquired)) throw new Error("expected to own the page");
    const live = acquired.live;
    live.sockets.add("socket-1");
    const client = new ClientDoc(Y.encodeStateAsUpdate(live.ydoc));
    await applyClientUpdate(kit.deps, live, client.type(blockIds[1]!, " typed"), world.a.limited.id);
    live.sockets.delete("socket-1");
    const stale = await body(await version());

    const res = await put(stale);
    expect(res.statusCode, res.body).toBe(409);
    expect(errorCode(res)).toBe("PAGE_VERSION_CONFLICT");
    expect((await rows())[1]!.plainText).toBe(`${world.secret} two typed`);
    expect(getLiveDoc(pageId)).toBeUndefined();
  });

  it("another process holds the page's fence: 409 PAGE_LIVE_SESSION, rows unchanged", async () => {
    setLiveDeps(makeDeps(redis, time).deps);
    await redis.set(fenceKey(pageId), "another-process", "PX", 15_000);
    try {
      const before = await rows();
      const res = await put(await body(await version()));
      expect(res.statusCode, res.body).toBe(409);
      expect(errorCode(res)).toBe("PAGE_LIVE_SESSION");
      expect(await rows()).toEqual(before);
    } finally {
      await redis.del(fenceKey(pageId));
    }
  });
});

/** A row on another page, as a paste from that page would carry its id. */
async function rowOnPage(workspaceId: string, ownerId: string, text: string) {
  const other = await prisma.page.create({ data: { workspaceId, title: "Other", ownerId } });
  const canonical = normalizeBlock({ id: "x", type: "paragraph", content: text, props: {} });
  return prisma.pageBlock.create({
    data: { pageId: other.id, type: "paragraph", content: canonical.content as object, props: {}, position: 0, direction: "auto", plainText: text, createdById: ownerId },
  });
}

function detailsOf(res: { json(): unknown }): unknown {
  const parsed = res.json() as { error?: { details?: unknown } };
  return parsed.error?.details;
}

describe("PUT /pages/:pageId/document — block ids of other pages (fix round 1, I3)", () => {
  it("an id that is a row of another page (same workspace, then another workspace): 409 BLOCK_ID_TAKEN naming exactly that id, nothing written; a new id saves", async () => {
    const sameWorkspace = await rowOnPage(world.a.workspace.id, world.a.owner.id, "OTHER-PAGE-TEXT in A");
    const otherWorkspace = await rowOnPage(world.b.workspace.id, world.b.owner.id, "OTHER-PAGE-TEXT in B");
    for (const taken of [sameWorkspace, otherWorkspace]) {
      const before = await rows();
      const otherBefore = await prisma.pageBlock.findUniqueOrThrow({ where: { id: taken.id } });
      const payload = await body(await version());
      payload.blocks.push({ id: taken.id, type: "paragraph", content: normalizeBlock({ id: "x", type: "paragraph", content: "pasted", props: {} }).content, props: {}, direction: "auto" });

      const res = await put(payload);
      expect(res.statusCode, res.body).toBe(409);
      expect(errorCode(res)).toBe("BLOCK_ID_TAKEN");
      expect(detailsOf(res)).toEqual({ blockIds: [taken.id] });
      // says nothing about where the id is used
      expect(res.body).not.toContain(taken.pageId);
      expect(res.body).not.toContain("OTHER-PAGE-TEXT");
      expect(await rows()).toEqual(before);
      expect(await prisma.pageBlock.findUniqueOrThrow({ where: { id: taken.id } })).toEqual(otherBefore);

      payload.blocks[payload.blocks.length - 1]!.id = taken === sameWorkspace ? "b_0123456789abcdef0123456a" : "b_0123456789abcdef0123456b";
      const retry = await put(payload);
      expect(retry.statusCode, retry.body).toBe(200);
      expect((await rows()).map((r) => r.plainText)).toContain("pasted");
      await prisma.pageBlock.deleteMany({ where: { pageId, plainText: "pasted" } });
    }
  });

  it("an id taken by another page between the check and the write (a race) gets the same answer", async () => {
    const payload = await body(await version());
    const racedId = "b_aaaaaaaaaaaaaaaaaaaaaaaa";
    payload.blocks.push({ id: racedId, type: "paragraph", content: normalizeBlock({ id: "x", type: "paragraph", content: "new", props: {} }).content, props: {}, direction: "auto" });
    const before = await rows();
    const other = await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "Racer", ownerId: world.a.owner.id } });
    const transaction = prisma.$transaction.bind(prisma);
    vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (...args: Parameters<typeof prisma.$transaction>) => {
      await prisma.pageBlock.create({ data: { id: racedId, pageId: other.id, type: "paragraph", content: {}, props: {}, position: 0, createdById: world.a.owner.id } });
      return transaction(...args);
    });

    const res = await put(payload);
    expect(res.statusCode, res.body).toBe(409);
    expect(errorCode(res)).toBe("BLOCK_ID_TAKEN");
    expect(detailsOf(res)).toEqual({ blockIds: [racedId] });
    expect(await rows()).toEqual(before);
  });
});

describe("PUT /pages/:pageId/document — rows the editor holds opaque (fix round 1, I4)", () => {
  it("{id, opaque: true} keeps a row the document cannot hold as it is; only its position follows the document", async () => {
    const odd = blockIds[1]!;
    await prisma.pageBlock.update({ where: { id: odd }, data: { type: "" } });
    const oddBefore = await prisma.pageBlock.findUniqueOrThrow({ where: { id: odd } });
    const current = await rows();
    const first = current[0]!;
    const third = current[2]!;
    const paragraph = (id: string, text: string) => {
      const block = normalizeBlock({ id, type: "paragraph", content: text, props: {} });
      return { id, type: block.type, content: block.content, props: block.props, direction: block.direction };
    };

    const res = await put({ baseVersion: await version(), blocks: [{ id: odd, opaque: true }, paragraph(first.id, "changed"), paragraph(third.id, third.plainText)] });
    expect(res.statusCode, res.body).toBe(200);
    const after = await rows();
    expect(after.map((r) => r.id)).toEqual([odd, first.id, third.id]);
    expect(after[1]!.plainText).toBe("changed");
    const oddAfter = after[0]!;
    const { position: _p1, updatedAt: _u1, ...keptBefore } = oddBefore;
    const { position: _p2, updatedAt: _u2, ...keptAfter } = oddAfter;
    expect(keptAfter).toEqual(keptBefore);
    expect(oddAfter.position).toBe(0);
  });

  it("an opaque entry whose id is not a row of this page is ignored: nothing created, the other page's row untouched", async () => {
    const foreign = await rowOnPage(world.b.workspace.id, world.b.owner.id, "B's row");
    const foreignBefore = await prisma.pageBlock.findUniqueOrThrow({ where: { id: foreign.id } });
    const payload = await body(await version());
    const res = await put({ baseVersion: payload.baseVersion, blocks: [...payload.blocks, { id: foreign.id, opaque: true }, { id: "b_bbbbbbbbbbbbbbbbbbbbbbbb", opaque: true }] });
    expect(res.statusCode, res.body).toBe(200);
    expect((await rows()).map((r) => r.id)).toEqual(blockIds);
    expect(await prisma.pageBlock.findUniqueOrThrow({ where: { id: foreign.id } })).toEqual(foreignBefore);
    expect(await prisma.pageBlock.findUnique({ where: { id: "b_bbbbbbbbbbbbbbbbbbbbbbbb" } })).toBeNull();
  });

  it("an opaque entry with any other field is refused by the schema (400)", async () => {
    const res = await put({ baseVersion: await version(), blocks: [{ id: blockIds[0], opaque: true, type: "paragraph" }] });
    expect(res.statusCode, res.body).toBe(400);
  });
});

describe("block writes whose live document cannot store them (fix round 1, I1)", () => {
  it("PATCH of a block answers 503 PAGE_WRITE_PENDING while the database fails, and the change is stored once afterwards", async () => {
    // The database fails from the moment the operation is in the document (its page:update): the version a
    // replace records first is still written.
    let applied = false;
    const kit = makeDeps(redis, time, {
      pendingWriteWaitMs: 300,
      emitToPage: (_pageId, event) => {
        if (event === "page:update") applied = true;
      },
    });
    setLiveDeps(kit.deps);
    const acquired = await acquireLiveDoc(kit.deps, pageId);
    if (!("live" in acquired)) throw new Error("expected to own the page");
    acquired.live.sockets.add("socket-1");
    const transaction = prisma.$transaction.bind(prisma);
    const failing = vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      if (applied) throw new Error("database down");
      return transaction(...args);
    });

    const res = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[2]}`, payload: { content: { text: "pending" } } });
    expect(res.statusCode, res.body).toBe(503);
    expect(errorCode(res)).toBe("PAGE_WRITE_PENDING");

    failing.mockRestore();
    expect((await projectNow(kit.deps, acquired.live)).status).toBe("ok");
    expect((await rows()).filter((r) => r.plainText === "pending")).toHaveLength(1);
  });
});
