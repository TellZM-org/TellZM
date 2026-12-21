/**
 * Spec 079, task 7: every operation of the block service builds its rows with
 * `toBlockRow` and bumps `Page.contentVersion` exactly once, in the same
 * transaction; a failed operation leaves the version unchanged.
 */
import { describe, it, expect, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { bumpContentVersion } from "../page-block-row.js";
import {
  batchMutate,
  createBlocksRaw,
  deleteBlock,
  insertBlock,
  insertBlocks,
  reorderBlocks,
  replacePageBlocksRaw,
  updateBlock,
  updateBlockRaw,
  type RawBlockInput,
} from "../page-block.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);

async function seedPage() {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${s}`, email: `u_${s}@local`, name: "Test User", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Test Co", slug: `co-${s}` } });
  const workspace = await prisma.workspace.create({
    data: { name: "Test Workspace", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  const page = await prisma.page.create({ data: { workspaceId: workspace.id, title: "My Page", ownerId: user.id } });
  return { user, page };
}

async function versionOf(pageId: string): Promise<number> {
  return (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).contentVersion;
}

function data<T>(r: { error: string; message: string } | { data: T }): T {
  if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
  return r.data;
}

describe("page-block.service: row building", () => {
  it("insertBlock stores canonical content, plainText and detected direction", async () => {
    const { user, page } = await seedPage();
    const dto = data(
      await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "مرحبا" }, createdById: user.id }),
    );
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "مرحبا" }] });
    expect(row.plainText).toBe("مرحبا");
    expect(row.direction).toBe("rtl");
    expect(dto.direction).toBe("rtl");
    expect(dto.createdById).toBe(user.id);
  });

  it("insertBlock answers INVALID_BLOCK_CONTENT for content that has no shape, and writes nothing", async () => {
    const { user, page } = await seedPage();
    const r = await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { weird: 1 }, createdById: user.id });
    expect("error" in r && r.error).toBe("INVALID_BLOCK_CONTENT");
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(0);
    expect(await versionOf(page.id)).toBe(0);
  });

  it("updateBlock merges the patch with the stored row: props alone keep the content, props are replaced not merged", async () => {
    const { user, page } = await seedPage();
    const dto = data(
      await insertBlock(prisma, { pageId: page.id, type: "heading", content: "Hello", props: { level: 1, keep: "me" }, createdById: user.id }),
    );
    const updated = data(await updateBlock(prisma, dto.id, { props: { level: 3 }, updatedById: user.id }));
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.content).toEqual({ type: "heading", content: [{ type: "text", text: "Hello" }] });
    expect(row.props).toEqual({ level: 3 });
    expect(row.plainText).toBe("Hello");
    expect(row.updatedById).toBe(user.id);
    expect(updated.props).toEqual({ level: 3 });
  });

  it("updateBlock re-detects the direction when the content changes and no direction is sent", async () => {
    const { user, page } = await seedPage();
    const dto = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "Hello", createdById: user.id }));
    expect(dto.direction).toBe("ltr");
    const updated = data(await updateBlock(prisma, dto.id, { content: "مرحبا", updatedById: user.id }));
    expect(updated.direction).toBe("rtl");
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.plainText).toBe("مرحبا");
  });

  it("updateBlock answers INVALID_BLOCK_CONTENT and changes nothing", async () => {
    const { user, page } = await seedPage();
    const dto = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "Hello", createdById: user.id }));
    const before = await versionOf(page.id);
    const r = await updateBlock(prisma, dto.id, { content: { weird: 1 }, updatedById: user.id });
    expect("error" in r && r.error).toBe("INVALID_BLOCK_CONTENT");
    expect(await versionOf(page.id)).toBe(before);
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: dto.id } })).plainText).toBe("Hello");
  });

  it("fix round 3: a link the converter refuses (example.com) answers INVALID_BLOCK_CONTENT on insert and update, and nothing is written", async () => {
    const { user, page } = await seedPage();
    const linked = { type: "paragraph", content: [{ type: "text", text: "go", marks: [{ type: "link", attrs: { href: "example.com" } }] }] };
    const dto = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "Hello", createdById: user.id }));
    const before = await versionOf(page.id);
    const inserted = await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: linked, createdById: user.id });
    expect("error" in inserted && inserted.error).toBe("INVALID_BLOCK_CONTENT");
    const updated = await updateBlock(prisma, dto.id, { content: linked, updatedById: user.id });
    expect("error" in updated && updated.error).toBe("INVALID_BLOCK_CONTENT");
    expect(await versionOf(page.id)).toBe(before);
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: dto.id } })).plainText).toBe("Hello");
    // a link the converter keeps is accepted
    const ok = await updateBlock(prisma, dto.id, { content: { type: "paragraph", content: [{ type: "text", text: "go", marks: [{ type: "link", attrs: { href: "https://example.com" } }] }] }, updatedById: user.id });
    expect("data" in ok).toBe(true);
  });

  it("fix round 4: content spelled with default attributes (a table cell as an editor's getJSON gives it) is accepted on insert and update, and stored in the normal form", async () => {
    const { user, page } = await seedPage();
    const table = (attrs?: Record<string, unknown>, text = "c") => ({
      type: "table",
      content: [{ type: "tableRow", content: [{ type: "tableCell", ...(attrs ? { attrs } : {}), content: [{ type: "paragraph", content: [{ type: "text", text }] }] }] }],
    });
    const inserted = data(await insertBlock(prisma, { pageId: page.id, type: "table", content: table({ colspan: 1, rowspan: 1, colwidth: null }), createdById: user.id }));
    const stored = await prisma.pageBlock.findUniqueOrThrow({ where: { id: inserted.id } });
    expect(stored.content).toEqual(table());
    data(await updateBlock(prisma, inserted.id, { content: table({ colspan: 1, rowspan: 1, colwidth: null }, "d"), updatedById: user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: inserted.id } })).content).toEqual(table(undefined, "d"));
    // The other spellings of the findings: a mention without its kind, a nested callout without attrs, an ordered list's start 1.
    const mention = data(
      await insertBlock(prisma, {
        pageId: page.id,
        type: "paragraph",
        content: { type: "paragraph", content: [{ type: "text", text: "a" }, { type: "mention", attrs: { id: "u1", label: "U" } }] },
        createdById: user.id,
      }),
    );
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: mention.id } })).content).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "a" }, { type: "mention", attrs: { kind: "user", id: "u1", label: "U" } }],
    });
    const list = data(
      await insertBlock(prisma, {
        pageId: page.id,
        type: "numberedListItem",
        content: { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "i" }] }] }] },
        createdById: user.id,
      }),
    );
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: list.id } })).content).toEqual({
      type: "orderedList",
      content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "i" }] }] }],
    });
  });

  it("a position-only update does not touch content or plainText", async () => {
    const { user, page } = await seedPage();
    const dto = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "Hello", createdById: user.id }));
    await updateBlock(prisma, dto.id, { position: 9, updatedById: user.id });
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.position).toBe(9);
    expect(row.plainText).toBe("Hello");
  });
});

describe("page-block.service: contentVersion", () => {
  it("insertBlock, updateBlock and deleteBlock each bump the version by exactly one", async () => {
    const { user, page } = await seedPage();
    expect(await versionOf(page.id)).toBe(0);
    const a = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "a", createdById: user.id }));
    expect(await versionOf(page.id)).toBe(1);
    data(await updateBlock(prisma, a.id, { content: "b", updatedById: user.id }));
    expect(await versionOf(page.id)).toBe(2);
    data(await deleteBlock(prisma, a.id));
    expect(await versionOf(page.id)).toBe(3);
  });

  it("reorderBlocks bumps once for any number of moves", async () => {
    const { user, page } = await seedPage();
    const a = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "a", createdById: user.id }));
    const b = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "b", createdById: user.id }));
    const c = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "c", createdById: user.id }));
    const before = await versionOf(page.id);
    data(
      await reorderBlocks(prisma, page.id, [
        { id: a.id, position: 3 },
        { id: b.id, position: 2 },
        { id: c.id, position: 1 },
      ]),
    );
    expect(await versionOf(page.id)).toBe(before + 1);
    const order = (await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { position: "asc" } })).map((r) => r.id);
    expect(order).toEqual([c.id, b.id, a.id]);
  });

  it("batchMutate bumps once for a batch of inserts, updates and deletes", async () => {
    const { user, page } = await seedPage();
    const a = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "a", createdById: user.id }));
    const b = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "b", createdById: user.id }));
    const before = await versionOf(page.id);
    const blocks = data(
      await batchMutate(
        prisma,
        page.id,
        [
          { op: "insert", data: { type: "paragraph", content: { text: "new" }, position: 10 } },
          { op: "insert", data: { type: "heading", content: "Head", props: { level: 2 }, position: 11 } },
          { op: "update", blockId: a.id, data: { content: "changed" } },
          { op: "delete", blockId: b.id },
        ],
        user.id,
      ),
    );
    expect(await versionOf(page.id)).toBe(before + 1);
    expect(blocks).toHaveLength(3);
    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id } });
    expect(rows.map((r) => r.plainText).sort()).toEqual(["Head", "changed", "new"]);
  });

  it("a failed batch leaves the version and the rows unchanged", async () => {
    const { user, page } = await seedPage();
    const a = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "a", createdById: user.id }));
    const before = await versionOf(page.id);
    const r = await batchMutate(
      prisma,
      page.id,
      [
        { op: "update", blockId: a.id, data: { content: "changed" } },
        { op: "insert", data: { type: "paragraph", content: { weird: 1 }, position: 12 } },
      ],
      user.id,
    );
    expect("error" in r && r.error).toBe("INVALID_BLOCK_CONTENT");
    expect(await versionOf(page.id)).toBe(before);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: a.id } });
    expect(row.plainText).toBe("a");
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
  });

  it("createBlocksRaw bumps once for many blocks and rolls back with its transaction", async () => {
    const { user, page } = await seedPage();
    const out = await prisma.$transaction((tx) =>
      createBlocksRaw(
        tx,
        page.id,
        [
          { type: "paragraph", content: "one", position: 1 },
          { type: "paragraph", content: "two", position: 2 },
        ],
        user.id,
      ),
    );
    expect(out.map((b) => b.position)).toEqual([1, 2]);
    expect(await versionOf(page.id)).toBe(1);

    await expect(
      prisma.$transaction(async (tx) => {
        await createBlocksRaw(tx, page.id, [{ type: "paragraph", content: "three", position: 3 }], user.id);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await versionOf(page.id)).toBe(1);
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(2);
  });

  it("createBlocksRaw keeps given ids, parent links and positions, in any order", async () => {
    const { user, page } = await seedPage();
    await prisma.$transaction((tx) =>
      createBlocksRaw(
        tx,
        page.id,
        [
          { id: "child_1", parentBlockId: "parent_1", type: "paragraph", content: "child", position: 5 },
          { id: "parent_1", type: "paragraph", content: "parent", position: 4 },
        ],
        user.id,
      ),
    );
    const child = await prisma.pageBlock.findUniqueOrThrow({ where: { id: "child_1" } });
    expect(child.parentBlockId).toBe("parent_1");
    expect(child.position).toBe(5);
    expect(child.createdById).toBe(user.id);
  });

  it("replacePageBlocksRaw swaps every block of the page and bumps once", async () => {
    const { user, page } = await seedPage();
    data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "old 1", createdById: user.id }));
    data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "old 2", createdById: user.id }));
    const before = await versionOf(page.id);
    await prisma.$transaction((tx) =>
      replacePageBlocksRaw(tx, page.id, [{ id: "kept_id", type: "paragraph", content: "fresh", position: 1 }], user.id),
    );
    expect(await versionOf(page.id)).toBe(before + 1);
    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id } });
    expect(rows.map((r) => [r.id, r.plainText])).toEqual([["kept_id", "fresh"]]);
  });
});

describe("page-block.service: two overlapping updates of one block", () => {
  it("keep both changes (the page lock is taken before the row is read)", async () => {
    const { user, page } = await seedPage();
    for (let round = 0; round < 5; round++) {
      const dto = data(
        await insertBlock(prisma, { pageId: page.id, type: "heading", content: "Hello", props: { level: 1 }, createdById: user.id }),
      );
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let started!: () => void;
      const startedA = new Promise<void>((resolve) => (started = resolve));

      // A changes the content and holds its transaction open.
      const txA = prisma.$transaction(async (tx) => {
        await updateBlockRaw(tx, dto.id, { content: `Changed ${round}`, updatedById: user.id });
        started();
        await gate;
      });
      await startedA;
      // B sends props only while A is still open. It must wait for A and then see A's content.
      const txB = updateBlock(prisma, dto.id, { props: { level: 3 }, updatedById: user.id });
      await new Promise((resolve) => setTimeout(resolve, 150));
      release();
      await Promise.all([txA, txB]);

      const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: dto.id } });
      expect(row.plainText).toBe(`Changed ${round}`);
      expect(row.props).toEqual({ level: 3 });
    }
  });
});

describe("page-block.service: direction", () => {
  async function seedRow(pageId: string, userId: string, direction: string) {
    return prisma.pageBlock.create({
      data: {
        pageId, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "مرحبا" }] },
        props: {}, position: 1, direction, plainText: "مرحبا", createdById: userId,
      },
    });
  }

  it.each(["auto", "ltr", "rtl"])("a props-only or type-only update keeps the stored direction %s", async (dir) => {
    const { user, page } = await seedPage();
    const row = await seedRow(page.id, user.id, dir);
    data(await updateBlock(prisma, row.id, { props: { level: 2 }, updatedById: user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: row.id } })).direction).toBe(dir);
    data(await updateBlock(prisma, row.id, { type: "heading", updatedById: user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: row.id } })).direction).toBe(dir);
  });

  it("updateBlock detects when it sends content without a direction, keeps an explicit 'auto', and keeps the stored value for content with no text", async () => {
    const { user, page } = await seedPage();
    const row = await seedRow(page.id, user.id, "ltr");
    data(await updateBlock(prisma, row.id, { content: "مرحبا", updatedById: user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: row.id } })).direction).toBe("rtl");
    data(await updateBlock(prisma, row.id, { content: "Hello", direction: "auto", updatedById: user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: row.id } })).direction).toBe("auto");
    data(await updateBlock(prisma, row.id, { content: "مرحبا", direction: "ltr", updatedById: user.id }));
    data(await updateBlock(prisma, row.id, { content: "", updatedById: user.id }));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: row.id } })).direction).toBe("ltr");
  });

  it("a batch update never detects: new content keeps the stored direction", async () => {
    const { user, page } = await seedPage();
    const row = await seedRow(page.id, user.id, "ltr");
    data(await batchMutate(prisma, page.id, [{ op: "update", blockId: row.id, data: { content: "مرحبا" } }], user.id));
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: row.id } })).direction).toBe("ltr");
  });

  it("insertBlock and a batch insert detect for an absent or 'auto' direction; keepDirection stores 'auto' as given", async () => {
    const { user, page } = await seedPage();
    const a = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "مرحبا", direction: "auto", createdById: user.id }));
    expect(a.direction).toBe("rtl");
    const b = data(await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "مرحبا", direction: "auto", keepDirection: true, createdById: user.id }));
    expect(b.direction).toBe("auto");
    const blocks = data(
      await batchMutate(prisma, page.id, [{ op: "insert", data: { type: "paragraph", content: "مرحبا", direction: "auto", position: 50 } }], user.id),
    );
    expect(blocks.find((x) => x.position === 50)!.direction).toBe("rtl");
  });
});

describe("page-block.service: createBlocksRaw statements", () => {
  const logged = new PrismaClient({
    datasources: { db: { url: process.env["DATABASE_URL"] } },
    log: [{ emit: "event", level: "query" }],
  });
  afterAll(async () => {
    await logged.$disconnect();
  });

  it("writes 300 blocks with two levels of nesting in at most 3 insert statements, with the same rows and order", async () => {
    const { user, page } = await seedPage();
    const inserts: string[] = [];
    logged.$on("query", (e) => {
      if (/INSERT INTO "public"."PageBlock"/.test(e.query)) inserts.push(e.query);
    });
    // Grandchildren first and roots last: the order of the input must not matter.
    const blocks: RawBlockInput[] = [
      ...Array.from({ length: 100 }, (_, i) => ({ id: `g_${i}`, parentBlockId: `c_${i}`, type: "paragraph", content: `grand ${i}`, position: 300 + i })),
      ...Array.from({ length: 100 }, (_, i) => ({ id: `c_${i}`, parentBlockId: `r_${i}`, type: "paragraph", content: `child ${i}`, position: 200 + i })),
      ...Array.from({ length: 100 }, (_, i) => ({ id: `r_${i}`, type: "paragraph", content: `root ${i}`, position: i })),
    ];
    const out = await logged.$transaction((tx) => createBlocksRaw(tx, page.id, blocks, user.id));

    expect(inserts.length).toBeLessThanOrEqual(3);
    expect(out.map((b) => b.id)).toEqual(blocks.map((b) => b.id));
    expect(out.map((b) => b.position)).toEqual(blocks.map((b) => b.position));
    expect(out.map((b) => b.parentBlockId)).toEqual(blocks.map((b) => b.parentBlockId ?? null));
    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id } });
    expect(rows).toHaveLength(300);
    expect(rows.find((r) => r.id === "g_7")!.plainText).toBe("grand 7");
    expect(rows.find((r) => r.id === "g_7")!.parentBlockId).toBe("c_7");
    expect(await versionOf(page.id)).toBe(1);
  });

  it("keeps the order of the returned rows for blocks without ids", async () => {
    const { user, page } = await seedPage();
    const blocks = Array.from({ length: 40 }, (_, i) => ({ type: "paragraph", content: `n ${i}`, position: 40 - i }));
    const out = await prisma.$transaction((tx) => createBlocksRaw(tx, page.id, blocks, user.id));
    expect(out.map((b) => b.position)).toEqual(blocks.map((b) => b.position));
    const byId = new Map((await prisma.pageBlock.findMany({ where: { pageId: page.id } })).map((r) => [r.id, r.plainText]));
    expect(out.map((b) => byId.get(b.id))).toEqual(blocks.map((b) => b.content));
  });
});

describe("page-block.service: appends take the page lock before they read the last position", () => {
  /** Holds the page lock (a version bump) in an open transaction until `release` is called. */
  async function holdLock(pageId: string, run: () => Promise<unknown>[]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const heldP = new Promise<void>((resolve) => (held = resolve));
    const holder = prisma.$transaction(async (tx) => {
      await bumpContentVersion(tx, pageId);
      held();
      await gate;
    });
    await heldP;
    // Started while the lock is held: both reach the database before either can write.
    const started = run();
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await Promise.all([holder, ...started]);
  }

  const texts = (rows: { plainText: string }[]) => rows.map((r) => r.plainText);

  it("two overlapping insertBlocks of 3 blocks end with 6 distinct contiguous positions, each group in order", async () => {
    for (let round = 0; round < 3; round++) {
      const { user, page } = await seedPage();
      const group = (n: string) => ["1", "2", "3"].map((i) => ({ type: "paragraph", content: `${n}${i}` }));
      await holdLock(page.id, () => [
        insertBlocks(prisma, { pageId: page.id, blocks: group("a"), createdById: user.id }),
        insertBlocks(prisma, { pageId: page.id, blocks: group("b"), createdById: user.id }),
      ]);
      const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { position: "asc" } });
      expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4, 5, 6]);
      const t = texts(rows);
      const first = t[0]![0]!;
      expect(t).toEqual(first === "a" ? ["a1", "a2", "a3", "b1", "b2", "b3"] : ["b1", "b2", "b3", "a1", "a2", "a3"]);
      expect(await versionOf(page.id)).toBe(3);
    }
  });

  it("two overlapping insertBlock calls get distinct positions", async () => {
    const { user, page } = await seedPage();
    await holdLock(page.id, () => [
      insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "x", createdById: user.id }),
      insertBlock(prisma, { pageId: page.id, type: "paragraph", content: "y", createdById: user.id }),
    ]);
    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => r.position)).toEqual([1, 2]);
  });

  it("insertBlocks after a block reads that block's position under the lock", async () => {
    const { user, page } = await seedPage();
    const anchor = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "paragraph", content: {}, props: {}, position: 4, createdById: user.id },
    });
    // While the lock is held another writer moves the anchor to 10 and commits.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const heldP = new Promise<void>((resolve) => (held = resolve));
    const mover = prisma.$transaction(async (tx) => {
      await updateBlockRaw(tx, anchor.id, { position: 10 });
      held();
      await gate;
    });
    await heldP;
    const inserting = insertBlocks(prisma, {
      pageId: page.id, afterBlockId: anchor.id, blocks: [{ type: "paragraph", content: "a" }, { type: "paragraph", content: "b" }], createdById: user.id,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await mover;
    data(await inserting);
    const rows = await prisma.pageBlock.findMany({ where: { pageId: page.id }, orderBy: { position: "asc" } });
    expect(rows.map((r) => r.position)).toEqual([10, 11, 12]);
    const missing = await insertBlocks(prisma, {
      pageId: page.id, afterBlockId: "no-such-block", blocks: [{ type: "paragraph", content: "a" }], createdById: user.id,
    });
    expect(missing).toEqual({ error: "NOT_FOUND", message: "afterBlockId block not found" });
  });
});

describe("page-block.service: createBlocksRaw pairs returned rows with its input", () => {
  it("throws inside the transaction when a returned row does not match its input", async () => {
    const { user, page } = await seedPage();
    const blocks: RawBlockInput[] = [
      { type: "paragraph", content: "one", position: 1 },
      { type: "heading", content: "two", props: { level: 2 }, position: 2 },
    ];
    await expect(
      prisma.$transaction(async (tx) => {
        // The block delegate hands the rows of every INSERT back in the opposite order.
        const reversed = new Proxy(tx, {
          get(target, prop) {
            if (prop !== "pageBlock") return Reflect.get(target, prop);
            return new Proxy(target.pageBlock, {
              get(delegate, name) {
                if (name !== "createManyAndReturn") return Reflect.get(delegate, name);
                return async (args: Parameters<typeof delegate.createManyAndReturn>[0]) =>
                  (await delegate.createManyAndReturn(args)).reverse();
              },
            });
          },
        });
        await createBlocksRaw(reversed, page.id, blocks, user.id);
      }),
    ).rejects.toThrow(/does not match/);
    expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(0);
    expect(await versionOf(page.id)).toBe(0);
  });
});
