/**
 * Spec 079, T011: block-service writes, version restore and template upgrade
 * while a page may be open in a live document. Real test database and Redis;
 * the live document's timers move only through `ManualTime` (test (h) waits in
 * real time for another process's fence).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import type { Prisma } from "@prisma/client";
import { Y_FRAGMENT, yDocToDoc, nodeToBlock, blockPlainText, topLevelBlockIds } from "@axon/page-doc";
import { prisma } from "../../../../__tests__/setup.js";
import * as blockService from "../../page-block.service.js";
import { saveDocument } from "../../page-document.service.js";
import { applyUpgrade } from "../../page-template-upgrade.service.js";
import { recordSnapshot, restoreSnapshot } from "../../../entity-snapshot/entity-snapshot.service.js";
import {
  CLIENT_ORIGIN,
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  dropIdleLiveDoc,
  getLiveDoc,
  projectNow,
  resetLiveDoc,
  setLiveDeps,
  setSocketAt,
  whenSettled,
  type LiveDoc,
} from "../registry.js";
import { FENCE_RENEW_EVERY_MS, FENCE_TTL_MS, fenceKey } from "../fence.js";
import { writeBesideLive, writeThroughLive } from "../server-ops.js";
import { newServerBlockId } from "../projection.js";
import { ClientDoc, ManualTime, makeDeps, rowsOf, seedPage, seedWorkspace, testRedis, versionOf } from "./live-test-kit.js";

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

const TEXTS = ["alpha one", "beta two", "gamma three"];

/** The page's live document of this process, with one socket on it, and the writers' deps pointed at it. */
async function open(pageId: string, overrides: Parameters<typeof makeDeps>[2] = {}) {
  const kit = makeDeps(redis, time, overrides);
  setLiveDeps(kit.deps);
  const acquired = await acquireLiveDoc(kit.deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  acquired.live.sockets.add("socket-1");
  const client = new ClientDoc(Y.encodeStateAsUpdate(acquired.live.ydoc));
  return { ...kit, live: acquired.live, client };
}

/** The top-level blocks of a live document as ids and text. */
function documentTexts(live: LiveDoc): Array<{ id: string | null; text: string }> {
  return yDocToDoc(live.ydoc).content.map((node) => {
    const block = nodeToBlock(node);
    return { id: block.id, text: blockPlainText(block) };
  });
}

async function snapshotsOf(pageId: string) {
  return prisma.entitySnapshot.findMany({ where: { entityType: "PAGE", entityId: pageId }, orderBy: { sequence: "asc" } });
}

function noticesIn(kit: { socketsEmitted: Array<{ socketIds: string[]; event: string; payload: unknown }> }) {
  return kit.socketsEmitted.filter((e) => e.event === "page:notice");
}

function unwrap<T>(result: { data: T } | { error: string; message: string }): T {
  if ("error" in result) throw new Error(`${result.error}: ${result.message}`);
  return result.data;
}

describe("block writes go through the page's live document", () => {
  it("(a) insert while someone types: the new row is returned, the room gets the update, the typing survives", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    await applyClientUpdate(kit.deps, kit.live, kit.client.type(blockIds[0]!, " typed"), user.id);
    kit.emitted.length = 0;

    const created = unwrap(await blockService.insertBlock(prisma, {
      pageId: page.id, type: "paragraph", content: { text: "inserted" }, position: 3, createdById: user.id,
    }));

    const rows = await rowsOf(page.id);
    expect(rows.map((r) => r.id)).toEqual([...blockIds, created.id]);
    expect(rows.find((r) => r.id === created.id)?.plainText).toBe("inserted");
    expect(rows[0]!.plainText).toBe("alpha one typed");
    expect(kit.emitted.some((e) => e.event === "page:update")).toBe(true);
    expect(documentTexts(kit.live).map((b) => b.text)).toEqual(["alpha one typed", "beta two", "gamma three", "inserted"]);
    expect(kit.live.projectedVersion).toBe(await versionOf(page.id));
  });

  it("(b) update of the block a socket's cursor is in: forced version first, text replaced, notice to that socket", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const other = await seedWorkspace("b");
    const kit = await open(page.id);
    setSocketAt(page.id, "socket-1", blockIds[1]!);
    const before = await snapshotsOf(page.id);

    unwrap(await blockService.updateBlock(prisma, blockIds[1]!, { content: { text: "replaced" }, updatedById: other.user.id }));

    const after = await snapshotsOf(page.id);
    const forced = after.filter((s) => !before.some((b) => b.id === s.id));
    expect(forced.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(forced[0]!.snapshot)).toContain("beta two");
    expect((await rowsOf(page.id))[1]!.plainText).toBe("replaced");
    expect(noticesIn(kit)).toEqual([
      { pageId: page.id, socketIds: ["socket-1"], event: "page:notice", payload: { pageId: page.id, blockId: blockIds[1], kind: "replaced", actorName: "User b" } },
    ]);
    // T084 item 2: the room's update names the replaced block, so a client does not take the replace for a move.
    const updates = kit.emitted.filter((e) => e.event === "page:update").map((e) => e.payload as Record<string, unknown>);
    expect(updates.filter((u) => u["replaced"] !== undefined).map((u) => u["replaced"])).toEqual([[blockIds[1]]]);
  });

  it("(c) delete: forced version first, then page:notice {kind: deleted}", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    setSocketAt(page.id, "socket-1", blockIds[2]!);
    const before = await snapshotsOf(page.id);

    unwrap(await blockService.deleteBlock(prisma, blockIds[2]!, user.id));

    const forced = (await snapshotsOf(page.id)).filter((s) => !before.some((b) => b.id === s.id));
    expect(JSON.stringify(forced[0]!.snapshot)).toContain("gamma three");
    expect((await rowsOf(page.id)).map((r) => r.id)).toEqual(blockIds.slice(0, 2));
    expect(noticesIn(kit).map((n) => n.payload)).toEqual([{ pageId: page.id, blockId: blockIds[2], kind: "deleted", actorName: "User ws" }]);
  });

  it("(d) move: forced version first, then page:notice {kind: moved}", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    setSocketAt(page.id, "socket-1", blockIds[0]!);
    const before = await snapshotsOf(page.id);

    unwrap(await blockService.moveBlockAt(prisma, page.id, 0, 2, user.id));

    expect((await snapshotsOf(page.id)).length).toBeGreaterThan(before.length);
    expect((await rowsOf(page.id)).map((r) => r.id)).toEqual([blockIds[1], blockIds[2], blockIds[0]]);
    expect(noticesIn(kit).map((n) => n.payload)).toEqual([{ pageId: page.id, blockId: blockIds[0], kind: "moved", actorName: "User ws" }]);
    // A move re-creates the block as a copy of itself: it is not named as replaced (T084 item 2).
    const updates = kit.emitted.filter((e) => e.event === "page:update").map((e) => e.payload as Record<string, unknown>);
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.every((u) => u["replaced"] === undefined)).toBe(true);
  });

  it("a socket whose cursor is elsewhere, or that is not in the room, gets no notice", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    setSocketAt(page.id, "socket-1", blockIds[0]!);
    setSocketAt(page.id, "socket-gone", blockIds[1]!);
    unwrap(await blockService.updateBlock(prisma, blockIds[1]!, { content: { text: "x" }, updatedById: user.id }));
    expect(noticesIn(kit)).toEqual([]);
  });

  it("update_block_by_index on a live page whose rows are behind addresses the block the person sees (T076 re-review R2)", async () => {
    const { page, user, blockIds } = await seedPage(["first"]);
    const divider = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "divider", content: { type: "horizontalRule" }, props: {}, position: 1, direction: "auto", plainText: "", createdById: user.id },
    });
    await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "third" }] }, props: {}, position: 2, direction: "auto", plainText: "third", createdById: user.id },
    });
    const kit = await open(page.id);
    // The person inserts a paragraph at the top; it is not projected yet (the rows still read first, divider, third).
    await applyClientUpdate(kit.deps, kit.live, kit.client.insertParagraph(0, newServerBlockId(), "mine"), user.id);
    expect((await rowsOf(page.id)).map((r) => r.type)).toEqual(["paragraph", "divider", "paragraph"]);

    unwrap(await blockService.updateBlockAt(prisma, page.id, 1, { content: { text: "hit" }, updatedById: user.id }));
    expect(documentTexts(kit.live).map((b) => b.text)).toEqual(["mine", "hit", "", "third"]);
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: blockIds[0]! } })).plainText).toBe("hit");
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: divider.id } })).type).toBe("divider");
  });

  it("(e) update_block_by_index and move_block address the same block before and after a live session opens", async () => {
    // Two rows share a position; the later-created one has the earlier createdAt: the load order decides.
    async function seedTie() {
      const seeded = await seedPage(["first", "second"]);
      const early = await prisma.pageBlock.create({
        data: { pageId: seeded.page.id, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "tie early" }] }, props: {}, position: 1, direction: "auto", plainText: "tie early", createdById: seeded.user.id, createdAt: new Date("2020-01-01T00:00:00Z") },
      });
      return { ...seeded, early };
    }
    // Load order: first(0), tie early(1, 2020), second(1, now) → index 1 is "tie early".
    const direct = await seedTie();
    unwrap(await blockService.updateBlockAt(prisma, direct.page.id, 1, { content: { text: "hit" }, updatedById: direct.user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: direct.early.id } })).plainText).toBe("hit");

    const live = await seedTie();
    await open(live.page.id);
    unwrap(await blockService.updateBlockAt(prisma, live.page.id, 1, { content: { text: "hit" }, updatedById: live.user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: live.early.id } })).plainText).toBe("hit");

    __resetLiveRegistryForTests();
    const directMove = await seedTie();
    unwrap(await blockService.moveBlockAt(prisma, directMove.page.id, 1, 0, directMove.user.id));
    expect((await rowsOf(directMove.page.id))[0]!.id).toBe(directMove.early.id);

    const liveMove = await seedTie();
    await open(liveMove.page.id);
    unwrap(await blockService.moveBlockAt(prisma, liveMove.page.id, 1, 0, liveMove.user.id));
    expect((await rowsOf(liveMove.page.id))[0]!.id).toBe(liveMove.early.id);
  });

  it("(g) with nobody on the page, every writer writes rows exactly as with the live layer off", async () => {
    async function run(withLiveDeps: boolean) {
      const { page, user, blockIds } = await seedPage(TEXTS);
      __resetLiveRegistryForTests();
      if (withLiveDeps) setLiveDeps(makeDeps(redis, time).deps);
      const v0 = await versionOf(page.id);
      const inserted = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "new" }, createdById: user.id }));
      unwrap(await blockService.updateBlock(prisma, blockIds[0]!, { content: { text: "changed" }, updatedById: user.id }));
      unwrap(await blockService.reorderBlocks(prisma, page.id, [{ id: inserted.id, position: 0.5 }], user.id));
      unwrap(await blockService.batchMutate(prisma, page.id, [{ op: "update", blockId: blockIds[1]!, data: { content: { text: "batched" } } }], user.id));
      unwrap(await blockService.deleteBlock(prisma, blockIds[2]!, user.id));
      const rows = (await rowsOf(page.id)).map((r) => ({ plainText: r.plainText, type: r.type, content: r.content, props: r.props, position: r.position, parentBlockId: r.parentBlockId, direction: r.direction }));
      return { rows, versions: (await versionOf(page.id)) - v0 };
    }
    const off = await run(false);
    const kit = makeDeps(redis, time);
    const on = await run(true);
    expect(on).toEqual(off);
    expect(kit.emitted).toEqual([]);
  });

  it("(h) another process holds the page's fence: the write waits, then writes rows directly within about 5 s", async () => {
    const { page, user } = await seedPage(TEXTS);
    setLiveDeps(makeDeps(redis, time).deps);
    await redis.set(fenceKey(page.id), "another-process", "PX", 15_000);
    try {
      const started = Date.now();
      const created = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "late" }, createdById: user.id }));
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(4_500);
      expect(waited).toBeLessThan(8_000);
      expect((await rowsOf(page.id)).map((r) => r.id)).toContain(created.id);
    } finally {
      await redis.del(fenceKey(page.id));
    }
  }, 20_000);

  it("(i) no writer stores a parent, live or not", async () => {
    for (const live of [false, true]) {
      const { page, user, blockIds } = await seedPage(TEXTS);
      __resetLiveRegistryForTests();
      if (live) await open(page.id);
      const parent = blockIds[0]!;
      unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "child" }, parentBlockId: parent, createdById: user.id }));
      unwrap(await blockService.insertBlocks(prisma, { pageId: page.id, blocks: [{ type: "paragraph", content: { text: "kids" } }], parentBlockId: parent, createdById: user.id }));
      unwrap(await blockService.updateBlock(prisma, blockIds[1]!, { parentBlockId: parent, updatedById: user.id }));
      unwrap(await blockService.reorderBlocks(prisma, page.id, [{ id: blockIds[2]!, parentBlockId: parent, position: 9 }], user.id));
      unwrap(await blockService.batchMutate(prisma, page.id, [{ op: "insert", data: { type: "paragraph", content: { text: "b" }, parentBlockId: parent, position: 20 } }], user.id));
      const rows = await rowsOf(page.id);
      expect(rows.length).toBe(6);
      expect(rows.filter((r) => r.parentBlockId !== null)).toEqual([]);
    }
  });

  it("several operations in one call are one unit: a refused one leaves nothing applied", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    const v0 = await versionOf(page.id);
    kit.emitted.length = 0;
    const result = await blockService.batchMutate(prisma, page.id, [
      { op: "insert", data: { type: "paragraph", content: { text: "would be new" }, position: 10 } },
      { op: "update", blockId: blockIds[0]!, data: { type: "paragraph", content: { type: "paragraph", content: [{ type: "unknownNode" }] } } },
    ], user.id);
    expect("error" in result && result.error).toBe("INVALID_BLOCK_CONTENT");
    expect(await versionOf(page.id)).toBe(v0);
    expect(kit.emitted.filter((e) => e.event === "page:update")).toEqual([]);
    expect(documentTexts(kit.live).map((b) => b.text)).toEqual(TEXTS);
  });

  it("content the row builder refuses is refused before it reaches the live document", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id);
    kit.emitted.length = 0;
    const result = await blockService.insertBlock(prisma, { pageId: page.id, type: "", content: {}, createdById: user.id });
    expect("error" in result && result.error).toBe("INVALID_BLOCK_CONTENT");
    expect(kit.emitted).toEqual([]);
    expect(documentTexts(kit.live).length).toBe(3);
  });
});

