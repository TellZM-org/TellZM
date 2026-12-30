/**
 * Spec 079, fix round 1 of phase 7, C2: while a page has a live document,
 * every writer of its block rows goes through that document. A writer that
 * wrote the rows beside it and reset the document lost the keystrokes people
 * had not had stored yet; these tests type first, write second, and require
 * the typing to survive with no reset. Real test database and Redis.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { PAGE_WRITE_PENDING } from "@axon/shared-types";
import { OPAQUE_BLOCK_TYPE, Y_FRAGMENT, topLevelBlockIds } from "@axon/page-doc";
import { prisma } from "../../../../__tests__/setup.js";
import * as blockService from "../../page-block.service.js";
import * as syncService from "../../page-sync.service.js";
import * as pageService from "../../page.service.js";
import * as wbService from "../../../diagram/whiteboard.service.js";
import * as embedService from "../../../diagram/embed.service.js";
import {
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  dropIdleLiveDoc,
  projectNow,
  resetLiveDoc,
  setLiveDeps,
  whenBlockSettled,
  whenLiveWorkSettled,
  BLOCK_SETTLE_MAX_MS,
  type LiveDoc,
} from "../registry.js";
import { ClientDoc, ManualTime, browserId, makeDeps, rowsOf, seedPage, seedWorkspace, testRedis, versionOf } from "./live-test-kit.js";

/** vi.waitFor gives up after 1 s by itself, which fails on a busy machine. */
const SOON = { timeout: 10_000 };

let redis: Redis;
let time: ManualTime;

beforeEach(() => {
  redis = testRedis();
  time = new ManualTime();
});

afterEach(async () => {
  vi.restoreAllMocks();
  setLiveDeps(null);
  __resetLiveRegistryForTests();
  await redis.quit();
});

const TEXTS = ["alpha one", "beta two"];

type Kit = ReturnType<typeof makeDeps>;

