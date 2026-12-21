/**
 * Spec 079, T096 (R-D22): a write addressed by position never lands on another
 * block. The writes by index of the assistant tools (`deleteBlockAt`,
 * `updateBlockAt`, `moveBlockAt`, `swapBlocksAt`) resolve the index on the
 * page's live document; when that document loses the operation before the rows
 * take it, the write is made once more directly, and that fallback must address
 * the blocks the live attempt resolved, never the index again in rows another
 * writer may have changed meanwhile.
 *
 * Every assertion reads the rows afterwards. Real test database and Redis.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Redis } from "ioredis";
import { prisma } from "../../../__tests__/setup.js";
import * as blockService from "../page-block.service.js";
import { __resetLiveRegistryForTests, acquireLiveDoc, setLiveDeps } from "../live/registry.js";
import { ManualTime, makeDeps, rowsOf, seedPage, testRedis, versionOf } from "../live/__tests__/live-test-kit.js";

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

const TEXTS = ["alpha", "beta", "gamma"];

function unwrap<T>(result: { data: T } | { error: string; message: string }): T {
  if ("error" in result) throw new Error(`${result.error}: ${result.message}`);
  return result.data;
}

/**
 * The page open in a live document of this process, and a hook on the pass
 * that stores the next server operation: `onStoringPass` runs once, on the
 * first database transaction that starts after the operation reached the
 * document (its `page:update`).
 */
async function openWithHook(
  pageId: string,
  onStoringPass: (run: () => Promise<unknown>) => Promise<unknown>,
) {
  let applied = false;
  let hooked = false;
  const pageEvents: string[] = [];
  const kit = makeDeps(redis, time, {
    pendingWriteWaitMs: 3_000,
    emitToPage: (_pageId, event) => {
      pageEvents.push(event);
      if (event === "page:update") applied = true;
    },
  });
  setLiveDeps(kit.deps);
  const acquired = await acquireLiveDoc(kit.deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  acquired.live.sockets.add("socket-1");
  const transaction = prisma.$transaction.bind(prisma);
  vi.spyOn(prisma, "$transaction").mockImplementation(async (...args: Parameters<typeof prisma.$transaction>) => {
    if (applied && !hooked) {
      hooked = true;
      return onStoringPass(() => transaction(...args));
    }
    return transaction(...args);
  });
  return { ...kit, live: acquired.live, pageEvents, wasHooked: () => hooked };
}

/** Another writer adds a row at the top of the page directly: the live document's next pass meets a conflict and resets. */
async function insertAtTopDirectly(pageId: string, userId: string): Promise<string> {
  const row = await prisma.pageBlock.create({
    data: {
      pageId,
      type: "paragraph",
      content: { type: "paragraph", content: [{ type: "text", text: "top" }] },
      props: {},
      position: -1,
      direction: "auto",
      plainText: "top",
      createdById: userId,
    },
  });
  await prisma.page.update({ where: { id: pageId }, data: { contentVersion: { increment: 1 } } });
  return row.id;
}

/** The pass stores the operation and commits, then its confirmation is lost: the writer is told it failed. */
async function commitThenLoseConfirmation(run: () => Promise<unknown>): Promise<never> {
  await run();
  throw new Error("connection lost after commit");
}

async function rowTexts(pageId: string) {
  return (await rowsOf(pageId)).map((r) => ({ id: r.id, text: r.plainText }));
}

describe("a write by index whose live attempt is lost to a reset addresses the same block in its fallback", () => {
  it("delete: position 1 is deleted through the live document; another writer inserts at the top and the document resets; the fallback deletes the same block and no other", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let topId = "";
    const kit = await openWithHook(page.id, async (run) => {
      topId = await insertAtTopDirectly(page.id, user.id);
      return run();
    });

    unwrap(await blockService.deleteBlockAt(prisma, page.id, 1, user.id));

    expect(kit.wasHooked()).toBe(true);
    expect(kit.pageEvents).toContain("page:reset");
    expect(await rowTexts(page.id)).toEqual([
      { id: topId, text: "top" },
      { id: blockIds[0], text: "alpha" },
      { id: blockIds[2], text: "gamma" },
    ]);
  });

  it("update: the fallback changes the block the live attempt resolved, not the one now at that position", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let topId = "";
    const kit = await openWithHook(page.id, async (run) => {
      topId = await insertAtTopDirectly(page.id, user.id);
      return run();
    });

    const updated = unwrap(await blockService.updateBlockAt(prisma, page.id, 1, { content: { text: "changed" }, updatedById: user.id }));

    expect(kit.wasHooked()).toBe(true);
    expect(updated.id).toBe(blockIds[1]);
    expect(await rowTexts(page.id)).toEqual([
      { id: topId, text: "top" },
      { id: blockIds[0], text: "alpha" },
      { id: blockIds[1], text: "changed" },
      { id: blockIds[2], text: "gamma" },
    ]);
  });

  it("move: the fallback moves the same block next to the same neighbour", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let topId = "";
    const kit = await openWithHook(page.id, async (run) => {
      topId = await insertAtTopDirectly(page.id, user.id);
      return run();
    });

    unwrap(await blockService.moveBlockAt(prisma, page.id, 0, 2, user.id));

    expect(kit.wasHooked()).toBe(true);
    expect((await rowTexts(page.id)).map((r) => r.id)).toEqual([topId, blockIds[1], blockIds[2], blockIds[0]]);
  });

  it("swap: the fallback swaps the same two blocks", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let topId = "";
    const kit = await openWithHook(page.id, async (run) => {
      topId = await insertAtTopDirectly(page.id, user.id);
      return run();
    });

    unwrap(await blockService.swapBlocksAt(prisma, page.id, 0, 1, user.id));

    expect(kit.wasHooked()).toBe(true);
    expect((await rowTexts(page.id)).map((r) => r.id)).toEqual([topId, blockIds[1], blockIds[0], blockIds[2]]);
  });

  it("update of a block another writer removed meanwhile answers NOT_FOUND and changes no row", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    await openWithHook(page.id, async (run) => {
      await prisma.pageBlock.delete({ where: { id: blockIds[1]! } });
      await prisma.page.update({ where: { id: page.id }, data: { contentVersion: { increment: 1 } } });
      return run();
    });

    const result = await blockService.updateBlockAt(prisma, page.id, 1, { content: { text: "changed" }, updatedById: user.id });

    expect(result).toEqual({ error: "NOT_FOUND", message: "Block not found" });
    expect(await rowTexts(page.id)).toEqual([
      { id: blockIds[0], text: "alpha" },
      { id: blockIds[2], text: "gamma" },
    ]);
  });
});