describe("writeThroughLive", () => {
  it("answers applied once the operation is in the document and in the rows; no_live_doc when there is no live document here", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = makeDeps(redis, time);
    const block = { id: "b_0123456789abcdef01234567", type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "via op" }] }, props: {}, direction: "auto" as const };
    expect(await writeThroughLive(kit.deps, page.id, { op: "insert", index: 0, block }, { id: user.id, name: "U" })).toBe("no_live_doc");
    expect((await rowsOf(page.id)).length).toBe(3);

    const opened = await open(page.id);
    expect(await writeThroughLive(opened.deps, page.id, { op: "insert", index: 0, block }, { id: user.id, name: "U" })).toBe("applied");
    expect((await rowsOf(page.id))[0]).toMatchObject({ id: block.id, plainText: "via op" });
    expect(documentTexts(opened.live)[0]).toEqual({ id: block.id, text: "via op" });
  });
});

describe("lock order and lost writes", () => {
  it("concurrent writes through the live document, typing and projections all finish (no deadlock)", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    const work = Promise.all([
      blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "i1" }, createdById: user.id }),
      blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "i2" }, position: 0.5, createdById: user.id }),
      blockService.updateBlock(prisma, blockIds[1]!, { content: { text: "u1" }, updatedById: user.id }),
      blockService.batchMutate(prisma, page.id, [{ op: "insert", data: { type: "paragraph", content: { text: "b1" }, position: 10 } }], user.id),
      blockService.reorderBlocks(prisma, page.id, [{ id: blockIds[2]!, position: -1 }], user.id),
      applyClientUpdate(kit.deps, kit.live, kit.client.type(blockIds[0]!, "!"), user.id).then(() => projectNow(kit.deps, kit.live)),
      blockService.swapBlocksAt(prisma, page.id, 0, 1, user.id),
    ]);
    const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 10_000).unref());
    const outcome = await Promise.race([work.then(() => "done" as const), timeout]);
    expect(outcome).toBe("done");
    const texts = (await rowsOf(page.id)).map((r) => r.plainText);
    for (const text of ["i1", "i2", "u1", "b1"]) expect(texts).toContain(text);
    expect(kit.live.projectedVersion).toBe(await versionOf(page.id));
  }, 20_000);

  it("a write the live document loses before the rows take it (reset by another writer) is made once, directly", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id);
    // Another writer moved the page on: the next pass conflicts and the document is reset from the rows.
    await prisma.page.update({ where: { id: page.id }, data: { contentVersion: { increment: 1 } } });

    const created = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "kept once" }, createdById: user.id }));

    const rows = await rowsOf(page.id);
    expect(rows.filter((r) => r.plainText === "kept once").map((r) => r.id)).toEqual([created.id]);
    expect(kit.emitted.some((e) => e.event === "page:reset" && (e.payload as { reason: string }).reason === "external")).toBe(true);
    // The document was rebuilt from the rows that now hold the write.
    expect(documentTexts(kit.live).filter((b) => b.text === "kept once").length).toBe(1);
    expect(kit.live.projectedVersion).toBe(await versionOf(page.id));
  });

  it("dropIdleLiveDoc keeps the document when a join arrives while it is being dropped", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let live: LiveDoc | undefined;
    // The pass's broadcast runs inside the drop's projection: a socket joins right then.
    const kit = await open(page.id, { pageUpdated: () => void live?.sockets.add("socket-late") });
    live = kit.live;
    await applyClientUpdate(kit.deps, kit.live, kit.client.type(blockIds[0]!, "?"), user.id);
    kit.live.sockets.delete("socket-1");

    expect(await dropIdleLiveDoc(kit.deps, page.id)).toBe(false);
    expect(getLiveDoc(page.id)).toBe(kit.live);
    expect(kit.live.sockets.has("socket-late")).toBe(true);
  });

  it("dropIdleLiveDoc projects and drops a document nobody is on", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    await applyClientUpdate(kit.deps, kit.live, kit.client.type(blockIds[0]!, "?"), user.id);
    kit.live.sockets.delete("socket-1");
    expect(await dropIdleLiveDoc(kit.deps, page.id)).toBe(true);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect((await rowsOf(page.id))[0]!.plainText).toBe("alpha one?");
    expect(await redis.get(fenceKey(page.id))).toBeNull();
  });
});