/** The page's live document of this process with one socket on it; the writers' deps point at `kit`. */
async function open(pageId: string, kit: Kit) {
  setLiveDeps(kit.deps);
  const acquired = await acquireLiveDoc(kit.deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  acquired.live.sockets.add(`socket-${pageId}`);
  return { live: acquired.live, client: new ClientDoc(Y.encodeStateAsUpdate(acquired.live.ydoc)) };
}

/** Someone types into the first block; not projected yet. */
async function typeFirst(kit: Kit, opened: { live: LiveDoc; client: ClientDoc }, blockId: string, userId: string) {
  await applyClientUpdate(kit.deps, opened.live, opened.client.type(blockId, " TYPED"), userId);
}

function resets(kit: Kit) {
  return kit.emitted.filter((e) => e.event === "page:reset");
}

function elementOf(live: LiveDoc, blockId: string): Y.XmlElement | null {
  for (const node of live.ydoc.getXmlFragment(Y_FRAGMENT).toArray()) {
    if (node instanceof Y.XmlElement && node.getAttribute("blockId") === blockId) return node;
  }
  return null;
}

/** The typing survived: in the document, in the rows, and the document's version is the page's. */
async function typingKept(live: LiveDoc, pageId: string, blockId: string) {
  await projectNow(currentKit!.deps, live);
  const rows = await rowsOf(pageId);
  expect(rows.find((r) => r.id === blockId)?.plainText).toBe(`${TEXTS[0]} TYPED`);
  expect(live.projectedVersion).toBe(await versionOf(pageId));
}

let currentKit: Kit | null = null;

/** A page whose owner is an active member of its workspace (the whiteboard services check membership). */
/** The person is a member, as the access rule asks. */
async function memberWorkspace() {
  const ws = await seedWorkspace();
  await prisma.workspaceMember.create({ data: { workspaceId: ws.workspace.id, userId: ws.user.id, role: "OWNER" } });
  return ws;
}

async function memberPage(texts: string[]) {
  return seedPage(texts, await memberWorkspace());
}

function kitFor(): Kit {
  currentKit = makeDeps(redis, time);
  return currentKit;
}

describe("whiteboards anchored on a live page", () => {
  it("creating one inserts its block through the document: the typing survives, no reset, the board names the block", async () => {
    const { page, user, workspace, blockIds } = await memberPage(TEXTS);
    const kit = kitFor();
    const opened = await open(page.id, kit);
    await typeFirst(kit, opened, blockIds[0]!, user.id);

    const created = await wbService.createWhiteboardInPage(prisma, { userId: user.id, workspaceId: workspace.id }, { pageId: page.id, title: "Board" });
    if (!created.ok) throw new Error(created.error.message);

    expect(resets(kit)).toEqual([]);
    await typingKept(opened.live, page.id, blockIds[0]!);
    const blockId = created.data.block.id;
    expect(created.data.whiteboard.homeBlockId).toBe(blockId);
    const element = elementOf(opened.live, blockId);
    expect(element?.getAttribute("blockType")).toBe("whiteboard");
    const board = await prisma.whiteboard.findUniqueOrThrow({ where: { id: created.data.whiteboard.id } });
    expect([board.homePageId, board.homeBlockId]).toEqual([page.id, blockId]);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: blockId } });
    expect((row.props as Record<string, unknown>)["whiteboardId"]).toBe(board.id);
  });

  it("a block that cannot be stored yet answers PAGE_WRITE_PENDING and keeps the board, which the stored block names later", async () => {
    const { page, user, workspace, blockIds } = await memberPage(TEXTS);
    const kit = makeDeps(redis, time, { pendingWriteWaitMs: 200 });
    currentKit = kit;
    const opened = await open(page.id, kit);
    await typeFirst(kit, opened, blockIds[0]!, user.id);

    const transaction = prisma.$transaction.bind(prisma);
    const failing = vi.spyOn(prisma, "$transaction").mockImplementation(async () => {
      throw new Error("database away");
    });
    const created = await wbService.createWhiteboardInPage(prisma, { userId: user.id, workspaceId: workspace.id }, { pageId: page.id, title: "Board" });
    failing.mockImplementation(transaction);

    expect(created.ok).toBe(false);
    if (created.ok) return;
    expect(created.error.code).toBe(PAGE_WRITE_PENDING);
    const boards = await prisma.whiteboard.findMany({ where: { homePageId: page.id } });
    expect(boards).toHaveLength(1);
    await projectNow(kit.deps, opened.live);
    const board = await prisma.whiteboard.findUniqueOrThrow({ where: { id: boards[0]!.id } });
    const row = await prisma.pageBlock.findFirstOrThrow({ where: { pageId: page.id, type: "whiteboard" } });
    expect(board.homeBlockId).toBe(row.id);
    expect(resets(kit)).toEqual([]);
    await typingKept(opened.live, page.id, blockIds[0]!);
  });

  /** A board made while the rows cannot take its block: PAGE_WRITE_PENDING, the board kept for now. */
  async function pendingBoard() {
    const seeded = await memberPage(TEXTS);
    const kit = makeDeps(redis, time, { pendingWriteWaitMs: 200 });
    currentKit = kit;
    const opened = await open(seeded.page.id, kit);
    const transaction = prisma.$transaction.bind(prisma);
    const failing = vi.spyOn(prisma, "$transaction").mockImplementation(async () => {
      throw new Error("database away");
    });
    const created = await wbService.createWhiteboardInPage(prisma, { userId: seeded.user.id, workspaceId: seeded.workspace.id }, { pageId: seeded.page.id, title: "Board" });
    // A save tried again just before the wait ended may still be running. It has to meet the outage too: with the
    // database back it would store the block, and nothing would be pending any more.
    await projectNow(kit.deps, opened.live).catch(() => undefined);
    failing.mockImplementation(transaction);
    expect(created.ok).toBe(false);
    const [board] = await prisma.whiteboard.findMany({ where: { homePageId: seeded.page.id } });
    if (!board) throw new Error("expected the board to be kept while its block is pending");
    const blockId = topLevelBlockIds(opened.live.ydoc).find((id) => id !== null && !seeded.blockIds.includes(id));
    if (!blockId) throw new Error("expected the board's block in the document");
    Y.applyUpdate(opened.client.doc, Y.encodeStateAsUpdate(opened.live.ydoc));
    return { ...seeded, kit, opened, board, blockId };
  }

  /** The board as it was made: still there, at home on its page, its scene untouched. */
  async function boardKept(board: { id: string; scene: unknown }, pageId: string) {
    const now = await prisma.whiteboard.findUnique({ where: { id: board.id } });
    expect(now).not.toBeNull();
    expect(now?.homePageId).toBe(pageId);
    expect(now?.deletedAt ?? null).toBeNull();
    expect(now?.scene).toEqual(board.scene);
  }

  /** The document is let go: whatever its blocks became is decided now. */
  async function letGo(kit: Kit, opened: { live: LiveDoc }, pageId: string) {
    await projectNow(kit.deps, opened.live);
    opened.live.sockets.delete(`socket-${pageId}`);
    expect(await dropIdleLiveDoc(kit.deps, pageId)).toBe(true);
    await whenLiveWorkSettled();
  }

  it("fix round 1: a board whose pending block is moved into a toggle is kept, with its scene", async () => {
    const { page, user, kit, opened, board, blockId } = await pendingBoard();
    // The person moves the block into a toggle: the toggle's body holds a copy of the element, the top level no longer.
    await applyClientUpdate(kit.deps, opened.live, opened.client.insertBlock(0, { id: browserId(), type: "toggle", content: "Folded", props: {} }), user.id);
    const moved = opened.client.capture(() => {
      const element = opened.client.element(blockId);
      const toggleBody = (opened.client.fragment.get(0) as Y.XmlElement).get(1) as Y.XmlElement;
      toggleBody.insert(0, [element.clone()]);
      const index = opened.client.fragment.toArray().indexOf(element);
      opened.client.fragment.delete(index, 1);
    });
    await applyClientUpdate(kit.deps, opened.live, moved, user.id);
    await letGo(kit, opened, page.id);
    // The decision is made in the background: wait for it before looking at the board.
    await vi.waitFor(() => expect(kit.logLines.map((line) => line.msg)).toContain("a board's block was not stored as a row of its page; the board is kept"), SOON);
    await boardKept(board, page.id);
  });

  it("fix round 1: a board whose pending block is copied and then removed is kept, with its scene", async () => {
    const { page, user, kit, opened, board, blockId } = await pendingBoard();
    const element = opened.client.element(blockId);
    const copy = opened.client.capture(() => {
      const clone = element.clone();
      clone.setAttribute("blockId", browserId());
      opened.client.fragment.insert(opened.client.fragment.length, [clone]);
    });
    await applyClientUpdate(kit.deps, opened.live, copy, user.id);
    await applyClientUpdate(kit.deps, opened.live, opened.client.deleteBlock(blockId), user.id);
    await letGo(kit, opened, page.id);
    await vi.waitFor(() => expect(kit.logLines.map((line) => line.msg)).toContain("a board's block was not stored as a row of its page; the board is kept"), SOON);
    await boardKept(board, page.id);
  });

  it("fix round 1: a board whose pending block a reset replaced is kept where it is", async () => {
    const { page, kit, board } = await pendingBoard();
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("still away"));
    await resetLiveDoc(kit.deps, page.id, "restore");
    await vi.waitFor(() => expect(kit.logLines.map((line) => line.msg)).toContain("a board's block was not stored as a row of its page; the board is kept"), SOON);
    await boardKept(board, page.id);
  });

  it("fix round 1: waiting for what became of a block is bounded: after the bound the answer is unknown", async () => {
    const { page } = await memberPage(TEXTS);
    const kit = kitFor();
    await open(page.id, kit);
    const answer = whenBlockSettled(kit.deps, page.id, browserId());
    // Not stored, not decided: the document stays open (someone may undo a delete).
    await new Promise((resolve) => setTimeout(resolve, 20));
    const bound = time.pending(BLOCK_SETTLE_MAX_MS);
    expect(bound).toHaveLength(1);
    bound[0]!.fired = true;
    bound[0]!.run();
    expect(await answer).toBe("unknown");
    // A settled answer stops its timer.
    const stored = whenBlockSettled(kit.deps, page.id, (await rowsOf(page.id))[0]!.id);
    expect(await stored).toBe("stored");
    expect(time.pending(BLOCK_SETTLE_MAX_MS)).toHaveLength(0);
  });

  it("T104: a board whose block is stored later is linked to it and kept", async () => {
    const { page, kit, opened, board, blockId } = await pendingBoard();
    await projectNow(kit.deps, opened.live);
    await vi.waitFor(async () => expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: board.id } })).homeBlockId).toBe(blockId), SOON);
    opened.live.sockets.delete(`socket-${page.id}`);
    expect(await dropIdleLiveDoc(kit.deps, page.id)).toBe(true);
    await whenLiveWorkSettled();
    expect(await prisma.whiteboard.count({ where: { id: board.id } })).toBe(1);
  });

  it("with no live document, a block that fails to be written leaves no board behind", async () => {
    const { page, user, workspace } = await memberPage(TEXTS);
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("disk full"));
    await expect(
      wbService.createWhiteboardInPage(prisma, { userId: user.id, workspaceId: workspace.id }, { pageId: page.id, title: "Board" }),
    ).rejects.toThrow("disk full");
    expect(await prisma.whiteboard.count({ where: { homePageId: page.id } })).toBe(0);
    expect(await prisma.whiteboard.count({ where: { workspaceId: workspace.id } })).toBe(0);
  });

  it("promoting one to the library deletes its block through the document", async () => {
    const { page, user, workspace, blockIds } = await memberPage(TEXTS);
    const ctx = { userId: user.id, workspaceId: workspace.id };
    const created = await wbService.createWhiteboardInPage(prisma, ctx, { pageId: page.id, title: "Board" });
    if (!created.ok) throw new Error(created.error.message);
    const kit = kitFor();
    const opened = await open(page.id, kit);
    await typeFirst(kit, opened, blockIds[0]!, user.id);

    const promoted = await wbService.promoteWhiteboardToLibrary(prisma, ctx, created.data.whiteboard.id);
    if (!promoted.ok) throw new Error(promoted.error.message);

    expect(resets(kit)).toEqual([]);
    await typingKept(opened.live, page.id, blockIds[0]!);
    expect(elementOf(opened.live, created.data.block.id)).toBeNull();
    expect(await prisma.pageBlock.count({ where: { id: created.data.block.id } })).toBe(0);
    const board = await prisma.whiteboard.findUniqueOrThrow({ where: { id: created.data.whiteboard.id } });
    expect([board.homePageId, board.homeBlockId]).toEqual([null, null]);
  });

  it("moving a library board onto a page inserts its block through the document", async () => {
    const { page, user, workspace, blockIds } = await memberPage(TEXTS);
    const ctx = { userId: user.id, workspaceId: workspace.id };
    const library = await wbService.createWhiteboardInLibrary(prisma, ctx, "Library board");
    if (!library.ok) throw new Error(library.error.message);
    const kit = kitFor();
    const opened = await open(page.id, kit);
    await typeFirst(kit, opened, blockIds[0]!, user.id);

    const moved = await wbService.moveWhiteboardToPage(prisma, ctx, library.data.whiteboard.id, { pageId: page.id });
    if (!moved.ok) throw new Error(moved.error.message);

    expect(resets(kit)).toEqual([]);
    await typingKept(opened.live, page.id, blockIds[0]!);
    expect(elementOf(opened.live, moved.data.block.id)?.getAttribute("blockType")).toBe("whiteboard");
    const board = await prisma.whiteboard.findUniqueOrThrow({ where: { id: library.data.whiteboard.id } });
    expect([board.homePageId, board.homeBlockId]).toEqual([page.id, moved.data.block.id]);
  });

  it("an embed block is created and deleted through the document", async () => {
    const { page, user, workspace, blockIds } = await memberPage(TEXTS);
    const ctx = { userId: user.id, workspaceId: workspace.id };
    const library = await wbService.createWhiteboardInLibrary(prisma, ctx, "Embedded");
    if (!library.ok) throw new Error(library.error.message);
    const kit = kitFor();
    const opened = await open(page.id, kit);
    await typeFirst(kit, opened, blockIds[0]!, user.id);

    const embed = await embedService.createWhiteboardEmbedBlock(prisma, ctx, page.id, library.data.whiteboard.id);
    if (!embed.ok) throw new Error(embed.error.message);
    expect(elementOf(opened.live, embed.data.block.id)?.getAttribute("blockType")).toBe("whiteboard_embed");
    expect(resets(kit)).toEqual([]);

    await applyClientUpdate(kit.deps, opened.live, opened.client.type(blockIds[1]!, " MORE"), user.id);
    // The client's copy has the embed only after the room's update; the test's copy takes the document's state.
    Y.applyUpdate(opened.client.doc, Y.encodeStateAsUpdate(opened.live.ydoc));
    const deleted = await embedService.deleteWhiteboardEmbedBlock(prisma, ctx, page.id, embed.data.block.id);
    if (!deleted.ok) throw new Error(deleted.error.message);

    expect(resets(kit)).toEqual([]);
    expect(elementOf(opened.live, embed.data.block.id)).toBeNull();
    await typingKept(opened.live, page.id, blockIds[0]!);
    expect((await rowsOf(page.id)).find((r) => r.id === blockIds[1])?.plainText).toBe(`${TEXTS[1]} MORE`);
  });
});

