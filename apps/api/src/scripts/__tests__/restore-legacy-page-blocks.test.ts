/**
 * Spec 079 T056 (Phase 10): the way back to the previous editor.
 *
 * Real test database and Redis (the API test global-setup's own containers).
 * Pages are seeded the way older code stored them, converted with the real
 * conversion, edited with the real block service, then restored. Besides the
 * task's case, the properties the phase brief asks of a script run in a bad
 * hour: stopped anywhere, a page is untouched or fully restored; re-runnable;
 * pages open live or written meanwhile are skipped and listed; no customer
 * text in the output; unknown arguments exit 2.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, type PageBlock } from "@prisma/client";
import type { Redis } from "ioredis";
import { blockPlainText } from "@axon/page-doc";
import { prisma } from "../../__tests__/setup.js";
import { allFixtures } from "../../../../../packages/page-doc/dist/__tests__/fixtures.js";
import { deleteBlock, insertBlock, updateBlock } from "../../services/page/page-block.service.js";
import { fenceKey } from "../../services/page/live/fence.js";
import { __resetLiveRegistryForTests } from "../../services/page/live/registry.js";
import { testRedis } from "../../services/page/live/__tests__/live-test-kit.js";
import { convertPage } from "../convert-page-blocks.js";
import {
  formatRestoreSummary,
  parseRestoreArgs,
  restorePage,
  runRestore,
  type RestoreSummary,
} from "../restore-legacy-page-blocks.js";

vi.mock("../../services/entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => null) };
});

const __dirname = dirname(fileURLToPath(import.meta.url));

let redis: Redis;

beforeEach(() => {
  redis = testRedis();
});

afterEach(async () => {
  __resetLiveRegistryForTests();
  await redis.quit();
});

// ─── Seeds ───────────────────────────────────────────────────────────────────

const sfx = (): string => randomUUID().replace(/-/g, "").slice(0, 10);

async function seedOwner() {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `clerk_rest_${s}`, email: `rest_${s}@local`, name: "Restore test", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `co-rest-${s}` } });
  const workspace = await prisma.workspace.create({
    data: { name: `WS ${s}`, slug: `ws-rest-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  return { user, workspace };
}

type SeedRow = {
  id?: string;
  type: string;
  content: unknown;
  props?: unknown;
  direction?: string;
  position?: number;
  parentBlockId?: string | null;
  createdAt?: Date;
};

function json(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}

const BEFORE_RELEASE = Date.UTC(2026, 0, 1);

/** A page whose rows are stored exactly as given, the way older code wrote them (edited long before the release). */
async function seedRawPage(rows: SeedRow[]) {
  const { user, workspace } = await seedOwner();
  const page = await prisma.page.create({ data: { workspaceId: workspace.id, title: "Restore page", ownerId: user.id } });
  const ids: string[] = [];
  for (const [i, row] of rows.entries()) {
    const id = row.id ?? `c${sfx()}${String(i).padStart(4, "0")}xxxxxxxxxx`.slice(0, 25);
    await prisma.pageBlock.create({
      data: {
        id,
        pageId: page.id,
        type: row.type,
        ...(row.content !== undefined ? { content: json(row.content) } : {}),
        ...(row.props !== undefined ? { props: json(row.props) } : {}),
        ...(row.direction !== undefined ? { direction: row.direction } : {}),
        position: row.position ?? i,
        parentBlockId: row.parentBlockId ?? null,
        createdById: user.id,
        createdAt: row.createdAt ?? new Date(BEFORE_RELEASE + i * 1000),
        updatedAt: new Date(BEFORE_RELEASE + 3_600_000 + i * 1000),
      },
    });
    ids.push(id);
  }
  return { user, workspace, page, ids };
}