describe("a write another pass stored is never made again (fix round 2, N1-N3)", () => {
  /**
   * `$transaction` fails for the first pass (call 1); `then` runs right after that failure (outside the pass);
   * call 2 is `second` (default: the real call); later calls are real.
   */
  function failFirstPass(opts: { then?: () => void | Promise<void>; second?: () => Promise<never> } = {}) {
    const transaction = prisma.$transaction.bind(prisma);
    let calls = 0;
    return vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      calls++;
      if (calls === 1) {
        if (opts.then) setTimeout(() => void opts.then!(), 0);
        throw new Error("database down");
      }
      if (calls === 2 && opts.second) return opts.second();
      return transaction(...args);
    });
  }
  const rowsWith = async (pageId: string, text: string) => (await rowsOf(pageId)).filter((r) => r.plainText === text);

  it("(1) the idle drop's pass stores the insert and forgets the document during the wait: success, one row", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 3_000 });
    kit.live.sockets.delete("socket-1");
    let dropped: Promise<boolean> | null = null;
    failFirstPass({ then: () => void (dropped = dropIdleLiveDoc(kit.deps, page.id)) });

    const created = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "stored once" }, createdById: user.id }));
    expect(await dropped).toBe(true);
    expect((await rowsWith(page.id, "stored once")).map((r) => r.id)).toEqual([created.id]);
  });

  it("(2) another pass stores the insert and another writer resets the document during the wait: success, one row", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 3_000 });
    let resetDone: Promise<void> | null = null;
    failFirstPass({
      then: () =>
        void (resetDone = (async () => {
          await projectNow(kit.deps, kit.live);
          await resetLiveDoc(kit.deps, page.id, "external");
        })()),
    });

    const created = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "stored once" }, createdById: user.id }));
    await resetDone;
    expect((await rowsWith(page.id, "stored once")).map((r) => r.id)).toEqual([created.id]);
    expect(kit.emitted.filter((e) => e.event === "page:reset")).toHaveLength(1);
  });

  it("(3) the document is dropped without any commit during the wait: the direct path writes it, one row", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 3_000 });
    // The lease runs out: the next pass gives the document up before writing anything.
    failFirstPass({ then: () => time.jump(FENCE_TTL_MS) });

    const created = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "direct once" }, createdById: user.id }));
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect((await rowsWith(page.id, "direct once")).map((r) => r.id)).toEqual([created.id]);
    expect(kit.live.projectedVersion).toBeLessThan(await versionOf(page.id));
  });

  it("(4) at the bound with the document gone: never PAGE_WRITE_PENDING; the direct path writes it once", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 300 });
    // The retry pass hangs past the bound and fails; while it runs, another process takes the fence.
    failFirstPass({
      second: async () => {
        setTimeout(() => {
          void (async () => {
            await redis.set(fenceKey(page.id), "another-process");
            await time.advance(FENCE_RENEW_EVERY_MS);
          })();
        }, 0);
        await new Promise((resolve) => setTimeout(resolve, 600));
        throw new Error("database down");
      },
    });

    const result = await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "not lost" }, createdById: user.id });
    expect("error" in result ? result.error : "ok").not.toBe("PAGE_WRITE_PENDING");
    const created = unwrap(result);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect((await rowsWith(page.id, "not lost")).map((r) => r.id)).toEqual([created.id]);
  });

  it("(5) a pass that hangs: the answer (PAGE_WRITE_PENDING) arrives within the bound plus a margin; stored once later", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 300 });
    let release: () => void = () => undefined;
    failFirstPass({
      second: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
          setTimeout(resolve, 5_000);
        });
        throw new Error("database down");
      },
    });

    const started = Date.now();
    const result = await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "later" }, createdById: user.id });
    const elapsed = Date.now() - started;
    expect(result).toEqual({ error: "PAGE_WRITE_PENDING", message: expect.stringContaining("do not send it again") });
    expect(elapsed).toBeLessThan(300 + 1_500);

    release();
    await whenSettled(kit.live);
    expect((await projectNow(kit.deps, kit.live)).status).toBe("ok");
    expect(await rowsWith(page.id, "later")).toHaveLength(1);
  });

  it("a pass that throws while another was asked for runs that follow-up pass at once, not at the retry timer (N2)", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    await applyClientUpdate(kit.deps, kit.live, kit.client.type(blockIds[0]!, "!"), user.id);
    const transaction = prisma.$transaction.bind(prisma);
    let calls = 0;
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      calls++;
      if (calls === 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        throw new Error("database down");
      }
      return transaction(...args);
    });
    const first = projectNow(kit.deps, kit.live);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = projectNow(kit.deps, kit.live); // asked while the first runs: one follow-up pass is promised
    await Promise.allSettled([first, second]);
    expect(calls).toBeGreaterThan(1); // the follow-up pass ran (its version snapshot may add a call); no timer was advanced
    expect((await rowsOf(page.id))[0]!.plainText).toBe(`${TEXTS[0]}!`);
  });
});