describe("synced blocks on live pages", () => {
  it("a sync reference inserts its host block through the host page's document", async () => {
    const ws = await memberWorkspace();
    const source = await seedPage(["canonical text"], ws);
    const host = await seedPage(TEXTS, ws);
    const kit = kitFor();
    const opened = await open(host.page.id, kit);
    await typeFirst(kit, opened, host.blockIds[0]!, ws.user.id);

    const result = await syncService.insertSyncRef(prisma, { hostPageId: host.page.id, canonicalBlockId: source.blockIds[0]!, userId: ws.user.id });
    if ("error" in result) throw new Error(result.message);

    expect(resets(kit)).toEqual([]);
    await typingKept(opened.live, host.page.id, host.blockIds[0]!);
    expect(topLevelBlockIds(opened.live.ydoc)).toEqual([...host.blockIds, result.data.hostBlockId]);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: result.data.hostBlockId } });
    expect(row.plainText).toBe("canonical text");
    expect(await prisma.syncedBlockRef.count({ where: { hostBlockId: result.data.hostBlockId } })).toBe(1);
  });

  it("T104: a sync reference whose host block is pending gets its reference row once the block is stored", async () => {
    const ws = await memberWorkspace();
    const source = await seedPage(["canonical text"], ws);
    const host = await seedPage(TEXTS, ws);
    const kit = makeDeps(redis, time, { pendingWriteWaitMs: 200 });
    currentKit = kit;
    const opened = await open(host.page.id, kit);
    const transaction = prisma.$transaction.bind(prisma);
    const failing = vi.spyOn(prisma, "$transaction").mockImplementation(async () => {
      throw new Error("database away");
    });
    const result = await syncService.insertSyncRef(prisma, { hostPageId: host.page.id, canonicalBlockId: source.blockIds[0]!, userId: ws.user.id });
    expect("error" in result && result.error).toBe(PAGE_WRITE_PENDING);
    const hostBlockId = topLevelBlockIds(opened.live.ydoc).find((id) => id !== null && !host.blockIds.includes(id));
    if (!hostBlockId) throw new Error("expected the host block in the document");
    expect(await prisma.syncedBlockRef.count({ where: { hostBlockId } })).toBe(0);
    // Only now: a pass that began just before the wait ended would store the block, and the reference with it.
    failing.mockImplementation(transaction);

    await projectNow(kit.deps, opened.live);
    await vi.waitFor(async () => expect(await prisma.syncedBlockRef.count({ where: { hostBlockId, canonicalBlockId: source.blockIds[0]!, hostPageId: host.page.id } })).toBe(1), SOON);
  });

  it("T104: a sync reference whose pending host block never gets stored makes no reference, and says so", async () => {
    const ws = await memberWorkspace();
    const source = await seedPage(["canonical text"], ws);
    const host = await seedPage(TEXTS, ws);
    const kit = makeDeps(redis, time, { pendingWriteWaitMs: 200 });
    currentKit = kit;
    const opened = await open(host.page.id, kit);
    const transaction = prisma.$transaction.bind(prisma);
    const failing = vi.spyOn(prisma, "$transaction").mockImplementation(async () => {
      throw new Error("database away");
    });
    await syncService.insertSyncRef(prisma, { hostPageId: host.page.id, canonicalBlockId: source.blockIds[0]!, userId: ws.user.id });
    failing.mockImplementation(transaction);
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("still away"));
    await resetLiveDoc(kit.deps, host.page.id, "restore");
    await vi.waitFor(() => expect(kit.logLines.map((line) => line.msg)).toContain("a synced block's host block was not stored: no reference made"), SOON);
    expect(await prisma.syncedBlockRef.count({ where: { canonicalBlockId: source.blockIds[0]! } })).toBe(0);
  });

  it("T104: a host page that cannot be written is logged, the others are written", async () => {
    const ws = await memberWorkspace();
    const source = await seedPage(["alpha one", "source two"], ws);
    const host = await seedPage(TEXTS, ws);
    const other = await seedPage(TEXTS, ws);
    const ref = await syncService.insertSyncRef(prisma, { hostPageId: host.page.id, canonicalBlockId: source.blockIds[1]!, userId: ws.user.id });
    const fine = await syncService.insertSyncRef(prisma, { hostPageId: other.page.id, canonicalBlockId: source.blockIds[1]!, userId: ws.user.id });
    if ("error" in ref || "error" in fine) throw new Error("references not made");
    // The host block can no longer hold the canonical content: its write is refused.
    await prisma.pageBlock.update({ where: { id: ref.data.hostBlockId }, data: { type: "divider" } });
    const kit = kitFor();
    setLiveDeps(kit.deps);

    const updated = await syncService.updateCanonical(prisma, source.blockIds[1]!, "changed everywhere", undefined, ws.user.id);
    expect("error" in updated).toBe(false);
    const told = kit.logLines.filter((line) => line.msg === "a synced block's host page was not written");
    expect(told.map((line) => line.obj)).toEqual([{ canonicalBlockId: source.blockIds[1], hostPageId: host.page.id, hostBlockId: ref.data.hostBlockId, error: expect.any(String) }]);
    expect(JSON.stringify(kit.logLines)).not.toContain("changed everywhere");
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: fine.data.hostBlockId } })).plainText).toBe("changed everywhere");
  });

  it("updating the canonical block writes the canonical page and every host page through their documents", async () => {
    const ws = await memberWorkspace();
    const source = await seedPage(["alpha one", "source two"], ws);
    const host = await seedPage(TEXTS, ws);
    const ref = await syncService.insertSyncRef(prisma, { hostPageId: host.page.id, canonicalBlockId: source.blockIds[1]!, userId: ws.user.id });
    if ("error" in ref) throw new Error(ref.message);

    const kit = kitFor();
    const onSource = await open(source.page.id, kit);
    const onHost = await open(host.page.id, kit);
    await typeFirst(kit, onSource, source.blockIds[0]!, ws.user.id);
    await typeFirst(kit, onHost, host.blockIds[0]!, ws.user.id);

    const updated = await syncService.updateCanonical(prisma, source.blockIds[1]!, "changed everywhere", undefined, ws.user.id);
    if ("error" in updated) throw new Error(updated.message);

    expect(resets(kit)).toEqual([]);
    await typingKept(onSource.live, source.page.id, source.blockIds[0]!);
    await typingKept(onHost.live, host.page.id, host.blockIds[0]!);
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: source.blockIds[1]! } })).plainText).toBe("changed everywhere");
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: ref.data.hostBlockId } })).plainText).toBe("changed everywhere");
  });
});