const LOAD_ORDER = [{ position: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];

async function rowsOf(pageId: string): Promise<PageBlock[]> {
  return prisma.pageBlock.findMany({ where: { pageId }, orderBy: LOAD_ORDER });
}

function wholeRow(row: PageBlock) {
  return {
    id: row.id,
    pageId: row.pageId,
    parentBlockId: row.parentBlockId,
    type: row.type,
    content: row.content,
    props: row.props,
    position: row.position,
    direction: row.direction,
    plainText: row.plainText,
    createdById: row.createdById,
    updatedById: row.updatedById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Every column of the page and its rows. `contentVersion` is left out: it is the
 * new code's write counter (the previous code never reads it), and every writer,
 * the conversion and the restore included, only ever raises it.
 */
async function snapshot(pageId: string) {
  const { contentVersion: _version, ...page } = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
  return {
    page: { ...page, createdAt: page.createdAt.toISOString(), updatedAt: page.updatedAt.toISOString(), deletedAt: page.deletedAt?.toISOString() ?? null },
    rows: (await rowsOf(pageId)).map(wholeRow),
  };
}

async function versionOf(pageId: string): Promise<number> {
  return (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).contentVersion;
}

/** Everything a restore may change, for "nothing changed". */
async function wholeState(pageId: string) {
  return {
    ...(await snapshot(pageId)),
    legacy: (await prisma.pageBlockLegacy.findMany({ where: { pageId }, orderBy: { blockId: "asc" } })).map((l) => ({ ...l, savedAt: l.savedAt.toISOString() })),
    collab: (await prisma.pageCollabState.findMany({ where: { pageId } })).map((c) => ({ ...c, updatedAt: c.updatedAt.toISOString() })),
  };
}

const text = (t: string, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>) => (marks ? { type: "text", text: t, marks } : { type: "text", text: t });
const para = (...inline: unknown[]) => (inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" });

/** Today's paragraph editor: a paragraph holding an upload and a list; the conversion splits it into rows. */
const SPLIT_DOC = {
  type: "doc",
  content: [
    para(text("Before the picture")),
    { type: "media", attrs: { src: "/uploads/cat.png", alt: "A cat", mimeType: "image/png", filename: "cat.png" } },
    { type: "bulletList", content: [{ type: "listItem", content: [para(text("first"))] }, { type: "listItem", content: [para(text("second"))] }] },
  ],
};

async function addCollabState(pageId: string): Promise<void> {
  await prisma.pageCollabState.create({ data: { pageId, state: Buffer.from([0, 0]), epoch: "an-epoch", projectedVersion: 1 } });
}

const isSplitMarker = (row: unknown): boolean => typeof row === "object" && row !== null && !Array.isArray(row) && "splitFrom" in row;

/** The task's page: every kind of row the way back meets. */
async function seedTaskPage() {
  const seeded = await seedRawPage([
    { type: "paragraph", content: { text: "Intro **bold**" }, position: 10 },
    { type: "heading", content: "Title", props: { level: 2 }, position: 20 },
    { type: "bulletListItem", content: { text: "one\ntwo" }, position: 30 },
    { type: "embed", content: {}, props: { url: "https://example.com/embed", provider: "generic" }, position: 40 },
    { type: "paragraph", content: SPLIT_DOC, position: 50 },
    { type: "paragraph", content: "Tail with a parent", position: 55 },
    { type: "divider", content: {}, position: 70 },
  ]);
  // A row with a parent, the way older code could store one.
  await prisma.pageBlock.update({ where: { id: seeded.ids[5]! }, data: { parentBlockId: seeded.ids[0]! } });
  return seeded;
}

// ─── T056 ────────────────────────────────────────────────────────────────────

describe("T056: convert, edit one block, add one, delete one, then restore", () => {
  it("the edited block shows its pre-conversion content, the added one is a plain-text paragraph in its place, the deleted one stays gone", async () => {
    const { page, ids, user } = await seedTaskPage();
    const before = await snapshot(page.id);
    const releasedAt = new Date(Date.now() - 1000);

    const converted = await convertPage(prisma, page.id, "apply");
    expect(converted.status).toBe("converted");
    expect((await prisma.pageBlockLegacy.findMany({ where: { pageId: page.id } })).some((l) => isSplitMarker(l.row))).toBe(true);

    // People work on the new editor: one edit, one paragraph and one island added, one block deleted.
    expect(await updateBlock(prisma, ids[1]!, { content: { text: "Edited title" }, updatedById: user.id })).toHaveProperty("data");
    const added = await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "Added since" }, afterBlockId: ids[2]!, createdById: user.id });
    const island = await insertBlock(prisma, {
      pageId: page.id,
      type: "embed",
      content: {},
      props: { url: "https://example.com/added", provider: "generic" },
      afterBlockId: ids[3]!,
      createdById: user.id,
    });
    if (!("data" in added) || !("data" in island)) throw new Error("insert failed");
    expect(await deleteBlock(prisma, ids[6]!)).toHaveProperty("data");
    await addCollabState(page.id);
    const islandBefore = (await prisma.pageBlock.findUniqueOrThrow({ where: { id: island.data.id } }));
    const pageBefore = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });

    const result = await restorePage(prisma, page.id, "apply", { releasedAt });
    expect(result.failures).toEqual([]);
    expect(result.status).toBe("restored");

    const after = await rowsOf(page.id);
    const byId = new Map(after.map((r) => [r.id, r]));
    // Every row that existed before the release and was not deleted is exactly as before, every column, the edited one included.
    const original = new Map(before.rows.map((r) => [r.id, r]));
    for (const id of ids.slice(0, 6)) expect(wholeRow(byId.get(id)!)).toEqual(original.get(id));
    // The deleted block stays deleted; the rows the split made are gone.
    expect(byId.has(ids[6]!)).toBe(false);
    expect(after.map((r) => r.id).sort()).toEqual([...ids.slice(0, 6), added.data.id, island.data.id].sort());
    // The added block: a plain-text paragraph the previous editor reads, between its neighbours.
    const addedRow = byId.get(added.data.id)!;
    expect({ type: addedRow.type, content: addedRow.content, props: addedRow.props }).toEqual({ type: "paragraph", content: { text: "Added since" }, props: {} });
    expect(addedRow.position).toBeGreaterThan(30);
    expect(addedRow.position).toBeLessThan(40);
    // The island added since is untouched, and keeps its place.
    const islandRow = byId.get(island.data.id)!;
    expect({ type: islandRow.type, content: islandRow.content, props: islandRow.props, updatedAt: islandRow.updatedAt }).toEqual({
      type: islandBefore.type,
      content: islandBefore.content,
      props: islandBefore.props,
      updatedAt: islandBefore.updatedAt,
    });
    expect(islandRow.position).toBeGreaterThan(40);
    expect(islandRow.position).toBeLessThan(50);
    // The live state is emptied, the kept originals that were used are gone, the page row is not deleted.
    expect(await prisma.pageCollabState.count({ where: { pageId: page.id } })).toBe(0);
    expect(await prisma.pageBlockLegacy.count({ where: { pageId: page.id } })).toBe(0);
    const pageAfter = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(pageAfter.updatedAt.toISOString()).toBe(pageBefore.updatedAt.toISOString());
    expect(pageAfter.deletedAt).toBeNull();
  });

  it("--dry-run changes nothing and prints the same counts as --apply; a second --apply writes nothing", async () => {
    const { page, ids, user } = await seedTaskPage();
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, page.id, "apply");
    await updateBlock(prisma, ids[1]!, { content: { text: "Edited title" }, updatedById: user.id });
    await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "Added since" }, afterBlockId: ids[2]!, createdById: user.id });
    await deleteBlock(prisma, ids[6]!);
    await addCollabState(page.id);

    const before = { ...(await wholeState(page.id)), version: await versionOf(page.id) };
    const dry = await runRestore(prisma, null, { mode: "dry-run", releasedAt, pageId: page.id });
    expect({ ...(await wholeState(page.id)), version: await versionOf(page.id) }).toEqual(before);
    expect(dry.pagesWouldRestore).toBe(1);

    const applied = await runRestore(prisma, redis, { mode: "apply", releasedAt, pageId: page.id });
    expect(applied.pagesRestored).toBe(1);
    expect(counts(dry)).toEqual(counts(applied));
    // removed: the rows the split added (one per list item since T107) and the block added since.
    expect(counts(applied)).toMatchObject({ restored: expect.any(Number), removed: 3, rewritten: 1, collabStatesCleared: 1 });
    expect(applied.restored).toBeGreaterThan(0);
    // Both print the same numbers.
    expect(numbersOf(formatRestoreSummary(dry))).toEqual(numbersOf(formatRestoreSummary(applied)));

    const settled = await wholeState(page.id);
    const again = await runRestore(prisma, redis, { mode: "apply", releasedAt, pageId: page.id });
    expect(again.pagesUnchanged).toBe(1);
    expect(again.pagesRestored).toBe(0);
    expect(await wholeState(page.id)).toEqual(settled);
  });
});

