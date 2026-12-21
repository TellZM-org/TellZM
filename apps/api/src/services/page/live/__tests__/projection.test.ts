/**
 * Spec 079, task 10: the live document is projected into `PageBlock` rows.
 * Real test database and Redis; time moves only through `ManualTime`.
 *
 * Everything in the document is client-supplied: ids may name rows of other
 * pages, be malformed, repeat; content may be unreadable. None of that may
 * reach another page's rows or leave the room stuck.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import type { Prisma } from "@prisma/client";
import * as pageDoc from "@axon/page-doc";
import { OPAQUE_BLOCK_TYPE, isCanonical, normalizeBlock, topLevelBlockIds } from "@axon/page-doc";
import { prisma } from "../../../../__tests__/setup.js";
import { buildMixedPage } from "../../../../../../../packages/page-doc/dist/__tests__/fixtures.js";
import * as backlinks from "../../page-backlink.service.js";
import * as rowBuilder from "../../page-block-row.js";
import * as snapshots from "../../../entity-snapshot/entity-snapshot.service.js";
import { insertBlock, updateBlock } from "../../page-block.service.js";
import {
  DROP_AFTER_MS,
  PROJECT_FORCE_MS,
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  getLiveDoc,
  leaveLiveDoc,
  projectNow,
  resetLiveDoc,
  whenLiveWorkSettled,
  type LiveDoc,
} from "../registry.js";
import { FENCE_RENEW_EVERY_MS, fenceKey } from "../fence.js";
import { BLOCK_ID_PATTERN, prepareDocument } from "../projection.js";
import {
  ClientDoc,
  ManualTime,
  browserId,
  makeDeps,
  rowsOf,
  seedPage,
  seedWorkspace,
  testRedis,
  versionOf,
} from "./live-test-kit.js";

// The row builder is wrapped so one test can make it refuse a block (the real one runs otherwise).
vi.mock("../../page-block-row.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../page-block-row.js")>();
  return { ...actual, toBlockRow: vi.fn(actual.toBlockRow) };
});
// Two conversions are wrapped so a test can make one row (or a rebuild) fail; the real ones run otherwise.
// `rowToNode` is the package's row-to-node rule (spec 079 R-D17): null means "carry the row opaque".
vi.mock("@axon/page-doc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@axon/page-doc")>();
  return { ...actual, rowToNode: vi.fn(actual.rowToNode), docToYDoc: vi.fn(actual.docToYDoc) };
});
vi.mock("../../page-backlink.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../page-backlink.service.js")>();
  return { ...actual, recomputeBacklinks: vi.fn(actual.recomputeBacklinks) };
});
vi.mock("../../../entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => null) };
});

let redis: Redis;
let time: ManualTime;

beforeEach(() => {
  redis = testRedis();
  time = new ManualTime();
  vi.mocked(backlinks.recomputeBacklinks).mockClear();
  vi.mocked(snapshots.recordSnapshot).mockClear();
});

afterEach(async () => {
  const actual = await vi.importActual<typeof import("@axon/page-doc")>("@axon/page-doc");
  vi.mocked(pageDoc.rowToNode).mockImplementation(actual.rowToNode);
  vi.mocked(pageDoc.docToYDoc).mockImplementation(actual.docToYDoc);
  __resetLiveRegistryForTests();
  await redis.quit();
});

async function open(pageId: string, overrides: Parameters<typeof makeDeps>[2] = {}) {
  const kit = makeDeps(redis, time, overrides);
  const acquired = await acquireLiveDoc(kit.deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  acquired.live.sockets.add("socket-1");
  const client = new ClientDoc(Y.encodeStateAsUpdate(acquired.live.ydoc));
  return { ...kit, live: acquired.live, client };
}

async function send(kit: { deps: Parameters<typeof applyClientUpdate>[0]; live: LiveDoc }, update: Uint8Array, userId: string) {
  await applyClientUpdate(kit.deps, kit.live, update, userId);
}

/** Every column of a row, for byte-identical comparisons. */
async function snapshotRow(id: string) {
  return prisma.pageBlock.findUniqueOrThrow({ where: { id } });
}