describe("rows the live document carries opaque", () => {
  async function withOpaqueRow() {
    const seeded = await seedPage([...TEXTS, "odd"]);
    const odd = seeded.blockIds[2]!;
    await prisma.pageBlock.update({ where: { id: odd }, data: { type: "" } });
    return { ...seeded, odd };
  }

  it("an update of such a row is written with the document held: no reset, the typing survives", async () => {
    const { page, user, blockIds, odd } = await withOpaqueRow();
    const kit = kitFor();
    const opened = await open(page.id, kit);
    expect(elementOf(opened.live, odd)?.getAttribute("blockType")).toBe(OPAQUE_BLOCK_TYPE);
    await typeFirst(kit, opened, blockIds[0]!, user.id);

    const updated = await blockService.updateBlock(prisma, odd, { props: { marker: 1 }, updatedById: user.id });
    if ("error" in updated) throw new Error(updated.message);

    expect(resets(kit)).toEqual([]);
    await typingKept(opened.live, page.id, blockIds[0]!);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: odd } });
    expect(row.props).toEqual({ marker: 1 });
  });

  it("a copy of such a row is inserted into the document as an opaque node and stored once: no reset", async () => {
    const { page, user, blockIds, odd } = await withOpaqueRow();
    const kit = kitFor();
    const opened = await open(page.id, kit);
    await typeFirst(kit, opened, blockIds[0]!, user.id);

    const copy = await blockService.cloneBlock(prisma, page.id, odd, user.id);
    if ("error" in copy) throw new Error(copy.message);

    expect(resets(kit)).toEqual([]);
    expect(topLevelBlockIds(opened.live.ydoc)).toEqual([...blockIds, copy.data.id]);
    expect(elementOf(opened.live, copy.data.id)?.getAttribute("blockType")).toBe(OPAQUE_BLOCK_TYPE);
    expect(kit.emitted.some((e) => e.event === "page:update")).toBe(true);
    await typingKept(opened.live, page.id, blockIds[0]!);
    expect((await rowsOf(page.id)).map((r) => r.id)).toEqual([...blockIds, copy.data.id]);
  });
});