/** The counts of a summary, without what says whether it was a dry run. */
function counts(s: RestoreSummary) {
  const { mode: _m, durationMs: _d, pagesRestored, pagesWouldRestore, collabStatesLeft: _c, ...rest } = s;
  return { ...rest, pagesChanged: pagesRestored + pagesWouldRestore };
}

/** The table and closing line of the printed summary, numbers only (the JSON carries the mode). */
function numbersOf(output: string): string[] {
  const tail = output.slice(output.lastIndexOf("}") + 1);
  return tail.match(/\d+/g) ?? [];
}

// ─── The round trip, byte for byte ───────────────────────────────────────────

describe("the round trip without edits", () => {
  it("convert then restore gives every row back exactly, every column, on a page of every stored shape", async () => {
    const rows: SeedRow[] = allFixtures.map((f, i) => ({
      type: f.raw.type,
      content: f.raw.content,
      ...(f.raw.props !== undefined ? { props: f.raw.props } : {}),
      ...(f.raw.direction !== undefined ? { direction: f.raw.direction } : {}),
      position: i * 1.5,
    }));
    rows.push({ type: "paragraph", content: { text: "Tie one" }, position: 9 });
    rows.push({ type: "paragraph", content: { text: "Tie two" }, position: 9 });
    rows.push({ type: "paragraph", content: SPLIT_DOC, position: 1000 });
    const { page, ids } = await seedRawPage(rows);
    await prisma.pageBlock.update({ where: { id: ids[3]! }, data: { parentBlockId: ids[2]! } });
    const before = await snapshot(page.id);
    const releasedAt = new Date(Date.now() - 1000);

    const converted = await convertPage(prisma, page.id, "apply");
    // Rows the conversion refuses leave their page untouched; this test needs a converted page.
    expect(converted.failures).toEqual([]);
    expect(converted.status).toBe("converted");
    expect(await snapshot(page.id)).not.toEqual(before);

    const convertedVersion = await versionOf(page.id);
    const result = await restorePage(prisma, page.id, "apply", { releasedAt });
    expect(result.failures).toEqual([]);
    expect(result.rewritten).toBe(0);
    expect(await snapshot(page.id)).toEqual(before);
    expect(await versionOf(page.id)).toBeGreaterThan(convertedVersion);
  });
});