describe("projection: rows follow the document", () => {
  it("typing a character updates exactly one row within 2 s and bumps contentVersion by one", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    const before = await rowsOf(page.id);
    const v0 = await versionOf(page.id);

    await send(kit, kit.client.type(blockIds[1]!, "!"), user.id);
    await time.advance(1999);
    expect(await versionOf(page.id)).toBe(v0);
    await time.advance(1);

    expect(await versionOf(page.id)).toBe(v0 + 1);
    const after = await rowsOf(page.id);
    expect(after.map((r) => r.id)).toEqual(blockIds);
    expect(after[1]!.plainText).toBe("two!");
    expect(after[1]!.updatedById).toBe(user.id);
    expect(after[1]!.updatedAt.getTime()).toBeGreaterThan(before[1]!.updatedAt.getTime() - 1);
    // the other rows are untouched, column for column
    expect(after[0]).toEqual(before[0]);
    expect(after[2]).toEqual(before[2]);
    expect(kit.live.projectedVersion).toBe(v0 + 1);
  });

  it("continuous typing for 25 s projects at least twice", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    const v0 = await versionOf(page.id);
    for (let t = 0; t < 25_000; t += 500) {
      await send(kit, kit.client.type(blockIds[0]!, "x"), user.id);
      await time.advance(500);
    }
    expect((await versionOf(page.id)) - v0).toBeGreaterThanOrEqual(2);
  });

  it("a new top-level paragraph creates one row at its position and leaves the other ids alone", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    const id = browserId();
    await send(kit, kit.client.insertParagraph(1, id, "inserted"), user.id);
    const result = await projectNow(kit.deps, kit.live);
    expect(result.status).toBe("ok");

    const rows = await rowsOf(page.id);
    expect(rows.map((r) => r.id)).toEqual([blockIds[0], id, blockIds[1], blockIds[2]]);
    expect(rows.map((r) => r.position)).toEqual([0, 1, 2, 3]);
    expect(rows[1]!.createdById).toBe(user.id);
    expect(rows[1]!.parentBlockId).toBeNull();
    expect(rows[1]!.plainText).toBe("inserted");
  });

  it("deleting a node deletes its row", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    await send(kit, kit.client.deleteBlock(blockIds[1]!), user.id);
    await projectNow(kit.deps, kit.live);
    expect((await rowsOf(page.id)).map((r) => r.id)).toEqual([blockIds[0], blockIds[2]]);
  });

  it("the 126-row production fixture round-trips with no row changed when nothing was edited", async () => {
    const { page, user } = await seedPage([]);
    const stored = buildMixedPage(126);
    await prisma.pageBlock.createMany({
      data: stored.map((b, i) => ({
        id: b.id,
        pageId: page.id,
        type: b.type,
        content: (b.content ?? {}) as Prisma.InputJsonValue,
        props: (b.props ?? {}) as Prisma.InputJsonValue,
        direction: b.direction ?? "auto",
        position: i,
        createdById: user.id,
      })),
    });
    const before = await rowsOf(page.id);
    expect(before.some((r) => !isCanonical({ id: r.id, type: r.type, content: r.content, props: r.props, direction: r.direction }))).toBe(true);
    const v0 = await versionOf(page.id);

    const kit = await open(page.id);
    const result = await projectNow(kit.deps, kit.live);

    expect(result).toEqual({ status: "ok", version: v0 });
    expect(await versionOf(page.id)).toBe(v0);
    expect(await rowsOf(page.id)).toEqual(before);
    expect(await prisma.pageBlockLegacy.count()).toBe(0);
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual(before.map((r) => r.id));
  });

  it("an old-shape row that is edited is written canonical and its original goes to PageBlockLegacy; the others are not touched", async () => {
    const { page, user } = await seedPage([]);
    const legacy = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: { text: "old shape" }, props: {}, position: 0, direction: "auto", createdById: user.id },
    });
    const untouched = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: { text: "also old" }, props: {}, position: 1, direction: "auto", createdById: user.id },
    });
    const untouchedBefore = await snapshotRow(untouched.id);
    const kit = await open(page.id);
    await send(kit, kit.client.type(legacy.id, " edited"), user.id);
    await projectNow(kit.deps, kit.live);

    const row = await snapshotRow(legacy.id);
    expect(row.plainText).toBe("old shape edited");
    expect(isCanonical({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction })).toBe(true);
    const saved = await prisma.pageBlockLegacy.findMany();
    expect(saved.map((s) => s.blockId)).toEqual([legacy.id]);
    expect(saved[0]!.pageId).toBe(page.id);
    expect((saved[0]!.row as { content: unknown }).content).toEqual({ text: "old shape" });
    expect(await snapshotRow(untouched.id)).toEqual(untouchedBefore);

    // a second edit does not replace the saved original
    await send(kit, kit.client.type(legacy.id, " again"), user.id);
    await projectNow(kit.deps, kit.live);
    expect(await prisma.pageBlockLegacy.count()).toBe(1);
    expect(((await prisma.pageBlockLegacy.findFirstOrThrow()).row as { content: unknown }).content).toEqual({ text: "old shape" });
  });

  it("the block service's update of an old-shape row also saves the original first", async () => {
    const { page, user } = await seedPage([]);
    const legacy = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: { text: "rest old" }, props: {}, position: 0, direction: "auto", createdById: user.id },
    });
    const result = await updateBlock(prisma, legacy.id, { content: { text: "rest new" }, updatedById: user.id });
    expect("data" in result).toBe(true);
    const saved = await prisma.pageBlockLegacy.findUniqueOrThrow({ where: { blockId: legacy.id } });
    expect((saved.row as { content: unknown }).content).toEqual({ text: "rest old" });

    // a canonical row gets no copy
    const canonical = await prisma.pageBlock.findUniqueOrThrow({ where: { id: legacy.id } });
    await updateBlock(prisma, canonical.id, { content: { text: "third" }, updatedById: user.id });
    expect(((await prisma.pageBlockLegacy.findUniqueOrThrow({ where: { blockId: legacy.id } })).row as { content: unknown }).content).toEqual({
      text: "rest old",
    });
    expect(await prisma.pageBlockLegacy.count()).toBe(1);
  });

  it("two overlapping projectNow calls write once", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    const v0 = await versionOf(page.id);
    await send(kit, kit.client.type(blockIds[0]!, "?"), user.id);
    const [a, b] = await Promise.all([projectNow(kit.deps, kit.live), projectNow(kit.deps, kit.live)]);
    expect(await versionOf(page.id)).toBe(v0 + 1);
    expect(a).toEqual({ status: "ok", version: v0 + 1 });
    expect(b).toEqual({ status: "ok", version: v0 + 1 });
  });

  it("an update that arrives during a pass is stored by the follow-up pass", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    await send(kit, kit.client.type(blockIds[0]!, "A"), user.id);
    const first = projectNow(kit.deps, kit.live);
    // the pass has taken its copy of the document; this arrives while it is running
    await send(kit, kit.client.type(blockIds[2]!, "B"), user.id);
    const second = projectNow(kit.deps, kit.live);
    await Promise.all([first, second]);
    const rows = await rowsOf(page.id);
    expect(rows[0]!.plainText).toBe("oneA");
    expect(rows[2]!.plainText).toBe("threeB");
  });

  it("the empty placeholder projects to zero rows, and a page whose only content is deleted ends with zero rows", async () => {
    const empty = await seedPage([]);
    const kitEmpty = await open(empty.page.id);
    const v0 = await versionOf(empty.page.id);
    expect(await projectNow(kitEmpty.deps, kitEmpty.live)).toEqual({ status: "ok", version: v0 });
    expect(await rowsOf(empty.page.id)).toEqual([]);

    const one = await seedPage(["only"]);
    const kit = await open(one.page.id);
    await send(kit, kit.client.deleteBlock(one.blockIds[0]!), one.user.id);
    await projectNow(kit.deps, kit.live);
    expect(await rowsOf(one.page.id)).toEqual([]);
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual([null]);
  });

  it("a soft-deleted page is never written: the document is dropped instead", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    const before = await rowsOf(page.id);
    await send(kit, kit.client.type(blockIds[0]!, "late"), user.id);
    await prisma.page.update({ where: { id: page.id }, data: { deletedAt: new Date() } });
    const v0 = await versionOf(page.id);

    expect((await projectNow(kit.deps, kit.live)).status).toBe("external_write");
    expect(await rowsOf(page.id)).toEqual(before);
    expect(await versionOf(page.id)).toBe(v0);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(await redis.get(`page-live:${page.id}`)).toBeNull();
  });
});