describe("a write lost to a reset is never reported as stored (fix round 3, N5)", () => {
  const rowsWith = async (pageId: string, text: string) => (await rowsOf(pageId)).filter((r) => r.plainText === text);
  /** The rows change under the live document (another writer): its next pass meets a conflict and resets. */
  const bumpVersion = (pageId: string) => prisma.page.update({ where: { id: pageId }, data: { contentVersion: { increment: 1 } } });

  it("(1) A's pass fails; a conflict resets the document; B is applied and stored: A takes the direct path, one row each", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 3_000 });
    const transaction = prisma.$transaction.bind(prisma);
    let calls = 0;
    let during: Promise<void> | null = null;
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      calls++;
      if (calls === 1) {
        during = (async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          await bumpVersion(page.id);
          await projectNow(kit.deps, kit.live); // conflict: reset from the rows, A is gone
          unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "B" }, createdById: user.id }));
        })();
        throw new Error("database down");
      }
      return transaction(...args);
    });

    const a = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "A" }, createdById: user.id }));
    await during;
    expect((await rowsWith(page.id, "A")).map((r) => r.id)).toEqual([a.id]);
    expect(await rowsWith(page.id, "B")).toHaveLength(1);
  });

  it("(2) A's own pass conflicts and resets while B is queued: A takes the direct path, one row each", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id);
    const transaction = prisma.$transaction.bind(prisma);
    let calls = 0;
    const queued: { b?: ReturnType<typeof blockService.insertBlock> } = {};
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      calls++;
      if (calls === 1) {
        // A's pass: B arrives (and waits for this pass), then the rows change under the document.
        queued.b = blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "B" }, createdById: user.id });
        await new Promise((resolve) => setTimeout(resolve, 50));
        await bumpVersion(page.id);
      }
      return transaction(...args);
    });

    const a = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "A" }, createdById: user.id }));
    unwrap(await queued.b!);
    expect(kit.emitted.some((e) => e.event === "page:reset")).toBe(true);
    expect((await rowsWith(page.id, "A")).map((r) => r.id)).toEqual([a.id]);
    expect(await rowsWith(page.id, "B")).toHaveLength(1);
  });

  it("(3) during A's wait: A is stored, the document is reset, B is stored: A is stored, one row (guards a single stored value)", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 3_000 });
    const transaction = prisma.$transaction.bind(prisma);
    let calls = 0;
    let during: Promise<void> | null = null;
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      calls++;
      if (calls === 1) {
        during = (async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          await projectNow(kit.deps, kit.live); // stores A
          await resetLiveDoc(kit.deps, page.id, "external");
          unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "B" }, createdById: user.id }));
        })();
        throw new Error("database down");
      }
      return transaction(...args);
    });

    const a = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "A" }, createdById: user.id }));
    await during;
    expect((await rowsWith(page.id, "A")).map((r) => r.id)).toEqual([a.id]);
    expect(await rowsWith(page.id, "B")).toHaveLength(1);
  });

  it("(4) a pass that commits `unchanged` (the rows already hold the document it read) counts as stored", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 3_000 });
    const transaction = prisma.$transaction.bind(prisma);
    let calls = 0;
    let undone: Promise<void> | null = null;
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      calls++;
      if (calls === 1) {
        // A's pass fails; then the person removes the block A inserted: the next pass finds the rows equal.
        undone = (async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          const client = new ClientDoc(Y.encodeStateAsUpdate(kit.live.ydoc));
          const inserted = topLevelBlockIds(kit.live.ydoc).find((id) => id !== null && !(blockIdsOf.has(id)))!;
          await applyClientUpdate(kit.deps, kit.live, client.deleteBlock(inserted), user.id);
        })();
        throw new Error("database down");
      }
      return transaction(...args);
    });
    const blockIdsOf = new Set((await rowsOf(page.id)).map((r) => r.id));
    const before = await versionOf(page.id);

    const result = await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "A" }, createdById: user.id });
    await undone;
    // Stored: the rows hold what the document became, so nothing is made again. The insert's own answer reads
    // the new row, which the person removed: "Block not found", never a second write through the direct path.
    expect(result).toEqual({ error: "NOT_FOUND", message: "Block not found" });
    expect(await rowsWith(page.id, "A")).toHaveLength(0);
    expect(await versionOf(page.id)).toBe(before);
  });
});