// ─── Rows created since the release ──────────────────────────────────────────

describe("rows created after the release", () => {
  it("a kept original of a row created since is not restored: the row becomes a plain-text paragraph in its place", async () => {
    const releasedAt = new Date(Date.now() - 60_000);
    const { page, ids } = await seedRawPage([
      { type: "paragraph", content: { text: "Old one" }, position: 0 },
      // Copied after the release from an old page (old shape), then converted: its original is kept.
      { type: "heading", content: "Copied since", props: { level: 3 }, position: 1, createdAt: new Date() },
      // Made by the new editor after the release (canonical), only moved by the conversion: a "moved" marker.
      { type: "paragraph", content: { type: "paragraph", content: [text("New "), text("bold", [{ type: "bold" }])] }, position: 7, createdAt: new Date() },
      { type: "paragraph", content: { text: "Old two" }, position: 3 },
    ]);
    await convertPage(prisma, page.id, "apply");
    const kept = new Map((await prisma.pageBlockLegacy.findMany({ where: { pageId: page.id } })).map((l) => [l.blockId, l.row]));
    expect(kept.has(ids[1]!)).toBe(true);
    expect(kept.has(ids[2]!)).toBe(true);

    const result = await restorePage(prisma, page.id, "apply", { releasedAt });
    expect(result.failures).toEqual([]);
    const rows = await rowsOf(page.id);
    expect(rows.map((r) => r.id)).toEqual([ids[0], ids[1], ids[3], ids[2]]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect({ type: byId.get(ids[1]!)!.type, content: byId.get(ids[1]!)!.content }).toEqual({ type: "paragraph", content: { text: "Copied since" } });
    expect({ type: byId.get(ids[2]!)!.type, content: byId.get(ids[2]!)!.content }).toEqual({ type: "paragraph", content: { text: "New bold" } });
    // The two old rows are back where they were; the new ones keep their place between them and after them.
    expect(byId.get(ids[0]!)!.position).toBe(0);
    expect(byId.get(ids[3]!)!.position).toBe(3);
    expect(result.keptAsCreated).toBe(2);
    expect(result.rewritten).toBe(2);
  });

  it("an image and a divider made since are kept as they are: the previous editor reads them", async () => {
    const releasedAt = new Date(Date.now() - 60_000);
    const { page, user } = await seedRawPage([{ type: "paragraph", content: { text: "Old" }, position: 0 }]);
    await convertPage(prisma, page.id, "apply");
    const image = await insertBlock(prisma, { pageId: page.id, type: "image", content: null, props: { url: "/uploads/x.png", alt: "x" }, createdById: user.id });
    const divider = await insertBlock(prisma, { pageId: page.id, type: "divider", content: {}, createdById: user.id });
    if (!("data" in image) || !("data" in divider)) throw new Error("insert failed");
    const before = new Map((await rowsOf(page.id)).map((r) => [r.id, r]));
    await restorePage(prisma, page.id, "apply", { releasedAt });
    for (const id of [image.data.id, divider.data.id]) {
      const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id } });
      expect({ type: row.type, content: row.content, props: row.props }).toEqual({ type: before.get(id)!.type, content: before.get(id)!.content, props: before.get(id)!.props });
    }
  });

  it("a page made after the release: its text rows become plain-text paragraphs, positions kept", async () => {
    const releasedAt = new Date(Date.now() - 60_000);
    const { page, user } = await seedRawPage([]);
    const a = await insertBlock(prisma, { pageId: page.id, type: "heading", content: { text: "Heading since" }, props: { level: 1 }, createdById: user.id });
    const b = await insertBlock(prisma, { pageId: page.id, type: "numberedListItem", content: { text: "item" }, createdById: user.id });
    if (!("data" in a) || !("data" in b)) throw new Error("insert failed");
    const positions = (await rowsOf(page.id)).map((r) => r.position);
    await restorePage(prisma, page.id, "apply", { releasedAt });
    const rows = await rowsOf(page.id);
    expect(rows.map((r) => [r.type, r.content])).toEqual([
      ["paragraph", { text: "Heading since" }],
      ["paragraph", { text: "item" }],
    ]);
    expect(rows.map((r) => r.position)).toEqual(positions);
  });
});