describe("projection: ids from the document are not trusted", () => {
  it("an id naming a block of another page (same workspace, and another workspace) gets a new id here; that row is untouched", async () => {
    const ws = await seedWorkspace("a");
    const target = await seedPage(["mine"], ws);
    const sameWorkspace = await seedPage(["neighbour"], ws);
    const otherWorkspace = await seedPage(["foreign"]);
    const neighbourBefore = await snapshotRow(sameWorkspace.blockIds[0]!);
    const foreignBefore = await snapshotRow(otherWorkspace.blockIds[0]!);

    const kit = await open(target.page.id);
    await send(kit, kit.client.insertParagraph(1, sameWorkspace.blockIds[0]!, "overwrite neighbour"), target.user.id);
    await send(kit, kit.client.insertParagraph(2, otherWorkspace.blockIds[0]!, "overwrite foreign"), target.user.id);
    expect((await projectNow(kit.deps, kit.live)).status).toBe("ok");

    expect(await snapshotRow(sameWorkspace.blockIds[0]!)).toEqual(neighbourBefore);
    expect(await snapshotRow(otherWorkspace.blockIds[0]!)).toEqual(foreignBefore);
    const rows = await rowsOf(target.page.id);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.plainText)).toEqual(["mine", "overwrite neighbour", "overwrite foreign"]);
    const ids = rows.map((r) => r.id);
    expect(ids).not.toContain(sameWorkspace.blockIds[0]);
    expect(ids).not.toContain(otherWorkspace.blockIds[0]);
    for (const id of ids.slice(1)) expect(id).toMatch(BLOCK_ID_PATTERN);
    // the document carries the new ids too, so the next pass does not create them again
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual(ids);
  });

  it("a deleted foreign id cannot be used to move or delete the other page's row", async () => {
    const ws = await seedWorkspace("a");
    const target = await seedPage(["mine"], ws);
    const other = await seedPage(["theirs", "theirs too"], ws);
    const before = await rowsOf(other.page.id);
    const kit = await open(target.page.id);
    // put the foreign id in and project, then take it out again
    await send(kit, kit.client.insertParagraph(0, other.blockIds[1]!, "x"), target.user.id);
    await projectNow(kit.deps, kit.live);
    const local = topLevelBlockIds(kit.live.ydoc);
    const client2 = new ClientDoc(Y.encodeStateAsUpdate(kit.live.ydoc));
    await send({ deps: kit.deps, live: kit.live }, client2.deleteBlock(local[0]!), target.user.id);
    await projectNow(kit.deps, kit.live);
    expect(await rowsOf(other.page.id)).toEqual(before);
  });

  it("a 10 KB id and an id with odd characters are replaced", async () => {
    const { page, user } = await seedPage(["a"]);
    const kit = await open(page.id);
    const long = `c${"a".repeat(10_240)}`;
    const odd = `x"; DROP TABLE "PageBlock"; --<script>`;
    await send(kit, kit.client.insertParagraph(1, long, "long"), user.id);
    await send(kit, kit.client.insertParagraph(2, odd, "odd"), user.id);
    await projectNow(kit.deps, kit.live);

    const rows = await rowsOf(page.id);
    expect(rows.map((r) => r.plainText)).toEqual(["a", "long", "odd"]);
    for (const row of rows.slice(1)) {
      expect(row.id).toMatch(BLOCK_ID_PATTERN);
      expect(row.id.length).toBeLessThanOrEqual(26);
    }
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual(rows.map((r) => r.id));
  });

  it("a duplicate blockId yields two rows with distinct ids, the first keeping the original", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    await send(kit, kit.client.setBlockId(2, blockIds[0]!), user.id);
    await projectNow(kit.deps, kit.live);
    const rows = await rowsOf(page.id);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.id).toBe(blockIds[0]);
    expect(rows[1]!.id).toBe(blockIds[1]);
    expect(rows[2]!.id).not.toBe(blockIds[0]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
    expect(rows[2]!.plainText).toBe("three");
  });

  it("the server's new ids reach the room as an update", async () => {
    const { page, user } = await seedPage(["a"]);
    const kit = await open(page.id);
    await send(kit, kit.client.insertParagraph(1, "not-ours", "x"), user.id);
    kit.emitted.length = 0;
    await projectNow(kit.deps, kit.live);
    const updates = kit.emitted.filter((e) => e.event === "page:update");
    expect(updates).toHaveLength(1);
    const update = (updates[0]!.payload as { update: Uint8Array }).update;
    Y.applyUpdate(kit.client.doc, update);
    expect(topLevelBlockIds(kit.client.doc)).toEqual(topLevelBlockIds(kit.live.ydoc));
  });
});

describe("projection: unreadable documents", () => {
  it("a document with an unknown node type writes nothing and is reset from rows under a new epoch", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    const before = await rowsOf(page.id);
    const v0 = await versionOf(page.id);
    const epoch = kit.live.epoch;
    await send(kit, kit.client.type(blockIds[0]!, " lost"), user.id);
    await send(
      kit,
      kit.client.capture(() => {
        const bogus = new Y.XmlElement("bogusNode");
        bogus.setAttribute("blockId", browserId());
        kit.client.fragment.insert(0, [bogus]);
      }),
      user.id,
    );
    kit.emitted.length = 0;

    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "external_write" });
    expect(await rowsOf(page.id)).toEqual(before);
    expect(await versionOf(page.id)).toBe(v0);
    expect(kit.live.epoch).not.toBe(epoch);
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual(blockIds);
    // The typing is kept as a page version, the unknown node left out (fix round 2 of phases 10-11, R1).
    expect(kit.emitted.filter((e) => e.event === "page:reset")).toEqual([
      { pageId: page.id, event: "page:reset", payload: { pageId: page.id, epoch: kit.live.epoch, reason: "external", dropped: "partial" } },
    ]);
    const logged = kit.logLines.filter((l) => l.msg.includes("reset"));
    expect(logged).toHaveLength(2);
    expect(logged[0]!.obj).toMatchObject({ pageId: page.id, errorClass: expect.any(String) });
    expect(logged[1]!.obj).toMatchObject({ pageId: page.id, outcome: "partial", skipped: 1 });
    for (const line of logged) expect(JSON.stringify(line.obj)).not.toContain("lost");
  });

  it("an id generator that fails writes nothing and resets", async () => {
    const { page, user } = await seedPage(["a"]);
    const kit = await open(page.id, {
      newBlockId: () => {
        throw new Error("no ids today");
      },
    });
    const epoch = kit.live.epoch;
    await send(kit, kit.client.insertParagraph(1, "needs-a-new-id", "x"), user.id);
    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "external_write" });
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["a"]);
    expect(kit.live.epoch).not.toBe(epoch);
  });

  it("a mark the schema does not know writes nothing and resets", async () => {
    const { page, user } = await seedPage(["a"]);
    const kit = await open(page.id);
    const epoch = kit.live.epoch;
    await send(
      kit,
      kit.client.capture(() => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute("blockId", browserId());
        const t = new Y.XmlText();
        t.insert(0, "x", { notAMark: {} });
        p.insert(0, [t]);
        kit.client.fragment.insert(1, [p]);
      }),
      user.id,
    );
    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "external_write" });
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["a"]);
    expect(kit.live.epoch).not.toBe(epoch);
  });

  it("a block the row builder rejects (reject mode) writes nothing and resets", async () => {
    const { page, user, blockIds } = await seedPage(["a", "b"]);
    const kit = await open(page.id);
    const epoch = kit.live.epoch;
    const v0 = await versionOf(page.id);
    await send(kit, kit.client.type(blockIds[0]!, "1"), user.id);
    await send(kit, kit.client.type(blockIds[1]!, "2"), user.id);
    const actual = await vi.importActual<typeof import("../../page-block-row.js")>("../../page-block-row.js");
    vi.mocked(rowBuilder.toBlockRow).mockImplementation((input, opts) => {
      expect(opts?.onUnrecognised).toBe("reject");
      if (input.id === blockIds[1]) throw new actual.BlockContentError(input.type);
      return actual.toBlockRow(input, opts);
    });
    try {
      expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "external_write" });
    } finally {
      vi.mocked(rowBuilder.toBlockRow).mockImplementation(actual.toBlockRow);
    }
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["a", "b"]);
    expect(await versionOf(page.id)).toBe(v0);
    expect(kit.live.epoch).not.toBe(epoch);
  });
});