describe("a server write whose projection fails (fix round 1, I1)", () => {
  it("one failing pass, then a good one: the write succeeds once and the row is written once", async () => {
    const { page, user } = await seedPage(TEXTS);
    const kit = await open(page.id, { pendingWriteWaitMs: 3_000 });
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("database down"));

    const result = await blockService.insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "stored once" }, createdById: user.id });
    const created = unwrap(result);
    expect((await rowsOf(page.id)).filter((r) => r.plainText === "stored once").map((r) => r.id)).toEqual([created.id]);
    expect(documentTexts(kit.live).filter((b) => b.text === "stored once")).toHaveLength(1);
  });

  it("every pass failing within the bound: PAGE_WRITE_PENDING; the change stays on the page and is stored once when the database is back", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    // The database fails from the moment the operation is in the document: the version a replace records first is written.
    let applied = false;
    const pageEvents: string[] = [];
    const kit = await open(page.id, {
      pendingWriteWaitMs: 600,
      emitToPage: (_pageId, event) => {
        pageEvents.push(event);
        if (event === "page:update") applied = true;
      },
    });
    const transaction = prisma.$transaction.bind(prisma);
    const failing = vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      if (applied) throw new Error("database down");
      return transaction(...args);
    });
    setSocketAt(page.id, "socket-1", blockIds[1]!);

    const result = await blockService.updateBlock(prisma, blockIds[1]!, { content: { text: "pending text" }, updatedById: user.id });
    expect(result).toEqual({ error: "PAGE_WRITE_PENDING", message: expect.stringContaining("do not send it again") });
    // Not undone, not reset: people see it, and the one at that block is told.
    expect(documentTexts(kit.live)[1]!.text).toBe("pending text");
    expect(pageEvents).toContain("page:update");
    expect(pageEvents).not.toContain("page:reset");
    expect(noticesIn(kit).map((n) => (n.payload as { kind: string }).kind)).toEqual(["replaced"]);

    failing.mockRestore();
    expect((await projectNow(kit.deps, kit.live)).status).toBe("ok");
    const rows = await rowsOf(page.id);
    expect(rows.filter((r) => r.plainText === "pending text")).toHaveLength(1);
    expect(rows).toHaveLength(3);
  });

  it("every writer gives the same answer: insertBlocks and batch, and delete, reorder and move once their operation is in the document", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    // From the moment an operation reaches the document (its page:update), every database transaction fails:
    // a replace, delete or move first records a version, which must still work.
    let applied = false;
    const kit = await open(page.id, {
      pendingWriteWaitMs: 300,
      emitToPage: (_pageId, event) => {
        if (event === "page:update") applied = true;
      },
    });
    const transaction = prisma.$transaction.bind(prisma);
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      if (applied) throw new Error("database down");
      return transaction(...args);
    });
    const pending = { error: "PAGE_WRITE_PENDING", message: expect.any(String) };
    const each = async <T>(write: () => Promise<T>): Promise<T> => {
      applied = false;
      const out = await write();
      // the document holds the operation; the next pass, with the database back, stores it
      applied = false;
      expect((await projectNow(kit.deps, kit.live)).status).toBe("ok");
      return out;
    };
    expect(await each(() => blockService.insertBlocks(prisma, { pageId: page.id, blocks: [{ type: "paragraph", content: { text: "c" } }], createdById: user.id }))).toEqual(pending);
    expect(await each(() => blockService.batchMutate(prisma, page.id, [{ op: "insert", data: { type: "paragraph", content: { text: "b" }, position: 9 } }], user.id))).toEqual(pending);
    expect(await each(() => blockService.reorderBlocks(prisma, page.id, [{ id: blockIds[2]!, position: -1 }], user.id))).toEqual(pending);
    expect(await each(() => blockService.moveBlockAt(prisma, page.id, 0, 1, user.id))).toEqual(pending);
    expect(await each(() => blockService.deleteBlock(prisma, blockIds[1]!, user.id))).toEqual(pending);
    const texts = (await rowsOf(page.id)).map((r) => r.plainText);
    expect(texts.filter((t) => t === "c")).toHaveLength(1);
    expect(texts.filter((t) => t === "b")).toHaveLength(1);
    expect(texts).not.toContain("beta two");
  });
});