// ─── Rows the conversion made or moved, changed since ────────────────────────

describe("what people did to converted rows", () => {
  it("a part of a split paragraph whose first part was deleted since is kept as text, not removed", async () => {
    const releasedAt = new Date(Date.now() - 1000);
    const { page, ids } = await seedRawPage([
      { type: "paragraph", content: { text: "Before" }, position: 0 },
      { type: "paragraph", content: SPLIT_DOC, position: 1 },
    ]);
    await convertPage(prisma, page.id, "apply");
    const parts = (await prisma.pageBlockLegacy.findMany({ where: { pageId: page.id } })).filter((l) => isSplitMarker(l.row)).map((l) => l.blockId);
    // The image and one row per list item (T107).
    expect(parts.length).toBe(3);
    await deleteBlock(prisma, ids[1]!);

    const result = await restorePage(prisma, page.id, "apply", { releasedAt });
    expect(result.failures).toEqual([]);
    const rows = await rowsOf(page.id);
    expect(rows.map((r) => r.id)).toEqual([ids[0], ...parts]);
    // The image part is read by the previous editor as it is; each list item part becomes a plain-text paragraph.
    expect(rows.map((r) => r.type)).toEqual(["paragraph", "image", "paragraph", "paragraph"]);
    expect(rows.slice(2).map((r) => r.content)).toEqual([{ text: "first" }, { text: "second" }]);
  });

  it("a restored row whose parent was deleted since gets no parent, and keeps its own position", async () => {
    const releasedAt = new Date(Date.now() - 1000);
    const { page, ids } = await seedTaskPage();
    const before = new Map((await snapshot(page.id)).rows.map((r) => [r.id, r]));
    await convertPage(prisma, page.id, "apply");
    await deleteBlock(prisma, ids[0]!);
    const result = await restorePage(prisma, page.id, "apply", { releasedAt });
    expect(result.failures).toEqual([]);
    const child = await prisma.pageBlock.findUniqueOrThrow({ where: { id: ids[5]! } });
    expect(wholeRow(child)).toEqual({ ...before.get(ids[5]!), parentBlockId: null });
    expect(result.unparented).toBe(1);
  });

  it("an untouched row and a row added at the top keep their places among the restored rows", async () => {
    const releasedAt = new Date(Date.now() - 1000);
    // The embed is canonical, already at its index and its search text filled: the conversion does not write it.
    const embed = { type: "embed", content: {}, props: { url: "https://example.com/e", provider: "generic" } };
    const { page, ids, user } = await seedRawPage([
      { type: "paragraph", content: { text: "A" }, position: 0.5 },
      { ...embed, position: 1 },
      { type: "paragraph", content: { text: "C" }, position: 7 },
    ]);
    await prisma.pageBlock.update({ where: { id: ids[1]! }, data: { plainText: blockPlainText({ id: ids[1]!, ...embed }) } });
    await convertPage(prisma, page.id, "apply");
    expect(await prisma.pageBlockLegacy.count({ where: { blockId: ids[1]! } })).toBe(0);
    const top = await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "Top" }, position: -1, createdById: user.id });
    if (!("data" in top)) throw new Error("insert failed");
    await restorePage(prisma, page.id, "apply", { releasedAt });
    const rows = await rowsOf(page.id);
    expect(rows.map((r) => r.id)).toEqual([top.data.id, ids[0], ids[1], ids[2]]);
    // Both already sort between their restored neighbours: their positions are not touched.
    expect(rows.map((r) => r.position)).toEqual([-1, 0.5, 1, 7]);
  });
});

// ─── Stopped anywhere; people working meanwhile ──────────────────────────────