describe("projection: other writers", () => {
  it("a row written behind the live document's back makes projectNow return external_write and emits page:reset", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    await send(kit, kit.client.type(blockIds[0]!, " mine"), user.id);
    await updateBlock(prisma, blockIds[2]!, { content: { text: "theirs" }, updatedById: user.id });
    const v1 = await versionOf(page.id);
    kit.emitted.length = 0;

    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "external_write" });
    expect(await versionOf(page.id)).toBe(v1);
    const rows = await rowsOf(page.id);
    expect(rows[0]!.plainText).toBe("one");
    expect(rows[2]!.plainText).toBe("theirs");
    const reset = kit.emitted.filter((e) => e.event === "page:reset");
    expect(reset).toHaveLength(1);
    expect(reset[0]!.payload).toEqual({ pageId: page.id, epoch: kit.live.epoch, reason: "external", dropped: "version" });
    expect(kit.live.projectedVersion).toBe(v1);
  });

  it("delete-then-undo of a whiteboard node restores the row id and homeBlockId", async () => {
    const { page, user } = await seedPage(["intro"]);
    const board = await prisma.whiteboard.create({
      data: { workspaceId: page.workspaceId, title: "Board", ownerId: user.id, homePageId: page.id },
    });
    const block = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "whiteboard", content: {}, props: { whiteboardId: board.id }, position: 1, direction: "auto", createdById: user.id },
    });
    await prisma.whiteboard.update({ where: { id: board.id }, data: { homeBlockId: block.id } });

    const kit = await open(page.id);
    const undo = new Y.UndoManager(kit.client.fragment);
    await send(kit, kit.client.capture(() => kit.client.fragment.delete(1, 1)), user.id);
    await projectNow(kit.deps, kit.live);
    expect(await prisma.pageBlock.findUnique({ where: { id: block.id } })).toBeNull();
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: board.id } })).homeBlockId).toBeNull();

    await send(kit, kit.client.capture(() => undo.undo()), user.id);
    await projectNow(kit.deps, kit.live);
    const restored = await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } });
    expect(restored.props).toEqual({ whiteboardId: board.id });
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: board.id } })).homeBlockId).toBe(block.id);
  });

  it("the re-link only touches a board whose home page is this page, in this page's workspace", async () => {
    const ws = await seedWorkspace("a");
    const { page, user } = await seedPage(["intro"], ws);
    const elsewhere = await seedPage(["x"], ws);
    const foreignWs = await seedWorkspace("b");
    const foreignBoard = await prisma.whiteboard.create({
      data: { workspaceId: foreignWs.workspace.id, title: "Foreign", ownerId: foreignWs.user.id, homePageId: page.id },
    });
    const otherPageBoard = await prisma.whiteboard.create({
      data: { workspaceId: ws.workspace.id, title: "Other page", ownerId: user.id, homePageId: elsewhere.page.id },
    });
    const kit = await open(page.id);
    for (const [i, boardId] of [foreignBoard.id, otherPageBoard.id].entries()) {
      await send(kit, kit.client.insertBlock(1 + i, { id: browserId(), type: "whiteboard", content: {}, props: { whiteboardId: boardId } }), user.id);
    }
    await projectNow(kit.deps, kit.live);
    expect((await rowsOf(page.id)).map((r) => r.type)).toEqual(["paragraph", "whiteboard", "whiteboard"]);
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: foreignBoard.id } })).homeBlockId).toBeNull();
    expect((await prisma.whiteboard.findUniqueOrThrow({ where: { id: otherPageBoard.id } })).homeBlockId).toBeNull();
  });
});

describe("projection: after commit", () => {
  it("backlinks, a snapshot and page:updated happen once per committed pass", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    await send(kit, kit.client.type(blockIds[0]!, "+"), user.id);
    await projectNow(kit.deps, kit.live);
    await projectNow(kit.deps, kit.live); // nothing changed: no second round

    expect(vi.mocked(backlinks.recomputeBacklinks)).toHaveBeenCalledTimes(1);
    const [backlinkPrisma, backlinkPage] = vi.mocked(backlinks.recomputeBacklinks).mock.calls[0]!;
    expect(backlinkPrisma).toBe(prisma); // by identity: the client is a proxy deep equality cannot walk
    expect(backlinkPage).toBe(page.id);
    expect(vi.mocked(snapshots.recordSnapshot)).toHaveBeenCalledTimes(1);
    const [snapshotPrisma, snapshotInput] = vi.mocked(snapshots.recordSnapshot).mock.calls[0]!;
    expect(snapshotPrisma).toBe(prisma);
    expect(snapshotInput).toEqual({
      entityType: "PAGE",
      entityId: page.id,
      source: "USER",
      authorId: user.id,
    });
    expect(kit.workspaceEmitted).toEqual([{ workspaceId: page.workspaceId, event: "page:updated", payload: { pageId: page.id } }]);
  });

  it("a failure in backlinks, snapshot or the emit is logged and does not roll the rows back", async () => {
    const { page, user, blockIds } = await seedPage();
    vi.mocked(backlinks.recomputeBacklinks).mockRejectedValueOnce(new Error("backlinks down"));
    vi.mocked(snapshots.recordSnapshot).mockRejectedValueOnce(new Error("snapshots down"));
    const kit = await open(page.id, {
      emitToWorkspace: () => {
        throw new Error("socket down");
      },
    });
    const v0 = await versionOf(page.id);
    await send(kit, kit.client.type(blockIds[0]!, "+"), user.id);
    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "ok", version: v0 + 1 });
    expect((await rowsOf(page.id))[0]!.plainText).toBe("one+");
    expect(kit.logLines.filter((l) => l.level === "warn" && l.msg.includes("after projection"))).toHaveLength(3);
  });
});