/** A paragraph an editor added at the top of the document without a block id yet (the next pass gives it one). */
function insertLooseParagraph(live: LiveDoc): void {
  live.ydoc.transact(() => {
    const element = new Y.XmlElement("paragraph");
    element.insert(0, [new Y.XmlText("loose")]);
    live.ydoc.getXmlFragment(Y_FRAGMENT).insert(0, [element]);
  }, CLIENT_ORIGIN);
}

describe("a direct write resets people's document once (fix round 1, m2)", () => {
  it("a pass in flight when the direct write ends resets the document; resetIfBehind waits for it and does not reset again", async () => {
    const { page } = await seedPage(TEXTS);
    const kit = await open(page.id);
    const transaction = prisma.$transaction.bind(prisma);
    await writeBesideLive([page.id], async () => {
      await prisma.page.update({ where: { id: page.id }, data: { contentVersion: { increment: 1 } } });
      // A pass already on its way (an editor's typing): its write is slow and will find the version moved on.
      vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (...args: Parameters<typeof prisma.$transaction>) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return transaction(...args);
      });
      void projectNow(kit.deps, kit.live);
    });
    expect(kit.emitted.filter((e) => e.event === "page:reset")).toHaveLength(1);
    expect(kit.live.projectedVersion).toBe(await versionOf(page.id));
  });
});