describe("a run stopped anywhere leaves every page untouched or fully restored", () => {
  it("a fault at any step of an apply leaves the page exactly as it was; the re-run restores it", async () => {
    // Learn the steps once.
    const probe = await prepared();
    const steps: string[] = [];
    await restorePage(prisma, probe.page.id, "apply", { releasedAt: probe.releasedAt, onStep: (s) => void steps.push(s) });
    expect(steps.length).toBeGreaterThan(5);
    const expected = await snapshot(probe.page.id);

    for (const fault of steps) {
      const run = await prepared();
      const before = await wholeState(run.page.id);
      const result = await restorePage(prisma, run.page.id, "apply", {
        releasedAt: run.releasedAt,
        onStep: (s) => {
          if (s === fault) throw new Error("stopped by the test");
        },
      });
      expect(result.status, fault).toBe("skipped");
      expect(result.skipped).toBe("error");
      expect(await wholeState(run.page.id), fault).toEqual(before);
      const again = await restorePage(prisma, run.page.id, "apply", { releasedAt: run.releasedAt });
      expect(again.status, fault).toBe("restored");
      const done = await snapshot(run.page.id);
      // Same rows as the probe's result (ids differ per page; compare shapes in order).
      expect(shape(done.rows), fault).toEqual(shape(expected.rows));
    }
  });

  async function prepared() {
    const seeded = await seedTaskPage();
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, seeded.page.id, "apply");
    await updateBlock(prisma, seeded.ids[1]!, { content: { text: "Edited title" }, updatedById: seeded.user.id });
    await insertBlock(prisma, { pageId: seeded.page.id, type: "paragraph", content: { text: "Added since" }, afterBlockId: seeded.ids[2]!, createdById: seeded.user.id });
    await deleteBlock(prisma, seeded.ids[6]!);
    await addCollabState(seeded.page.id);
    return { ...seeded, releasedAt };
  }

  function shape(rows: Array<ReturnType<typeof wholeRow>>) {
    return rows.map((r) => ({ type: r.type, content: r.content, props: r.props, position: r.position, direction: r.direction, plainText: r.plainText, parent: r.parentBlockId !== null }));
  }
});

describe("people working while it runs", () => {
  it("a page open live (its fence held elsewhere) is skipped, listed and untouched", async () => {
    const { page } = await seedTaskPage();
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, page.id, "apply");
    await redis.set(fenceKey(page.id), "another-process", "PX", 15_000);
    const before = await wholeState(page.id);
    const summary = await runRestore(prisma, redis, { mode: "apply", releasedAt, pageId: page.id });
    expect(summary.skipped).toEqual([{ pageId: page.id, reason: "live" }]);
    expect(summary.rerunLater).toBe(1);
    expect(await wholeState(page.id)).toEqual(before);
    await redis.del(fenceKey(page.id));
  });

  it("a write between the read and the commit leaves the page for the re-run, with the write kept", async () => {
    const { page, ids, user } = await seedTaskPage();
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, page.id, "apply");
    const result = await restorePage(prisma, page.id, "apply", {
      releasedAt,
      onStep: async (s) => {
        if (s === "planned") await updateBlock(prisma, ids[2]!, { content: { text: "written meanwhile" }, updatedById: user.id });
      },
    });
    expect(result.status).toBe("skipped");
    expect(result.skipped).toBe("changed");
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: ids[2]! } })).plainText).toBe("written meanwhile");
    expect(await prisma.pageBlockLegacy.count({ where: { pageId: page.id } })).toBeGreaterThan(0);
  });

  it("the fence is held while the page is restored and released afterwards", async () => {
    const { page } = await seedTaskPage();
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, page.id, "apply");
    let heldBy: string | null = null;
    await restorePage(prisma, page.id, "apply", {
      releasedAt,
      fence: { redis, processId: "restore-test" },
      onStep: async (s) => {
        if (s === "locked") heldBy = await redis.get(fenceKey(page.id));
      },
    });
    expect(heldBy).toBe("restore-test");
    expect(await redis.get(fenceKey(page.id))).toBeNull();
  });
});

// ─── Fix round 1 (review of phases 10–11) ────────────────────────────────────