describe("projection: normalised comparison", () => {
  it("a stored row is compared structurally, not by its JSON text", async () => {
    const { page, user } = await seedPage([]);
    // canonical content with keys in an unusual order
    const canonical = normalizeBlock({ id: "x", type: "heading", content: "Title", props: { level: 2 } });
    const reordered = Object.fromEntries(Object.entries(canonical.content as Record<string, unknown>).reverse());
    const row = await prisma.pageBlock.create({
      data: {
        pageId: page.id,
        type: "heading",
        content: reordered as Prisma.InputJsonValue,
        props: { level: 2 },
        position: 0,
        direction: "auto",
        createdById: user.id,
      },
    });
    const before = await snapshotRow(row.id);
    const kit = await open(page.id);
    const v0 = await versionOf(page.id);
    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "ok", version: v0 });
    expect(await snapshotRow(row.id)).toEqual(before);
  });
});

/** Holds the next `$transaction` until `release`; `entered` resolves once a caller is waiting in it. */
function holdNextTransaction() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const original = prisma.$transaction.bind(prisma);
  const spy = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (...args: Parameters<typeof original>) => {
    reached();
    await gate;
    return original(...args);
  });
  return { entered, release, restore: () => spy.mockRestore() };
}

/** Fires the timers asked for with `afterMs` now, without moving the clock past anything else. */
async function fire(afterMs: number): Promise<void> {
  for (const timer of time.pending(afterMs)) {
    timer.fired = true;
    timer.run();
  }
  await whenLiveWorkSettled();
}

describe("projection: passes and resets", () => {
  it("a pass that commits after the fence was lost still runs its after-commit steps", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    await send(kit, kit.client.type(blockIds[0]!, "+"), user.id);
    const held = holdNextTransaction();
    const pass = projectNow(kit.deps, kit.live);
    await held.entered;
    await redis.set(fenceKey(page.id), "someone-else", "PX", 15_000);
    await fire(FENCE_RENEW_EVERY_MS); // the renewal finds the fence taken: the document is given up
    expect(getLiveDoc(page.id)).toBeUndefined();
    held.release();
    await pass;
    held.restore();

    expect((await rowsOf(page.id))[0]!.plainText).toBe("one+");
    expect(vi.mocked(backlinks.recomputeBacklinks)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(snapshots.recordSnapshot)).toHaveBeenCalledTimes(1);
    expect(kit.workspaceEmitted).toEqual([{ workspaceId: page.workspaceId, event: "page:updated", payload: { pageId: page.id } }]);
  });

  it("a reset waits for the pass in flight and starts from what that pass committed", async () => {
    const { page, user, blockIds } = await seedPage();
    const kit = await open(page.id);
    const v0 = await versionOf(page.id);
    await send(kit, kit.client.type(blockIds[0]!, " kept"), user.id);
    const held = holdNextTransaction();
    const pass = projectNow(kit.deps, kit.live);
    await held.entered;
    kit.emitted.length = 0;
    const reset = resetLiveDoc(kit.deps, page.id, "restore");
    held.release();
    await Promise.all([pass, reset]);
    held.restore();

    expect(await versionOf(page.id)).toBe(v0 + 1);
    expect(kit.live.projectedVersion).toBe(v0 + 1);
    expect(kit.live.ydoc.getXmlFragment("default").toString()).toContain("one kept");
    await time.advance(PROJECT_FORCE_MS);
    expect(await versionOf(page.id)).toBe(v0 + 1); // no conflict, so no second reset
    expect(kit.emitted.filter((e) => e.event === "page:reset").map((e) => e.payload)).toEqual([
      { pageId: page.id, epoch: kit.live.epoch, reason: "restore" },
    ]);
  });
});

describe("projection: rows with a parent and tied positions", () => {
  async function seedNested() {
    const seeded = await seedPage(["a", "b", "c", "d"]);
    const [a, b, , d] = seeded.blockIds;
    // b is a child of a and shares its position; d sits at 7
    await prisma.pageBlock.update({ where: { id: b! }, data: { parentBlockId: a!, position: 0 } });
    await prisma.pageBlock.update({ where: { id: d! }, data: { position: 7 } });
    const rows = await prisma.pageBlock.findMany({ where: { pageId: seeded.page.id } });
    const expected = [...rows]
      .sort((x, y) => x.position - y.position || x.createdAt.getTime() - y.createdAt.getTime() || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .map((row) => row.id);
    return { ...seeded, expected };
  }

  it("opening and closing such a page writes nothing: same rows, same contentVersion, no snapshot", async () => {
    const { page, expected } = await seedNested();
    const rowsBefore = await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { id: "asc" } });
    const pageBefore = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    const kit = await open(page.id);
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual(expected);
    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "ok", version: pageBefore.contentVersion });
    await leaveLiveDoc(kit.deps, page.id, "socket-1");
    await time.advance(DROP_AFTER_MS);
    expect(getLiveDoc(page.id)).toBeUndefined();

    expect(await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { id: "asc" } })).toEqual(rowsBefore);
    const pageAfter = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(pageAfter.contentVersion).toBe(pageBefore.contentVersion);
    expect(pageAfter.updatedAt).toEqual(pageBefore.updatedAt);
    expect(vi.mocked(snapshots.recordSnapshot)).not.toHaveBeenCalled();
  });

  it("after one real edit the rows are top-level, 0..n-1, in the load order, none lost", async () => {
    const { page, user, blockIds, expected } = await seedNested();
    const kit = await open(page.id);
    await send(kit, kit.client.type(blockIds[2]!, "!"), user.id);
    await projectNow(kit.deps, kit.live);
    const rows = await rowsOf(page.id);
    expect(rows.map((r) => r.id)).toEqual(expected);
    expect(rows.map((r) => r.position)).toEqual([0, 1, 2, 3]);
    expect(rows.every((r) => r.parentBlockId === null)).toBe(true);
    expect(new Map(rows.map((r) => [r.id, r.plainText]))).toEqual(
      new Map([
        [blockIds[0]!, "a"],
        [blockIds[1]!, "b"],
        [blockIds[2]!, "c!"],
        [blockIds[3]!, "d"],
      ]),
    );
  });
});