describe("a writer beside the live document projects its pages together (fix round 1, m1)", () => {
  it("the passes of all its open pages run at the same time, right before the write", async () => {
    const a = await seedPage(TEXTS);
    const b = await seedPage(TEXTS);
    const kit = await open(a.page.id);
    const acquired = await acquireLiveDoc(kit.deps, b.page.id);
    if (!("live" in acquired)) throw new Error("expected to own the page");
    const liveB = acquired.live;
    const clientB = new ClientDoc(Y.encodeStateAsUpdate(liveB.ydoc));
    await applyClientUpdate(kit.deps, kit.live, kit.client.type(a.blockIds[0]!, "!"), a.user.id);
    await applyClientUpdate(kit.deps, liveB, clientB.type(b.blockIds[0]!, "?"), b.user.id);

    const transaction = prisma.$transaction.bind(prisma);
    let running = 0;
    let most = 0;
    vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
      running++;
      most = Math.max(most, running);
      try {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return await transaction(...args);
      } finally {
        running--;
      }
    });
    let ranWith = -1;
    await writeBesideLive([a.page.id, b.page.id], async () => {
      ranWith = running;
    });
    expect(most).toBe(2);
    expect(ranWith).toBe(0);
    expect((await rowsOf(a.page.id))[0]!.plainText).toBe(`${TEXTS[0]}!`);
    expect((await rowsOf(b.page.id))[0]!.plainText).toBe(`${TEXTS[0]}?`);
  });
});

describe("indexes count every top-level node (fix round 1, m3)", () => {
  it("an insert after an anchor lands right after it when a node without an id comes before the anchor", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    insertLooseParagraph(kit.live);
    expect(topLevelBlockIds(kit.live.ydoc)[0]).toBeNull();

    const created = unwrap(await blockService.insertBlock(prisma, { pageId: page.id, afterBlockId: blockIds[1]!, type: "paragraph", content: { text: "after beta" }, createdById: user.id }));
    const ids = topLevelBlockIds(kit.live.ydoc);
    expect(ids.indexOf(created.id)).toBe(ids.indexOf(blockIds[1]!) + 1);
    const rows = (await rowsOf(page.id)).map((r) => r.id);
    expect(rows.indexOf(created.id)).toBe(rows.indexOf(blockIds[1]!) + 1);
  });

  it("a move lands where asked when a node without an id appears before the move is planned", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let live: LiveDoc | undefined;
    let inserted = false;
    // The projection before the move broadcasts page:updated; an editor's id-less node arrives right then.
    const kit = await open(page.id, {
      pageUpdated: () => {
        if (!inserted && live) {
          inserted = true;
          insertLooseParagraph(live);
        }
      },
    });
    live = kit.live;
    await applyClientUpdate(kit.deps, kit.live, kit.client.type(blockIds[0]!, "!"), user.id);

    unwrap(await blockService.moveBlockAt(prisma, page.id, 0, 2, user.id));
    expect(inserted).toBe(true);
    const ids = topLevelBlockIds(kit.live.ydoc).filter((id): id is string => id !== null && blockIds.includes(id));
    expect(ids).toEqual([blockIds[1], blockIds[2], blockIds[0]]);
    // the loose paragraph stayed first
    expect(documentTexts(kit.live)[0]!.text).toBe("loose");
  });
});