describe("a write by index the rows already hold (a commit whose confirmation was lost) changes nothing more", () => {
  it("delete: the block is gone, which counts as done; no other block is deleted and the version does not move again", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let committed = 0;
    const kit = await openWithHook(page.id, async (run) => {
      await commitThenLoseConfirmation(async () => {
        await run();
        committed = await versionOf(page.id);
      });
      return undefined;
    });

    const result = await blockService.deleteBlockAt(prisma, page.id, 1, user.id);

    expect(kit.wasHooked()).toBe(true);
    expect(result).toEqual({ data: { deleted: true } });
    expect(await rowTexts(page.id)).toEqual([
      { id: blockIds[0], text: "alpha" },
      { id: blockIds[2], text: "gamma" },
    ]);
    expect(await versionOf(page.id)).toBe(committed);
  });

  it("swap: the rows already hold the swap; it is not swapped back", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let committed = 0;
    const kit = await openWithHook(page.id, async (run) => {
      await commitThenLoseConfirmation(async () => {
        await run();
        committed = await versionOf(page.id);
      });
      return undefined;
    });

    unwrap(await blockService.swapBlocksAt(prisma, page.id, 0, 1, user.id));

    expect(kit.wasHooked()).toBe(true);
    expect((await rowTexts(page.id)).map((r) => r.id)).toEqual([blockIds[1], blockIds[0], blockIds[2]]);
    expect(await versionOf(page.id)).toBe(committed);
  });

  it("move: the rows already hold the move; it is not made again", async () => {
    const { page, user, blockIds } = await seedPage(TEXTS);
    let committed = 0;
    const kit = await openWithHook(page.id, async (run) => {
      await commitThenLoseConfirmation(async () => {
        await run();
        committed = await versionOf(page.id);
      });
      return undefined;
    });

    unwrap(await blockService.moveBlockAt(prisma, page.id, 0, 1, user.id));

    expect(kit.wasHooked()).toBe(true);
    expect((await rowTexts(page.id)).map((r) => r.id)).toEqual([blockIds[1], blockIds[0], blockIds[2]]);
    expect(await versionOf(page.id)).toBe(committed);
  });
});