/**
 * Every writer of block rows that does not go through the live document, with
 * its reason. A new one fails here until it is routed through the document
 * (`routeBlockWrite` and the block service) or listed with its reason.
 */
const BESIDE_THE_DOCUMENT: Record<string, string> = {
  "services/page/page-block.service.ts": "the block service itself: its raw writers are the direct path of routeBlockWrite",
  "services/page/page-document.service.ts": "version restore and the REST document save: whole-page writes that reset the document (restore) or are refused while it is live",
  "services/entity-snapshot/adapters/page.adapter.ts": "version restore: a whole-page write that resets the document",
  "services/page/page-template-upgrade.service.ts": "template upgrade: a whole-page write that resets the document",
  "services/page/page.service.ts": "page duplicate: writes the rows of a page created in the same transaction, which has no live document",
  "services/page/page-instantiate.service.ts": "template instantiation: a page created in the same transaction",
  "services/page/page-template-action.service.ts": "template actions run inside the instantiation of a new page",
  "services/workspace-duplication/cloners/pages.cloner.ts": "workspace duplication: pages created by the copy",
  "cloud/demo/services/seed-workspace.ts": "demo seed: pages it creates",
  "scripts/convert-page-blocks.ts": "conversion of existing pages (T051): holds the page's live fence while it writes, so no live document can exist",
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      out.push(...sourceFiles(path));
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

describe("a read of a live page (fix round 2 of phase 7, I-B: a read writes nothing)", () => {
  it("reads change no row and no version and emit nothing, also with typing not yet projected", async () => {
    const { page, user, blockIds } = await memberPage(TEXTS);
    const kit = kitFor();
    const opened = await open(page.id, kit);
    await typeFirst(kit, opened, blockIds[0]!, user.id);
    const version = await versionOf(page.id);
    const rows = JSON.stringify(await rowsOf(page.id));
    const emitted = kit.emitted.length;
    const workspaceEmitted = kit.workspaceEmitted.length;
    for (let i = 0; i < 5; i++) {
      const read = await pageService.getPage(prisma, page.id, user.id);
      if (!("data" in read)) throw new Error(read.message);
      expect(read.data.contentVersion).toBe(version);
    }
    expect(await versionOf(page.id)).toBe(version);
    expect(JSON.stringify(await rowsOf(page.id))).toBe(rows);
    expect(kit.emitted.length).toBe(emitted);
    expect(kit.workspaceEmitted.length).toBe(workspaceEmitted);
    // The typing is still in the live document, stored by its own projection.
    await typingKept(opened.live, page.id, blockIds[0]!);
  });
});

describe("writers beside the live document", () => {
  it("only the listed files write block rows directly or beside the document", () => {
    const root = join(__dirname, "../../../..");
    const pattern = /\b(writeBesideLive|createBlocksRaw|updateBlockRaw|deleteBlockRaw|replacePageBlocksRaw)\s*\(/;
    const found = new Set<string>();
    for (const file of sourceFiles(root)) {
      if (file.endsWith("services/page/live/server-ops.ts")) continue;
      const text = readFileSync(file, "utf8");
      if (pattern.test(text)) found.add(relative(root, file));
    }
    const expected = Object.keys(BESIDE_THE_DOCUMENT).filter((rel) => existsSync(join(root, rel)));
    expect([...found].sort()).toEqual(expected.sort());
  });
});