describe("whole-page writes reset the live document", () => {
  it("(f) restore while a socket is connected: page:reset {reason: restore}; the next join has the restored content under a new epoch", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = await open(page.id);
    const snap = await recordSnapshot(prisma, { entityType: "PAGE", entityId: page.id, source: "USER", authorId: user.id, force: true });
    if (!snap) throw new Error("no snapshot");
    await applyClientUpdate(kit.deps, kit.live, kit.client.type(blockIds[0]!, " later"), user.id);
    await projectNow(kit.deps, kit.live);
    const epoch = kit.live.epoch;

    await restoreSnapshot(prisma, snap.id, user.id);

    expect(kit.emitted.filter((e) => e.event === "page:reset").map((e) => (e.payload as { reason: string }).reason)).toEqual(["restore"]);
    const again = await acquireLiveDoc(kit.deps, page.id);
    if (!("live" in again)) throw new Error("expected the live document");
    expect(again.live.epoch).not.toBe(epoch);
    expect(documentTexts(again.live).map((b) => b.text)).toEqual(TEXTS);
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(TEXTS);
    // What was typed before the restore is in the pre-restore version.
    const versions = await snapshotsOf(page.id);
    expect(versions.some((v) => v.label === `pre-restore:${snap.id}` && JSON.stringify(v.snapshot).includes("alpha one later"))).toBe(true);
  });

  it("(j) template upgrade while a socket is connected: page:reset {reason: upgrade}; the next join has the upgraded content under a new epoch", async () => {
    const { page, user, workspace } = await seedPage(TEXTS);
    await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" } });
    const template = await prisma.pageTemplate.create({
      data: { workspaceId: workspace.id, sourcePageId: page.id, name: "T", authorId: user.id, status: "draft", visibility: "workspace", currentVersion: 2, tags: [] },
    });
    const json = (value: unknown) => value as Prisma.InputJsonValue;
    const v1 = await prisma.pageTemplateVersion.create({
      data: { templateId: template.id, version: 1, blocks: json([{ type: "paragraph", content: { text: "alpha one" } }]), variables: json([]), actions: json([]), conditions: json([]), changelog: "v1" },
    });
    await prisma.pageTemplateVersion.create({
      data: { templateId: template.id, version: 2, blocks: json([{ type: "paragraph", content: { text: "alpha one" } }, { type: "paragraph", content: { text: "from v2" } }]), variables: json([]), actions: json([]), conditions: json([]), changelog: "v2" },
    });
    await prisma.templateInstance.create({
      data: { pageId: page.id, templateId: template.id, versionId: v1.id, variableValues: json({}), upgradeStatus: "upgrade_available" },
    });
    const kit = await open(page.id);
    const epoch = kit.live.epoch;

    expect(unwrap(await applyUpgrade(prisma, page.id, user.id))).toEqual({ added: 1, unchanged: 3 });

    expect(kit.emitted.filter((e) => e.event === "page:reset").map((e) => (e.payload as { reason: string }).reason)).toEqual(["upgrade"]);
    const again = await acquireLiveDoc(kit.deps, page.id);
    if (!("live" in again)) throw new Error("expected the live document");
    expect(again.live.epoch).not.toBe(epoch);
    expect(documentTexts(again.live).map((b) => b.text)).toEqual([...TEXTS, "from v2"]);
  });

  it("a save that is between its checks and its write keeps a join from building a live document", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    const kit = makeDeps(redis, time);
    setLiveDeps(kit.deps);
    let joinDuringSave: Awaited<ReturnType<typeof acquireLiveDoc>> | null = null;
    // The save's write is its one transaction: a socket joins the page just before it opens.
    const transaction = prisma.$transaction.bind(prisma);
    vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (...args: Parameters<typeof prisma.$transaction>) => {
      joinDuringSave = await acquireLiveDoc(kit.deps, page.id);
      return transaction(...args);
    });
    const rows = await rowsOf(page.id);
    const saved = await saveDocument(prisma, page.id, {
      baseVersion: await versionOf(page.id),
      blocks: rows.map((r, i) => ({ id: r.id, type: "paragraph", content: { text: i === 0 ? "saved" : r.plainText }, props: {} })),
    }, user.id);

    expect("data" in saved).toBe(true);
    expect(joinDuringSave).toEqual({ fenced: true });
    // After the save the fence is free and a join builds from the saved rows.
    const after = await acquireLiveDoc(kit.deps, page.id);
    if (!("live" in after)) throw new Error("expected to build");
    expect(documentTexts(after.live)[0]).toEqual({ id: blockIds[0], text: "saved" });
  });
});