describe("fix round 1", () => {
  it("C2: a write by the previous code (no version change) between the read and the apply is kept, and the page is reported changed", async () => {
    const { page, ids } = await seedTaskPage();
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, page.id, "apply");
    const before = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    const result = await restorePage(prisma, page.id, "apply", {
      releasedAt,
      onStep: async (s) => {
        // The previous API's block PATCH: the row only, contentVersion untouched.
        if (s === "planned") await prisma.pageBlock.update({ where: { id: ids[1]! }, data: { type: "heading", content: { text: "Typed in the previous editor" } } });
      },
    });
    expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(before.contentVersion);
    expect(result.status).toBe("skipped");
    expect(result.skipped).toBe("changed");
    expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: ids[1]! } })).content).toEqual({ text: "Typed in the previous editor" });
    expect(await prisma.pageBlockLegacy.count({ where: { pageId: page.id } })).toBeGreaterThan(0);
    // The re-run is safe: it restores the page and keeps that row as the previous code wrote it (the newer content).
    const again = await runRestore(prisma, redis, { mode: "apply", releasedAt, pageId: page.id });
    expect(again.pagesRestored).toBe(1);
    expect(again.keptNewer).toBe(1);
    // Its id is listed (round 2, M2): its original can be read back from the dump taken before the way back.
    expect(again.keptNewerRows).toEqual([{ pageId: page.id, blockId: ids[1] }]);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: ids[1]! } });
    expect({ type: row.type, content: row.content }).toEqual({ type: "heading", content: { text: "Typed in the previous editor" } });
    expect(await prisma.pageBlockLegacy.count({ where: { pageId: page.id } })).toBe(0);
  });

  it("C3: a release time given one hour late leaves no block the previous editor shows blank", async () => {
    const { page, user } = await seedRawPage([{ type: "heading", content: "Old heading", props: { level: 2 }, position: 0 }]);
    await convertPage(prisma, page.id, "apply");
    const added = await insertBlock(prisma, { pageId: page.id, type: "heading", content: { text: "Written after the release" }, props: { level: 2 }, createdById: user.id });
    if (!("data" in added)) throw new Error("insert failed");
    const late = new Date(Date.now() + 60 * 60 * 1000);
    const result = await restorePage(prisma, page.id, "apply", { releasedAt: late });
    expect(result.failures).toEqual([]);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: added.data.id } });
    expect({ type: row.type, content: row.content }).toEqual({ type: "paragraph", content: { text: "Written after the release" } });
  });

  it("I1: a second release with this release's time keeps what the previous code wrote between the two releases", async () => {
    const firstRelease = new Date(Date.now() - 60_000);
    const { page, user, ids } = await seedRawPage([{ type: "paragraph", content: { text: "Old" }, position: 0 }]);
    await convertPage(prisma, page.id, "apply");
    await restorePage(prisma, page.id, "apply", { releasedAt: firstRelease });
    // Weeks on the previous code: a heading and a table in its own shapes.
    const heading = await prisma.pageBlock.create({ data: { pageId: page.id, type: "heading", content: { text: "Between the releases" }, props: { level: 2 }, position: 1, createdById: user.id } });
    const table = await prisma.pageBlock.create({ data: { pageId: page.id, type: "table", content: { headers: ["Name", "Qty"], rows: [["a", "1"]] }, position: 2, createdById: user.id } });
    const secondRelease = new Date(Date.now() + 1000);
    await new Promise((r) => setTimeout(r, 1100));
    await convertPage(prisma, page.id, "apply");
    const result = await restorePage(prisma, page.id, "apply", { releasedAt: secondRelease });
    expect(result.failures).toEqual([]);
    const rows = new Map((await rowsOf(page.id)).map((r) => [r.id, r]));
    expect({ type: rows.get(heading.id)!.type, content: rows.get(heading.id)!.content }).toEqual({ type: "heading", content: { text: "Between the releases" } });
    expect({ type: rows.get(table.id)!.type, content: rows.get(table.id)!.content }).toEqual({ type: "table", content: { headers: ["Name", "Qty"], rows: [["a", "1"]] } });
    expect(rows.get(ids[0]!)!.content).toEqual({ text: "Old" });
  });

  it("I1: --apply without --released-at is refused before anything is written, and says where the value is", async () => {
    const script = resolve(__dirname, "../restore-legacy-page-blocks.ts");
    const env = { DATABASE_URL: process.env["DATABASE_URL"] ?? "", REDIS_URL: process.env["REDIS_URL"] ?? "" };
    const out = await runScript(script, ["--apply"], env);
    expect(out.code).toBe(2);
    expect(out.stderr).toContain("--apply needs --released-at");
    expect(out.stderr).toContain("went live");
    // Refused first (round 2, M4): no target line, no "a dry run only".
    expect(out.stderr).not.toContain("a dry run only");
    expect(out.stderr).not.toContain("[restore-legacy-page-blocks] apply:");
  });

  it("I3: an original naming an editor deleted since is restored without the editor; the dry run counts it", async () => {
    const releasedAt = new Date(Date.now() - 1000);
    const { page, ids, user } = await seedRawPage([{ type: "heading", content: "Edited by someone who left", props: { level: 1 }, position: 0 }]);
    const gone = await prisma.user.create({ data: { clerkId: `clerk_gone_${sfx()}`, email: `gone_${sfx()}@local`, name: "Gone", updatedAt: new Date() } });
    await prisma.pageBlock.update({ where: { id: ids[0]! }, data: { updatedById: gone.id } });
    const original = wholeRow(await prisma.pageBlock.findUniqueOrThrow({ where: { id: ids[0]! } }));
    await convertPage(prisma, page.id, "apply");
    await prisma.user.delete({ where: { id: gone.id } });
    expect(user.id).not.toBe(gone.id);

    const dry = await restorePage(prisma, page.id, "dry-run", { releasedAt });
    expect(dry.editorsCleared).toBe(1);
    const result = await restorePage(prisma, page.id, "apply", { releasedAt });
    expect(result.error).toBeNull();
    expect(result.status).toBe("restored");
    expect(wholeRow(await prisma.pageBlock.findUniqueOrThrow({ where: { id: ids[0]! } }))).toEqual({ ...original, updatedById: null });
  });
});