describe("projection: ids this page has had", () => {
  it("delete then undo keeps a row id of any shape that was a row of this page", async () => {
    const { page, user, blockIds } = await seedPage(["kept"]);
    const seedId = `seed-intro-${Math.random().toString(36).slice(2, 8)}`;
    await prisma.pageBlock.create({
      data: {
        id: seedId,
        pageId: page.id,
        type: "paragraph",
        content: normalizeBlock({ id: "x", type: "paragraph", content: "intro", props: {} }).content as Prisma.InputJsonValue,
        props: {},
        position: 1,
        direction: "auto",
        plainText: "intro",
        createdById: user.id,
      },
    });
    const kit = await open(page.id);
    const undo = new Y.UndoManager(kit.client.fragment);
    await send(kit, kit.client.deleteBlock(seedId), user.id);
    await projectNow(kit.deps, kit.live);
    expect((await rowsOf(page.id)).map((r) => r.id)).toEqual([blockIds[0]]);

    await send(kit, kit.client.capture(() => undo.undo()), user.id);
    await projectNow(kit.deps, kit.live);
    const rows = await rowsOf(page.id);
    expect(rows.map((r) => [r.id, r.plainText])).toEqual([
      [blockIds[0], "kept"],
      [seedId, "intro"],
    ]);
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual([blockIds[0], seedId]);
  });
});

describe("projection: rows that cannot become a node", () => {
  async function poisoned() {
    const seeded = await seedPage();
    const poison = seeded.blockIds[1]!;
    const actual = await vi.importActual<typeof import("@axon/page-doc")>("@axon/page-doc");
    vi.mocked(pageDoc.rowToNode).mockImplementation((row) => (row.id === poison ? null : actual.rowToNode(row)));
    return { ...seeded, poison };
  }

  it("the page opens; the row is carried opaque, never rewritten, and logged once by id", async () => {
    const { page, user, blockIds, poison } = await poisoned();
    const before = await snapshotRow(poison);
    const kit = await open(page.id);
    const node = kit.live.ydoc.getXmlFragment("default").get(1);
    expect(node).toBeInstanceOf(Y.XmlElement);
    const element = node as Y.XmlElement;
    expect(element.nodeName).toBe("island");
    expect(element.getAttribute("blockId")).toBe(poison);
    expect(element.getAttribute("blockType")).toBe("page-live:opaque");

    await send(kit, kit.client.type(blockIds[0]!, "!"), user.id);
    // an editor cannot write into it either: whatever the node says, the row is the server's copy
    await send(kit, kit.client.capture(() => kit.client.element(poison).setAttribute("blockType", "embed")), user.id);
    await projectNow(kit.deps, kit.live);
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["one!", "two", "three"]);
    expect(await snapshotRow(poison)).toEqual(before);

    const logged = kit.logLines.filter((l) => l.obj["blockIds"] !== undefined);
    expect(logged).toEqual([{ level: "warn", obj: { pageId: page.id, blockIds: [poison] }, msg: expect.any(String) }]);
  });

  it("deleted and brought back by undo, the row is created again from the server's copy", async () => {
    const { page, user, poison } = await poisoned();
    const before = await snapshotRow(poison);
    const kit = await open(page.id);
    const undo = new Y.UndoManager(kit.client.fragment);
    await send(kit, kit.client.deleteBlock(poison), user.id);
    await projectNow(kit.deps, kit.live);
    expect((await rowsOf(page.id)).map((r) => r.id)).not.toContain(poison);

    await send(kit, kit.client.capture(() => undo.undo()), user.id);
    await projectNow(kit.deps, kit.live);
    const back = await snapshotRow(poison);
    expect({ type: back.type, content: back.content, props: back.props, direction: back.direction, plainText: back.plainText, position: back.position }).toEqual({
      type: before.type,
      content: before.content,
      props: before.props,
      direction: before.direction,
      plainText: before.plainText,
      position: 1,
    });
  });

  it("an opaque node the server did not make is never stored", async () => {
    const { page, user } = await seedPage(["a"]);
    const kit = await open(page.id);
    const forged = browserId();
    await send(
      kit,
      kit.client.capture(() => {
        const element = new Y.XmlElement("island");
        element.setAttribute("blockId", forged);
        element.setAttribute("blockType", "page-live:opaque");
        kit.client.fragment.insert(1, [element]);
      }),
      user.id,
    );
    await projectNow(kit.deps, kit.live);
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["a"]);
    expect(await prisma.pageBlock.findUnique({ where: { id: forged } })).toBeNull();
  });

  it("a reset that cannot rebuild drops the document, never sends a null epoch, and the next join is told to retry", async () => {
    const { page } = await seedPage();
    const kit = await open(page.id);
    vi.mocked(pageDoc.docToYDoc).mockImplementation(() => {
      throw new Error("cannot rebuild");
    });
    await resetLiveDoc(kit.deps, page.id, "restore");
    expect(getLiveDoc(page.id)).toBeUndefined();
    const resets = kit.emitted.filter((e) => e.event === "page:reset");
    expect(resets.length).toBeGreaterThan(0);
    for (const reset of resets) expect(typeof (reset.payload as { epoch: unknown }).epoch).toBe("string");
    expect(await acquireLiveDoc(kit.deps, page.id)).toEqual({ fenced: true });
    expect(await redis.get(fenceKey(page.id))).toBeNull();
    for (const line of kit.logLines) expect(JSON.stringify(line.obj)).not.toContain("one");
  });
});

