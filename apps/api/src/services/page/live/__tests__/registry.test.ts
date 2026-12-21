/**
 * Spec 079, task 10: the registry of live documents — loading, the fence,
 * crash-safe persistence, the drop after the last socket leaves, shutdown.
 * Real test database and Redis; time moves only through `ManualTime`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { blocksToDoc, docToYDoc, normalizeBlock, topLevelBlockIds } from "@axon/page-doc";
import { prisma } from "../../../../__tests__/setup.js";
import { updateBlock } from "../../page-block.service.js";
import { FENCE_RENEW_EVERY_MS, FENCE_TTL_MS, fenceKey } from "../fence.js";
import {
  DROP_AFTER_MS,
  FLUSH_PER_DOC_MS,
  LEASE_MARGIN_MS,
  LIVE_DOC_MAX_BYTES,
  LiveDocNotHeldError,
  LiveDocTooLargeError,
  PERSIST_AFTER_MS,
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  flushAllLiveDocs,
  getLiveDoc,
  leaveLiveDoc,
  projectNow,
  resetLiveDoc,
  type LiveDeps,
  type LiveDoc,
} from "../registry.js";
import { ClientDoc, ManualTime, browserId, makeDeps, rowsOf, seedPage, testRedis, versionOf } from "./live-test-kit.js";

// Snapshots are written on a debounce of their own; they are not what these tests look at.
vi.mock("../../../entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => null) };
});

let redis: Redis;
let time: ManualTime;

beforeEach(() => {
  redis = testRedis();
  time = new ManualTime();
});

afterEach(async () => {
  vi.restoreAllMocks();
  __resetLiveRegistryForTests();
  await redis.quit();
});

async function own(deps: LiveDeps, pageId: string): Promise<LiveDoc> {
  const acquired = await acquireLiveDoc(deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  return acquired.live;
}

function clientOf(live: LiveDoc): ClientDoc {
  return new ClientDoc(Y.encodeStateAsUpdate(live.ydoc));
}

async function collabState(pageId: string) {
  return prisma.pageCollabState.findUnique({ where: { pageId } });
}

describe("loading", () => {
  it("the first join builds from rows with a new random epoch and takes the fence", async () => {
    const { page, blockIds } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    expect(topLevelBlockIds(live.ydoc)).toEqual(blockIds);
    expect(live.projectedVersion).toBe(await versionOf(page.id));
    expect(live.workspaceId).toBe(page.workspaceId);
    expect(live.epoch).toMatch(/^[0-9a-f-]{36}$/);
    expect(await redis.get(fenceKey(page.id))).toBe(deps.processId);
    expect(getLiveDoc(page.id)).toBe(live);

    // a second acquire in the same process gets the same document
    expect(await acquireLiveDoc(deps, page.id)).toEqual({ live });
  });

  it("concurrent first acquires build once", async () => {
    const { page } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const [a, b] = await Promise.all([acquireLiveDoc(deps, page.id), acquireLiveDoc(deps, page.id)]);
    expect("live" in a && "live" in b && a.live === b.live).toBe(true);
  });

  it("a block-service write made while nobody holds the page changes contentVersion, and the next load rebuilds with a new epoch", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const first = await own(deps, page.id);
    first.sockets.add("s1");
    const client = clientOf(first);
    await applyClientUpdate(deps, first, client.type(blockIds[0]!, "!"), user.id);
    await leaveLiveDoc(deps, page.id, "s1");
    await time.advance(DROP_AFTER_MS);
    expect(getLiveDoc(page.id)).toBeUndefined();
    const state = await collabState(page.id);
    expect(state?.epoch).toBe(first.epoch);

    const v = await versionOf(page.id);
    await updateBlock(prisma, blockIds[1]!, { content: { text: "rest" }, updatedById: user.id });
    expect(await versionOf(page.id)).toBe(v + 1);

    const second = await own(deps, page.id);
    expect(second.epoch).not.toBe(first.epoch);
    expect(second.projectedVersion).toBe(v + 1);
    expect((await rowsOf(page.id))[1]!.plainText).toBe("rest");
  });

  it("a crash (registry gone without projecting, PageCollabState kept) recovers the unprojected edit with the same epoch", async () => {
    const { page, user, blockIds } = await seedPage();
    const a = makeDeps(redis, time);
    const live = await own(a.deps, page.id);
    await applyClientUpdate(a.deps, live, clientOf(live).type(blockIds[0]!, " saved"), user.id);
    await time.advance(1000); // the state is written at most 1 s after the edit
    const state = await collabState(page.id);
    expect(state?.epoch).toBe(live.epoch);
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one"); // not projected yet

    // the process dies: nothing projected, nothing released; the fence then expires
    __resetLiveRegistryForTests();
    await redis.del(fenceKey(page.id));

    const b = makeDeps(redis, time);
    const recovered = await own(b.deps, page.id);
    expect(recovered.epoch).toBe(live.epoch);
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one saved");
    expect(recovered.projectedVersion).toBe(await versionOf(page.id));
  });

  it.each([
    ["an empty epoch", { epoch: "" }],
    ["a state that does not decode", { state: Buffer.from([255, 254, 1, 2, 3]) }],
    ["a projectedVersion that differs from the page", { projectedVersion: -1 }],
  ])("a PageCollabState row with %s is not used: the document is built from rows with a new epoch", async (_label, patch) => {
    const { page, blockIds } = await seedPage();
    const stateDoc = docToYDoc(blocksToDoc([normalizeBlock({ id: "from-state", type: "paragraph", content: "state", props: {} })]));
    const base = { pageId: page.id, state: Buffer.from(Y.encodeStateAsUpdate(stateDoc)), epoch: "old-epoch", projectedVersion: await versionOf(page.id) };
    await prisma.pageCollabState.create({ data: { ...base, ...patch } });
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    expect(live.epoch).not.toBe("old-epoch");
    expect(live.epoch).not.toBe("");
    expect(topLevelBlockIds(live.ydoc)).toEqual(blockIds);
  });

  it("the same PageCollabState row without the defect is used, epoch kept", async () => {
    const { page } = await seedPage();
    const stateDoc = docToYDoc(blocksToDoc([normalizeBlock({ id: "from-state", type: "paragraph", content: "state", props: {} })]));
    await prisma.pageCollabState.create({
      data: { pageId: page.id, state: Buffer.from(Y.encodeStateAsUpdate(stateDoc)), epoch: "old-epoch", projectedVersion: await versionOf(page.id) },
    });
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    expect(live.epoch).toBe("old-epoch");
    // loaded, then projected: the state's block replaced the rows
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["state"]);
  });

  it("a missing page answers with an error and leaves no fence", async () => {
    const { deps } = makeDeps(redis, time);
    await expect(acquireLiveDoc(deps, "no-such-page")).rejects.toThrow();
    expect(await redis.get(fenceKey("no-such-page"))).toBeNull();
  });
});

describe("fence", () => {
  it("a second process gets {fenced:true} until the first releases, and takes over after the TTL when the first dies", async () => {
    const { page, user, blockIds } = await seedPage();
    const a = makeDeps(redis, time);
    const b = makeDeps(redis, time);
    const liveA = await own(a.deps, page.id);
    liveA.sockets.add("s1");
    expect(await acquireLiveDoc(b.deps, page.id)).toEqual({ fenced: true });

    // A releases on drop
    await leaveLiveDoc(a.deps, page.id, "s1");
    await time.advance(DROP_AFTER_MS);
    const liveB = await own(b.deps, page.id);
    expect(await redis.get(fenceKey(page.id))).toBe(b.deps.processId);
    expect(liveB.epoch).toBe(liveA.epoch); // loaded from the state A persisted

    // B dies holding it; until the key expires A is fenced, after that A takes over
    await applyClientUpdate(b.deps, liveB, clientOf(liveB).type(blockIds[0]!, "?"), user.id);
    await time.advance(1000);
    __resetLiveRegistryForTests();
    expect(await acquireLiveDoc(a.deps, page.id)).toEqual({ fenced: true });
    expect(await redis.pttl(fenceKey(page.id))).toBeLessThanOrEqual(15_000);
    await redis.del(fenceKey(page.id)); // the TTL ran out
    const again = await own(a.deps, page.id);
    expect(await redis.get(fenceKey(page.id))).toBe(a.deps.processId);
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one?");
    expect(again.epoch).toBe(liveB.epoch);
  });

  it("the fence is renewed every 5 s while the document is held", async () => {
    const { page } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    const renew = vi.spyOn(redis, "eval");
    await time.advance(4999);
    expect(renew).not.toHaveBeenCalled();
    await time.advance(1);
    expect(renew).toHaveBeenCalledTimes(1);
    await time.advance(10_000);
    expect(renew).toHaveBeenCalledTimes(3);
  });

  it("a Redis error on acquire is answered {fenced:true}", async () => {
    const { page } = await seedPage();
    const { deps } = makeDeps(redis, time);
    vi.spyOn(redis, "eval").mockRejectedValue(new Error("redis down"));
    expect(await acquireLiveDoc(deps, page.id)).toEqual({ fenced: true });
    expect(getLiveDoc(page.id)).toBeUndefined();
  });

  it("a renewal that finds the fence lost stops projection, resets the room and forgets the document", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps, emitted } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    const before = await rowsOf(page.id);
    await time.advance(4000);
    // an edit whose projection would run at 6 s; the fence is taken over before the renewal at 5 s
    await applyClientUpdate(deps, live, clientOf(live).type(blockIds[0]!, " orphan"), user.id);
    await redis.set(fenceKey(page.id), "someone-else", "PX", 15_000);
    await time.advance(1000);

    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(emitted.filter((e) => e.event === "page:reset")).toEqual([
      // a fresh epoch that names no document: every client re-joins (never null: the type does not allow it)
      { pageId: page.id, event: "page:reset", payload: { pageId: page.id, epoch: expect.any(String), reason: "external" } },
    ]);
    expect(await redis.get(fenceKey(page.id))).toBe("someone-else");
    await time.advance(30_000);
    expect(await rowsOf(page.id)).toEqual(before);
    expect(await projectNow(deps, live)).toEqual({ status: "ok", version: live.projectedVersion });
    expect(await rowsOf(page.id)).toEqual(before);
    await expect(applyClientUpdate(deps, live, clientOf(live).type(blockIds[0]!, "x"), user.id)).rejects.toThrow();
  });

  it("Redis unreachable for longer than the TTL makes the process give the document up", async () => {
    const { page } = await seedPage();
    const { deps, emitted } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    vi.spyOn(redis, "eval").mockRejectedValue(new Error("redis down"));
    await time.advance(10_000);
    expect(getLiveDoc(page.id)).toBe(live);
    await time.advance(5000);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(emitted.some((e) => e.event === "page:reset")).toBe(true);
  });
});

describe("lease", () => {
  it("the lease starts when a renewal is SENT, so a slow reply does not stretch it", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps, emitted } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    const client = clientOf(live);
    const original = redis.eval.bind(redis);
    // the renewal sent at 5 s is answered "owned" 4 s later; every renewal after it fails
    vi.spyOn(redis, "eval")
      .mockRejectedValue(new Error("redis down"))
      .mockImplementationOnce(async (...args) => {
        time.jump(4000);
        return original(...args);
      });
    const sentAt = time.now + FENCE_RENEW_EVERY_MS;
    const expiresAt = sentAt + FENCE_TTL_MS - LEASE_MARGIN_MS;
    await time.advance(expiresAt - 1 - time.now);
    await applyClientUpdate(deps, live, client.type(blockIds[0]!, "a"), user.id); // still within the lease
    await time.advance(1);
    await expect(applyClientUpdate(deps, live, client.type(blockIds[0]!, "b"), user.id)).rejects.toBeInstanceOf(LiveDocNotHeldError);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(emitted.filter((e) => e.event === "page:reset")).toEqual([
      { pageId: page.id, event: "page:reset", payload: { pageId: page.id, epoch: expect.any(String), reason: "external" } },
    ]);
  });

  it("after a clock jump past the TTL with no renewal, nothing is applied, projected or saved, and the room is told", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps, emitted } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    const before = await rowsOf(page.id);
    const v0 = await versionOf(page.id);
    const client = clientOf(live);
    await applyClientUpdate(deps, live, client.type(blockIds[0]!, " stalled"), user.id);
    // the event loop stalls: no timer ran, and the fence may belong to another process by now
    time.jump(FENCE_TTL_MS);
    await expect(applyClientUpdate(deps, live, client.type(blockIds[1]!, "x"), user.id)).rejects.toBeInstanceOf(LiveDocNotHeldError);
    await time.advance(PERSIST_AFTER_MS * 30);
    expect(await rowsOf(page.id)).toEqual(before);
    expect(await versionOf(page.id)).toBe(v0);
    expect(await collabState(page.id)).toBeNull();
    expect(getLiveDoc(page.id)).toBeUndefined();
    const resets = emitted.filter((e) => e.event === "page:reset");
    expect(resets).toHaveLength(1);
    expect(resets[0]!.payload).toEqual({ pageId: page.id, epoch: expect.any(String), reason: "external" });
    expect((resets[0]!.payload as { epoch: string }).epoch).not.toBe(live.epoch);
  });

  it("a stale owner's save does not overwrite the row a newer owner wrote", async () => {
    const { page, user, blockIds } = await seedPage();
    const a = makeDeps(redis, time);
    const b = makeDeps(redis, time);
    const liveA = await own(a.deps, page.id);
    liveA.sockets.add("sa");
    await applyClientUpdate(a.deps, liveA, clientOf(liveA).type(blockIds[0]!, " A1"), user.id);
    await time.advance(PERSIST_AFTER_MS); // A's state is saved
    expect(await collabState(page.id)).not.toBeNull();

    // A stalls without noticing; its fence runs out and B takes the page over
    await redis.del(fenceKey(page.id));
    const liveB = await own(b.deps, page.id);
    liveB.sockets.add("sb");
    expect(liveB).not.toBe(liveA);
    await applyClientUpdate(b.deps, liveB, clientOf(liveB).type(blockIds[2]!, " B"), user.id);
    // A, still within its own lease, takes one more edit; B's save is due first, then A's
    await applyClientUpdate(a.deps, liveA, clientOf(liveA).type(blockIds[1]!, " A-late"), user.id);
    await time.advance(PERSIST_AFTER_MS);

    const saved = new Y.Doc();
    Y.applyUpdate(saved, new Uint8Array((await collabState(page.id))!.state));
    const text = saved.getXmlFragment("default").toString();
    expect(text).toContain("three B");
    expect(text).not.toContain("A-late");
    // A found out and gave the document up; B still holds it
    expect(a.emitted.filter((e) => e.event === "page:reset")).toHaveLength(1);
    expect(getLiveDoc(page.id)).toBe(liveB);
    await expect(applyClientUpdate(a.deps, liveA, clientOf(liveA).type(blockIds[1]!, "x"), user.id)).rejects.toBeInstanceOf(LiveDocNotHeldError);
  });
});

describe("persistence", () => {
  it("PageCollabState is written at most 1 s after an update, with the epoch and projectedVersion", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    const client = clientOf(live);
    await applyClientUpdate(deps, live, client.type(blockIds[0]!, "a"), user.id);
    await time.advance(999);
    expect(await collabState(page.id)).toBeNull();
    await time.advance(1);
    const state = await collabState(page.id);
    expect(state).toMatchObject({ epoch: live.epoch, projectedVersion: live.projectedVersion });
    const restored = new Y.Doc();
    Y.applyUpdate(restored, new Uint8Array(state!.state));
    expect(Y.encodeStateVector(restored)).toEqual(Y.encodeStateVector(live.ydoc));

    // continuous typing still writes every second
    for (let i = 0; i < 4; i++) {
      await applyClientUpdate(deps, live, client.type(blockIds[0]!, "b"), user.id);
      await time.advance(300);
    }
    const later = await collabState(page.id);
    expect(later!.updatedAt.getTime()).toBeGreaterThanOrEqual(state!.updatedAt.getTime());
    const latest = new Y.Doc();
    Y.applyUpdate(latest, new Uint8Array(later!.state));
    expect(latest.getXmlFragment("default").toString()).toContain("oneab");
  });
});

describe("persistence: failures", () => {
  it("a failing save backs off 1 s, 2 s, 4 s ... up to 30 s, warns at most once a minute, and starts over after a success", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps, logLines } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    const start = time.now;
    const attempts: number[] = [];
    // State saves run in a transaction of their own (fix round 1, I2: bounded by the lease); the projection's has no options.
    const original = prisma.$transaction.bind(prisma);
    const failing = ((...args: unknown[]) => {
      const opts = args[1];
      if (typeof opts === "object" && opts !== null && "timeout" in opts) {
        attempts.push(time.now - start);
        return Promise.reject(new Error("database down"));
      }
      return (original as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as typeof prisma.$transaction;
    const create = vi.spyOn(prisma, "$transaction").mockImplementation(failing);
    await applyClientUpdate(deps, live, clientOf(live).type(blockIds[0]!, "x"), user.id);
    await time.advance(92_000);
    expect(attempts).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 62_000, 92_000]);
    expect(logLines.filter((l) => l.msg.includes("not saved"))).toHaveLength(2);

    create.mockRestore();
    await time.advance(30_000); // the next try succeeds
    expect(await collabState(page.id)).not.toBeNull();
    const savedAt = (await collabState(page.id))!.updatedAt.getTime();
    await applyClientUpdate(deps, live, clientOf(live).type(blockIds[0]!, "y"), user.id);
    await time.advance(PERSIST_AFTER_MS);
    expect((await collabState(page.id))!.updatedAt.getTime()).toBeGreaterThan(savedAt);
  });
});

describe("size ceiling", () => {
  it("updates Yjs keeps pending (a missing dependency) count toward the ceiling and the saved state never exceeds it", async () => {
    const { page, user } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    // a client whose first update never arrives: everything after it stays pending on the server
    const other = new Y.Doc();
    const text = other.getText("pending");
    const updates: Uint8Array[] = [];
    other.on("update", (update: Uint8Array) => updates.push(update));
    text.insert(0, "first");
    const chunk = "p".repeat(1536 * 1024);
    for (let i = 0; i < 8; i++) text.insert(text.length, chunk);
    const outcomes: string[] = [];
    for (const update of updates.slice(1)) {
      try {
        await applyClientUpdate(deps, live, update, user.id);
        outcomes.push("ok");
      } catch (err) {
        outcomes.push(err instanceof LiveDocTooLargeError ? "too_large" : "other");
      }
    }
    expect(outcomes).toContain("too_large");
    expect(outcomes).not.toContain("other");
    expect(outcomes.indexOf("too_large")).toBeGreaterThan(0);
    expect(Y.encodeStateAsUpdate(live.ydoc).byteLength).toBeLessThanOrEqual(LIVE_DOC_MAX_BYTES);
    await time.advance(PERSIST_AFTER_MS);
    const state = await collabState(page.id);
    expect(state).not.toBeNull();
    expect(state!.state.byteLength).toBeLessThanOrEqual(LIVE_DOC_MAX_BYTES);
  });

  it("an update that would take the document past 8 MiB is refused and not applied", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    expect(LIVE_DOC_MAX_BYTES).toBe(8 * 1024 * 1024);
    const client = clientOf(live);
    const chunk = "x".repeat(3 * 1024 * 1024);
    await applyClientUpdate(deps, live, client.type(blockIds[0]!, chunk), user.id);
    await applyClientUpdate(deps, live, client.type(blockIds[1]!, chunk), user.id);
    const sizeBefore = Y.encodeStateAsUpdate(live.ydoc).byteLength;
    const third = client.type(blockIds[2]!, chunk);
    await expect(applyClientUpdate(deps, live, third, user.id)).rejects.toBeInstanceOf(LiveDocTooLargeError);
    expect(Y.encodeStateAsUpdate(live.ydoc).byteLength).toBe(sizeBefore);
    // a small update still fits
    await applyClientUpdate(deps, live, new ClientDoc(Y.encodeStateAsUpdate(live.ydoc)).type(blockIds[2]!, "ok"), user.id);
  });
});

describe("leaving and dropping", () => {
  it("30 s after the last socket leaves the document is projected, persisted, released and forgotten", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    await applyClientUpdate(deps, live, clientOf(live).type(blockIds[0]!, " bye"), user.id);
    await leaveLiveDoc(deps, page.id, "s1");
    // the last leave projects at once
    await time.advance(0);
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one bye");
    await time.advance(DROP_AFTER_MS - 1);
    expect(getLiveDoc(page.id)).toBe(live);
    await time.advance(1);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(await redis.get(fenceKey(page.id))).toBeNull();
    expect((await collabState(page.id))?.projectedVersion).toBe(await versionOf(page.id));
  });

  it("an acquire of a document scheduled to drop cancels the drop", async () => {
    const { page } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    await leaveLiveDoc(deps, page.id, "s1");
    const [scheduled] = time.pending(DROP_AFTER_MS);
    expect(scheduled).toBeDefined();
    await own(deps, page.id);
    expect(scheduled!.cancelled).toBe(true);
    live.sockets.add("s2");
    await time.advance(DROP_AFTER_MS * 3);
    expect(getLiveDoc(page.id)).toBe(live);
  });

  it("a last-socket leave between an acquire resolving and its socket being added does not orphan or drop the document", async () => {
    const { page } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    // a second socket's acquire resolves...
    await own(deps, page.id);
    // ...the first leaves before the room adds the second, and the drop timer fires early
    await leaveLiveDoc(deps, page.id, "s1");
    for (const timer of time.pending(DROP_AFTER_MS)) {
      timer.fired = true;
      timer.run();
    }
    await time.advance(0);
    expect(getLiveDoc(page.id)).toBe(live);
    live.sockets.add("s2");
    await time.advance(DROP_AFTER_MS * 3);
    expect(getLiveDoc(page.id)).toBe(live);
  });

  it("an acquire whose socket is never added does not keep the document forever", async () => {
    const { page } = await seedPage();
    const { deps } = makeDeps(redis, time);
    await own(deps, page.id); // granted, never registered
    await time.advance(DROP_AFTER_MS * 2);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(await redis.get(fenceKey(page.id))).toBeNull();
  });

  it("leaveLiveDoc for a socket that is not in the document does nothing", async () => {
    const { page } = await seedPage();
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    await leaveLiveDoc(deps, page.id, "stranger");
    expect(time.pending(DROP_AFTER_MS)).toHaveLength(0);
    expect(live.sockets.has("s1")).toBe(true);
  });
});

describe("reset", () => {
  it("resetLiveDoc rebuilds from rows under a new epoch and tells the room", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps, emitted } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    const epoch = live.epoch;
    await applyClientUpdate(deps, live, clientOf(live).insertParagraph(0, browserId(), "discarded"), user.id);
    await resetLiveDoc(deps, page.id, "restore");
    expect(live.epoch).not.toBe(epoch);
    expect(topLevelBlockIds(live.ydoc)).toEqual(blockIds);
    // What the document held and no row did is kept as a page version first (fix round 2 of phases 10-11, R1).
    expect(emitted.filter((e) => e.event === "page:reset").map((e) => e.payload)).toEqual([
      { pageId: page.id, epoch: live.epoch, reason: "restore", dropped: "version" },
    ]);
    await time.advance(DROP_AFTER_MS);
    expect((await rowsOf(page.id)).map((r) => r.id)).toEqual(blockIds);
  });
});

describe("shutdown", () => {
  it("flushAllLiveDocs projects pending edits, persists, releases, and is idempotent", async () => {
    const one = await seedPage();
    const two = await seedPage(["x"]);
    const { deps } = makeDeps(redis, time);
    const liveOne = await own(deps, one.page.id);
    const liveTwo = await own(deps, two.page.id);
    liveOne.sockets.add("s1");
    liveTwo.sockets.add("s2");
    await applyClientUpdate(deps, liveOne, clientOf(liveOne).type(one.blockIds[0]!, " flushed"), one.user.id);
    await applyClientUpdate(deps, liveTwo, clientOf(liveTwo).type(two.blockIds[0]!, "y"), two.user.id);

    await Promise.all([flushAllLiveDocs(deps), flushAllLiveDocs(deps)]);
    await flushAllLiveDocs(deps);

    expect((await rowsOf(one.page.id))[0]!.plainText).toBe("one flushed");
    expect((await rowsOf(two.page.id))[0]!.plainText).toBe("xy");
    for (const [page, live] of [
      [one.page, liveOne],
      [two.page, liveTwo],
    ] as const) {
      expect(getLiveDoc(page.id)).toBeUndefined();
      expect(await redis.get(fenceKey(page.id))).toBeNull();
      expect(await collabState(page.id)).toMatchObject({ epoch: live.epoch, projectedVersion: await versionOf(page.id) });
    }
  });

  it("a flush whose projection does not finish in time persists the state and logs the page", async () => {
    const { page, user, blockIds } = await seedPage();
    const { deps, logLines } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    await applyClientUpdate(deps, live, clientOf(live).type(blockIds[0]!, " slow"), user.id);
    // the projection's database transaction hangs until the test lets it fail
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async () => {
      await gate;
      throw new Error("transaction aborted by the test");
    });
    const flushing = flushAllLiveDocs(deps);
    // The projection's transaction is the one held (the state save runs in a transaction of its own since fix round 1, I2).
    while (held.mock.calls.length === 0 || time.pending(FLUSH_PER_DOC_MS).length === 0) await new Promise((r) => setImmediate(r));
    await time.advance(FLUSH_PER_DOC_MS);
    await flushing;
    expect(logLines.some((l) => l.msg.includes("not projected") && l.obj["pageId"] === page.id)).toBe(true);
    const state = await collabState(page.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(state!.state));
    expect(doc.getXmlFragment("default").toString()).toContain("one slow");
    expect(getLiveDoc(page.id)).toBeUndefined();
    // The projection may still write: the fence is left to expire, not released (fix round 1 of phases 10-11, I2).
    expect(await redis.get(fenceKey(page.id))).toBe(deps.processId);
    expect(logLines.some((l) => l.msg.includes("fence left to expire"))).toBe(true);
    release();
  });
});