// ─── Refusals and output ─────────────────────────────────────────────────────

describe("refusals and output", () => {
  it("a kept original that is not one the conversion writes fails the page and leaves it untouched", async () => {
    const { page, ids } = await seedTaskPage();
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, page.id, "apply");
    await prisma.pageBlockLegacy.update({ where: { blockId: ids[0]! }, data: { row: { something: "else" } } });
    const before = await wholeState(page.id);
    const result = await restorePage(prisma, page.id, "apply", { releasedAt });
    expect(result.status).toBe("failed");
    expect(result.failures).toEqual([{ blockId: ids[0], check: "kept_original", detail: expect.any(String) }]);
    expect(await wholeState(page.id)).toEqual(before);
  });

  it("the output holds ids, types and counts only: no text, title, link or error message", async () => {
    const marker = "SECRET-MARKER-7731";
    const { page, ids, user } = await seedRawPage([
      { type: "paragraph", content: { text: `${marker} text` }, position: 0 },
      { type: "paragraph", content: { type: "doc", content: [para(text(`${marker} link`, [{ type: "link", attrs: { href: `https://${marker}.test` } }]))] }, position: 1 },
    ]);
    await prisma.page.update({ where: { id: page.id }, data: { title: marker } });
    const releasedAt = new Date(Date.now() - 1000);
    await convertPage(prisma, page.id, "apply");
    await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: `${marker} since` }, createdById: user.id });
    const lines: string[] = [];
    const onPage = (r: unknown) => void lines.push(JSON.stringify(r));
    // A page that meets an error whose message carries the marker.
    const failing = await runRestore(prisma, redis, {
      mode: "apply",
      releasedAt,
      pageId: page.id,
      onPage,
      onStep: (s) => {
        if (s === "locked") throw new Error(marker);
      },
    });
    expect(failing.errors).toEqual([{ pageId: page.id, error: "Error" }]);
    // The same page restored, then a page whose kept original is not one the conversion writes.
    const restored = await runRestore(prisma, redis, { mode: "apply", releasedAt, pageId: page.id, onPage });
    expect(restored.pagesRestored).toBe(1);
    const other = await seedTaskPage();
    await convertPage(prisma, other.page.id, "apply");
    await prisma.pageBlockLegacy.update({ where: { blockId: other.ids[0]! }, data: { row: { conversion: marker, text: marker } } });
    const refused = await runRestore(prisma, redis, { mode: "apply", releasedAt, pageId: other.page.id, onPage });
    expect(refused.pagesFailed).toBe(1);
    const output = [failing, restored, refused].map(formatRestoreSummary).join("\n") + lines.join("\n");
    expect(output).not.toContain(marker);
    expect(ids.length).toBe(2);
  });

  it("arguments: exactly one of --dry-run or --apply; --page and --released-at; anything else is refused", () => {
    expect(parseRestoreArgs(["--dry-run"])).toEqual({ mode: "dry-run" });
    expect(parseRestoreArgs(["--apply", "--page", "p1", "--released-at=2026-12-20T03:00:00Z"])).toEqual({
      mode: "apply",
      pageId: "p1",
      releasedAt: new Date("2026-12-20T03:00:00Z"),
    });
    for (const bad of [[], ["--apply", "--dry-run"], ["--apply", "--force"], ["--apply", "--page"], ["--apply", "--released-at", "yesterday"], ["--apply", "--released-at", "2026-12-20"], ["apply"]]) {
      expect(typeof parseRestoreArgs(bad), bad.join(" ")).toBe("string");
    }
  });

  it("from the command line: an unknown argument exits 2 before connecting; the target line names the database, Redis and the release time", async () => {
    const script = resolve(__dirname, "../restore-legacy-page-blocks.ts");
    const unreachable = { DATABASE_URL: "postgresql://nobody:none@127.0.0.1:1/none_test", REDIS_URL: "redis://127.0.0.1:1" };
    const unknown = await runScript(script, ["--apply", "--pag", "nope"], unreachable);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("Unknown argument");
    const env = { DATABASE_URL: process.env["DATABASE_URL"] ?? "", REDIS_URL: process.env["REDIS_URL"] ?? "" };
    const missing = await runScript(script, ["--dry-run", "--page=no-such-page", "--released-at=2026-12-20T03:00:00Z"], env);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("No page has that id");
    expect(missing.stderr).toMatch(/\[restore-legacy-page-blocks\] dry-run: database [^ ]+; redis [^ ]+ db \d+; released at 2026-12-20T03:00:00\.000Z \(given\)/);
  });
});

function runScript(path: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ["--import", "tsx", path, ...args], {
      cwd: resolve(__dirname, "../../.."),
      env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stderr });
    });
  });
}