describe("fix rounds 2, 3 and 4", () => {
  // Fix round 3: every stored row the fitter changes must still be written as it was when nobody edits it.
  const t = (text: string, marks?: unknown[]) => (marks ? { type: "text", text, marks } : { type: "text", text });
  const P = (...content: unknown[]) => ({ type: "paragraph", content });
  /** A one-cell table; `attrs` are the cell's (none: the spelling the converter writes). */
  const tableOf = (attrs?: Record<string, unknown>, text = "c") => ({
    type: "table",
    content: [{ type: "tableRow", content: [{ type: "tableCell", ...(attrs ? { attrs } : {}), content: [P(t(text))] }] }],
  });
  const UNEDITED: ReadonlyArray<[string, string, unknown, string]> = [
    ["(i) an unknown mark between two runs", "paragraph", P(t("a"), t("b", [{ type: "highlight" }]), t("c")), "abc"],
    ["(ii) marks stored in non-schema order", "paragraph", P(t("x", [{ type: "italic" }, { type: "link", attrs: { href: "https://e.example" } }, { type: "bold" }])), "x"],
    ["(iii) a media node in a paragraph", "paragraph", P(t("see "), { type: "media", attrs: { src: "/uploads/u1/b.pdf", filename: "b.pdf", mimeType: "application/pdf" } }), "see b.pdf"],
    ["(iv) an unknown node", "paragraph", P(t("a"), { type: "zz", content: [t("in")] }, t("b")), "ainb"],
    ["(v) a link with href example.com", "paragraph", P(t("go "), t("there", [{ type: "link", attrs: { href: "example.com" } }])), "go there"],
    ["(vi) a quote holding an empty unknown node", "quote", { type: "blockquote", content: [{ type: "zz" }] }, ""],
    ["(vii) a bold mark on a hardBreak", "paragraph", P(t("a", [{ type: "bold" }]), { type: "hardBreak", marks: [{ type: "bold" }] }, t("b", [{ type: "bold" }])), "a\nb"],
    // Fix round 4: known nodes whose known attributes are stored at their default, or are missing where the converter fills one.
    ["(viii) a table cell with every attribute at its default", "table", tableOf({ colspan: 1, rowspan: 1, colwidth: null }), "c"],
    ["(ix) a numbered list item whose list has start 1", "numberedListItem", { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [P(t("i"))] }] }, "i"],
    ["(x) a quote holding a callout with no attrs", "quote", { type: "blockquote", content: [{ type: "callout", content: [P(t("c"))] }] }, "c"],
    ["(xi) a paragraph holding a mention without a kind", "paragraph", P(t("a"), { type: "mention", attrs: { id: "u1", label: "U" } }), "aU"],
  ];

  it.each(UNEDITED)("opening and closing a page whose row holds %s writes nothing", async (_name, type, content, plainText) => {
    const { page, user } = await seedPage([]);
    await prisma.pageBlock.create({
      data: { pageId: page.id, type, content: content as Prisma.InputJsonValue, props: {}, position: 0, direction: "auto", plainText, createdById: user.id },
    });
    const rowsBefore = await rowsOf(page.id);
    const pageBefore = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    const kit = await open(page.id);
    await leaveLiveDoc(kit.deps, page.id, "socket-1");
    await time.advance(DROP_AFTER_MS);
    expect(getLiveDoc(page.id)).toBeUndefined();

    expect(await rowsOf(page.id)).toEqual(rowsBefore);
    const pageAfter = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(pageAfter.contentVersion).toBe(pageBefore.contentVersion);
    expect(pageAfter.updatedAt).toEqual(pageBefore.updatedAt);
    expect(await prisma.pageBlockLegacy.count({ where: { pageId: page.id } })).toBe(0);
    expect(vi.mocked(snapshots.recordSnapshot)).not.toHaveBeenCalled();
    expect(kit.workspaceEmitted).toEqual([]);
  });

  it("a real edit of a row whose link the converter refuses saves the original row, link and all, to PageBlockLegacy first", async () => {
    const { page, user } = await seedPage([]);
    const original = P(t("go "), t("there", [{ type: "link", attrs: { href: "example.com" } }]));
    const row = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: original as Prisma.InputJsonValue, props: {}, position: 0, direction: "auto", plainText: "go there", createdById: user.id },
    });
    expect(isCanonical({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction })).toBe(false);
    const kit = await open(page.id);
    await send(kit, kit.client.type(row.id, "!"), user.id);
    await projectNow(kit.deps, kit.live);

    const after = await snapshotRow(row.id);
    expect(after.plainText).toBe("go there!");
    expect(JSON.stringify(after.content)).not.toContain('"link"');
    const saved = await prisma.pageBlockLegacy.findUniqueOrThrow({ where: { blockId: row.id } });
    expect((saved.row as { content: unknown }).content).toEqual(original);
  });

  it("fix round 4: a block-service write of a table whose cell holds its default attributes is accepted and stored in the normal form; opening and closing the page then writes nothing", async () => {
    const { page, user } = await seedPage([]);
    const asEditorSends = tableOf({ colspan: 1, rowspan: 1, colwidth: null });
    const inserted = await insertBlock(prisma, { pageId: page.id, type: "table", content: asEditorSends, createdById: user.id });
    expect("data" in inserted).toBe(true);
    const [row] = await rowsOf(page.id);
    expect(row!.content).toEqual(tableOf());
    expect(isCanonical({ id: row!.id, type: row!.type, content: row!.content, props: row!.props, direction: row!.direction })).toBe(true);
    const updated = await updateBlock(prisma, row!.id, { content: tableOf({ colspan: 1, rowspan: 1, colwidth: null }, "d"), updatedById: user.id });
    expect("data" in updated).toBe(true);
    expect((await snapshotRow(row!.id)).content).toEqual(tableOf(undefined, "d"));
    expect(await prisma.pageBlockLegacy.count({ where: { pageId: page.id } })).toBe(0);

    vi.mocked(snapshots.recordSnapshot).mockClear();
    const rowsBefore = await rowsOf(page.id);
    const pageBefore = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    const kit = await open(page.id);
    await leaveLiveDoc(kit.deps, page.id, "socket-1");
    await time.advance(DROP_AFTER_MS);
    expect(getLiveDoc(page.id)).toBeUndefined();
    expect(await rowsOf(page.id)).toEqual(rowsBefore);
    const pageAfter = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(pageAfter.contentVersion).toBe(pageBefore.contentVersion);
    expect(pageAfter.updatedAt).toEqual(pageBefore.updatedAt);
    expect(await prisma.pageBlockLegacy.count({ where: { pageId: page.id } })).toBe(0);
    expect(vi.mocked(snapshots.recordSnapshot)).not.toHaveBeenCalled();
    expect(kit.workspaceEmitted).toEqual([]);
  });

  it("fix round 4: a real edit of a row stored with a cell's default attributes saves the original, attributes and all, to PageBlockLegacy first", async () => {
    const { page, user } = await seedPage([]);
    const original = tableOf({ colspan: 1, rowspan: 1, colwidth: null });
    const row = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "table", content: original as Prisma.InputJsonValue, props: {}, position: 0, direction: "auto", plainText: "c", createdById: user.id },
    });
    // Stored content that differs from its normal form is not canonical, flagged or not.
    expect(isCanonical({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction })).toBe(false);
    const kit = await open(page.id);
    // Type into the cell's paragraph: table → row → cell → paragraph → text.
    const typed = kit.client.capture(() => {
      let node: ReturnType<Y.XmlElement["get"]> = kit.client.element(row.id);
      for (let depth = 0; depth < 4; depth++) {
        if (!(node instanceof Y.XmlElement)) throw new Error("expected an element");
        node = node.get(0);
      }
      if (!(node instanceof Y.XmlText)) throw new Error("expected the cell's text");
      node.insert(node.length, "!");
    });
    await send(kit, typed, user.id);
    await projectNow(kit.deps, kit.live);

    const after = await snapshotRow(row.id);
    expect(after.content).toEqual(tableOf(undefined, "c!"));
    expect(after.plainText).toContain("c!");
    const saved = await prisma.pageBlockLegacy.findUniqueOrThrow({ where: { blockId: row.id } });
    expect((saved.row as { content: unknown }).content).toEqual(original);
  });

  it("an opaque island whose id is a row of this page is never forged (the reviewer's probe)", () => {
    const kept = `c${"a".repeat(24)}`;
    const R = "seed-row-R";
    const ydoc = pageDoc.docToYDoc({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { blockId: kept, dir: "auto" }, content: [{ type: "text", text: "kept" }] },
        { type: "island", attrs: { blockId: R, dir: "auto", blockType: OPAQUE_BLOCK_TYPE, content: null, props: null } },
      ],
    });
    const forged: string[] = [];
    const blocks = prepareDocument(ydoc, { own: new Set([R, kept]), foreign: new Set() }, () => `b_${"0".repeat(24)}`, new Map(), (id) => forged.push(id));
    expect(forged).toEqual([]);
    expect(blocks?.map((b) => b.id)).toEqual([kept, R]);
  });

  it("a saved state with an opaque island for a row that is no longer opaque is not used: the page is rebuilt from rows", async () => {
    const { page, user, blockIds } = await seedPage(["kept"]);
    const R = `seed-row-${Math.random().toString(36).slice(2, 8)}`;
    await prisma.pageBlock.create({
      data: {
        id: R,
        pageId: page.id,
        type: "paragraph",
        content: normalizeBlock({ id: "x", type: "paragraph", content: "row R", props: {} }).content as Prisma.InputJsonValue,
        props: {},
        position: 1,
        direction: "auto",
        plainText: "row R",
        createdById: user.id,
      },
    });
    const rowR = await snapshotRow(R);
    const v0 = await versionOf(page.id);
    // a state saved while R was opaque (by an older process)
    const stale = pageDoc.docToYDoc({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { blockId: blockIds[0], dir: "auto" }, content: [{ type: "text", text: "kept" }] },
        { type: "island", attrs: { blockId: R, dir: "auto", blockType: OPAQUE_BLOCK_TYPE, content: null, props: null } },
      ],
    });
    await prisma.pageCollabState.create({
      data: { pageId: page.id, state: Buffer.from(Y.encodeStateAsUpdate(stale)), epoch: "stale-epoch", projectedVersion: v0 },
    });

    const kit = await open(page.id);
    expect(kit.live.epoch).not.toBe("stale-epoch");
    expect(topLevelBlockIds(kit.live.ydoc)).toEqual([blockIds[0], R]);
    expect(kit.live.ydoc.getXmlFragment("default").toString()).toContain("row R");
    await projectNow(kit.deps, kit.live);
    expect(await snapshotRow(R)).toEqual(rowR);
    expect(await versionOf(page.id)).toBe(v0);
  });
});

describe("projection: rows that projections must leave alone (T093)", () => {
  it("a code block with no language is written once; a later pass that edits another block writes that block only", async () => {
    const { page, user, blockIds } = await seedPage();
    const { user: other } = await seedWorkspace("other");
    const kit = await open(page.id);
    const codeId = browserId();
    // What the editor's ``` shortcut makes: a code block whose language is null, so the live document stores no language.
    await send(
      kit,
      kit.client.capture(() => {
        const result = pageDoc.applyServerOp(
          kit.client.doc,
          {
            op: "insert",
            index: 1,
            block: { id: codeId, type: "codeBlock", content: { type: "codeBlock", content: [{ type: "text", text: "x = 1" }] }, props: { language: null }, direction: "auto" },
          },
          null,
        );
        if (!result.ok) throw new Error(result.reason);
      }),
      user.id,
    );
    expect(kit.client.element(codeId).getAttribute("language")).toBeUndefined();
    expect((await projectNow(kit.deps, kit.live)).status).toBe("ok");
    const codeBefore = await snapshotRow(codeId);
    const thirdBefore = await snapshotRow(blockIds[2]!);

    await send(kit, kit.client.type(blockIds[0]!, "!"), other.id);
    expect((await projectNow(kit.deps, kit.live)).status).toBe("ok");

    const first = await snapshotRow(blockIds[0]!);
    expect(first.plainText).toBe("one!");
    expect(first.updatedById).toBe(other.id);
    // the code block's row is not written again: same updatedAt, same updatedById
    expect(await snapshotRow(codeId)).toEqual(codeBefore);
    expect(await snapshotRow(blockIds[2]!)).toEqual(thirdBefore);
  });

  it("a row whose type is empty is carried opaque: the page opens, another block is edited and projected, the row stays byte-identical", async () => {
    const { page, user, blockIds } = await seedPage();
    const odd = blockIds[1]!;
    await prisma.pageBlock.update({ where: { id: odd }, data: { type: "" } });
    const before = await snapshotRow(odd);
    const kit = await open(page.id);
    const element = kit.live.ydoc.getXmlFragment("default").get(1);
    expect(element).toBeInstanceOf(Y.XmlElement);
    expect((element as Y.XmlElement).getAttribute("blockType")).toBe(OPAQUE_BLOCK_TYPE);

    await send(kit, kit.client.type(blockIds[0]!, "!"), user.id);
    expect(await projectNow(kit.deps, kit.live)).toEqual({ status: "ok", version: expect.any(Number) });
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["one!", before.plainText, "three"]);
    expect(await snapshotRow(odd)).toEqual(before);
    // and the next pass does not reset the page either
    await send(kit, kit.client.type(blockIds[2]!, "?"), user.id);
    expect((await projectNow(kit.deps, kit.live)).status).toBe("ok");
    expect(await snapshotRow(odd)).toEqual(before);
  });
});
