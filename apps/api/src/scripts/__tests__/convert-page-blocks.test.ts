/**
 * Spec 079 T050 (Phase 9): the conversion of existing pages to the canonical
 * block format, with its verifying report.
 *
 * Real test database and Redis (the API test global-setup's own containers).
 * Besides the task's cases, each of the six properties of the phase brief has
 * a test here:
 *  1. stopped anywhere, nothing is half done (a fault at every step of an apply);
 *  2. people working meanwhile do not lose a write (REST, assistant, live);
 *  3. the checks do not use the code they check (a normaliser that drops a
 *     field's text is caught, for a text row, a table with headers, a list, a
 *     toggle and a column);
 *  4. the way back can restore the rows exactly, media-split rows included;
 *  5. the output holds no customer content;
 *  (6, the purge, is in workers/__tests__/soft-delete-purge.test.ts.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, symlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, type PageBlock } from "@prisma/client";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { blockPlainText, normalizeBlock, normalizeInput, type CanonicalBlock, type StoredBlock } from "@axon/page-doc";
import { prisma } from "../../__tests__/setup.js";
import { allFixtures, type Fixture } from "../../../../../packages/page-doc/dist/__tests__/fixtures.js";
import { insertBlock, updateBlock } from "../../services/page/page-block.service.js";
import { fenceKey } from "../../services/page/live/fence.js";
import {
  DROP_AFTER_MS,
  __resetLiveRegistryForTests,
  acquireLiveDoc,
  applyClientUpdate,
  leaveLiveDoc,
  type LiveDeps,
  type LiveDoc,
} from "../../services/page/live/registry.js";
import { ClientDoc, ManualTime, makeDeps, testRedis } from "../../services/page/live/__tests__/live-test-kit.js";
import {
  convertPage,
  describeTarget,
  exitCodeOf,
  formatSummary,
  parseConversionArgs,
  refuseUnsafeTarget,
  runConversion,
  type PageConversionResult,
} from "../convert-page-blocks.js";
import { documentKinds } from "../page-conversion-checks.js";

vi.mock("../../services/entity-snapshot/entity-snapshot.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/entity-snapshot/entity-snapshot.service.js")>();
  return { ...actual, recordSnapshot: vi.fn(async () => null) };
});

const __dirname = dirname(fileURLToPath(import.meta.url));
const SEED_TYPES = ["bulletList", "orderedList", "numberedList", "taskList", "blockquote", "horizontalRule"];

let redis: Redis;
let time: ManualTime;

beforeEach(() => {
  redis = testRedis();
  time = new ManualTime();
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
    data: { clerkId: `clerk_conv_${s}`, email: `conv_${s}@local`, name: "Converter test", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `co-conv-${s}` } });
  const workspace = await prisma.workspace.create({
    data: { name: `WS ${s}`, slug: `ws-conv-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  return { user, workspace };
}

type Owner = Awaited<ReturnType<typeof seedOwner>>;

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

/** A page whose rows are stored exactly as given (raw, the way older code wrote them). */
async function seedRawPage(rows: SeedRow[], owner?: Owner, title = "Converter page") {
  const { user, workspace } = owner ?? (await seedOwner());
  const page = await prisma.page.create({ data: { workspaceId: workspace.id, title, ownerId: user.id } });
  const ids: string[] = [];
  const base = Date.UTC(2026, 0, 1);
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
        createdAt: row.createdAt ?? new Date(base + i * 1000),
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

async function versionOf(pageId: string): Promise<number> {
  return (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).contentVersion;
}

async function legacyOf(pageId: string) {
  return prisma.pageBlockLegacy.findMany({ where: { pageId } });
}

/** Everything about a page's rows that a conversion may change, for "exactly as before". */
async function pageState(pageId: string) {
  const rows = await rowsOf(pageId);
  return {
    version: await versionOf(pageId),
    rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() })),
    legacy: (await legacyOf(pageId)).length,
  };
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

const text = (t: string, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>) =>
  marks ? { type: "text", text: t, marks } : { type: "text", text: t };
const para = (...inline: unknown[]) => (inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" });

/** A paragraph of today's paragraph editor holding two uploads: an image and another file. */
const MEDIA_DOC = {
  type: "doc",
  content: [
    para(text("Before the picture")),
    { type: "media", attrs: { src: "/uploads/cat.png", alt: "A cat", mimeType: "image/png", filename: "cat.png" } },
    para(text("Between "), text("them", [{ type: "bold" }])),
    { type: "media", attrs: { src: "https://files.test/report.pdf", alt: null, mimeType: "application/pdf", filename: "report.pdf" } },
  ],
};

/** Every fixture of the package tests, plus the cases the task names. */
function everyShapeRows(): { rows: SeedRow[]; fixtureById: Map<string, Fixture> } {
  const fixtureById = new Map<string, Fixture>();
  const rows: SeedRow[] = allFixtures.map((f, i) => {
    const id = `fx${String(i).padStart(3, "0")}${sfx()}`;
    fixtureById.set(id, f);
    return {
      id,
      type: f.raw.type,
      content: f.raw.content,
      ...(f.raw.props !== undefined ? { props: f.raw.props } : {}),
      ...(f.raw.direction !== undefined ? { direction: f.raw.direction } : {}),
      position: i,
    };
  });
  const n = rows.length;
  // Two rows sharing a position (ties broken by createdAt, then id).
  rows.push({ id: `dupA${sfx()}`, type: "paragraph", content: { text: "Tie one" }, position: 40 });
  rows.push({ id: `dupB${sfx()}`, type: "paragraph", content: { text: "Tie two" }, position: 40 });
  // A row with a parent (the editor has always shown it at top level).
  rows.push({ id: `kid${sfx()}`, type: "paragraph", content: { text: "Child row" }, position: 2, parentBlockId: rows[5]!.id });
  // Today's paragraph editor: uploads inside a paragraph.
  rows.push({ id: `med${sfx()}`, type: "paragraph", content: MEDIA_DOC, position: n + 10 });
  return { rows, fixtureById };
}

function changed(before: PageBlock, after: PageBlock | undefined): boolean {
  if (!after) return true;
  const pick = (r: PageBlock) => ({
    type: r.type,
    content: r.content,
    props: r.props,
    direction: r.direction,
    position: r.position,
    parentBlockId: r.parentBlockId,
    plainText: r.plainText,
  });
  return JSON.stringify(pick(before)) !== JSON.stringify(pick(after));
}

// ─── The task's cases (T050) ─────────────────────────────────────────────────

describe("convertPage on a page with every legacy shape", () => {
  it("--report writes nothing and reports zero failures", async () => {
    const { rows } = everyShapeRows();
    const { page } = await seedRawPage(rows);
    const before = await pageState(page.id);

    const result = await convertPage(prisma, page.id, "report");

    expect(result.failures).toEqual([]);
    expect(result.skipped).toBeNull();
    expect(result.rows).toBe(rows.length);
    expect(result.converted).toBeGreaterThan(0);
    expect(await pageState(page.id)).toEqual(before);
  });

  it("--apply converts, keeps ids and order, positions 0..n-1, plainText filled, parents cleared, originals kept; a second --apply converts nothing", async () => {
    const { rows, fixtureById } = everyShapeRows();
    const { page } = await seedRawPage(rows);
    const original = await rowsOf(page.id);
    const originalById = new Map(original.map((r) => [r.id, r]));
    const versionBefore = await versionOf(page.id);
    const mediaId = rows[rows.length - 1]!.id!;

    const result = await convertPage(prisma, page.id, "apply");

    expect(result.failures).toEqual([]);
    expect(result.status).toBe("converted");
    // The uploads paragraph (4 rows) and the production paragraph document holding a quote (2 rows).
    expect(result.split).toBe(2);
    expect(result.splitRowsAdded).toBe(4);
    const after = await rowsOf(page.id);
    // Ids and order: the original order, with the split parts right after the row they came from.
    const afterOriginalIds = after.map((r) => r.id).filter((id) => originalById.has(id));
    expect(afterOriginalIds).toEqual(original.map((r) => r.id));
    expect(after.length).toBe(original.length + 4);
    const mediaIndex = after.findIndex((r) => r.id === mediaId);
    expect(after.slice(mediaIndex + 1, mediaIndex + 4).every((r) => !originalById.has(r.id))).toBe(true);
    const createdIds = after.filter((r) => !originalById.has(r.id)).map((r) => r.id);
    expect(after.map((r) => r.position)).toEqual(after.map((_, i) => i));
    expect(after.every((r) => r.parentBlockId === null)).toBe(true);
    for (const row of after) {
      expect(row.plainText, row.id).toBe(blockPlainText({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction }));
    }
    // Every fixture became exactly what its hand-written expectation says.
    for (const row of after) {
      const f = fixtureById.get(row.id);
      if (!f || isDocumentToSplit(f.raw.content)) continue;
      expect({ type: row.type, content: row.content, props: row.props, direction: row.direction }, f.name).toEqual({
        type: f.expected.type,
        content: f.expected.content,
        props: f.expected.props,
        direction: f.expected.direction,
      });
    }
    expect(await versionOf(page.id)).toBeGreaterThan(versionBefore);

    // A kept original per row whose content was rewritten; where it was, for a canonical row only moved;
    // a marker per split part; nothing for a row the conversion did not write.
    const legacy = await legacyOf(page.id);
    const afterById = new Map(after.map((r) => [r.id, r]));
    const rewritten = original.filter((r) => contentChanged(r, afterById.get(r.id)));
    const moved = original.filter((r) => !contentChanged(r, afterById.get(r.id)) && changed(r, afterById.get(r.id)));
    const originals = legacy.filter((l) => isWholeCopy(l.row));
    expect(originals.map((l) => l.blockId).sort()).toEqual(rewritten.map((r) => r.id).sort());
    for (const l of originals) expect(l.row).toEqual(wholeRow(originalById.get(l.blockId)!));
    const moves = legacy.filter((l) => isMoveMarker(l.row));
    expect(moves.map((l) => l.blockId).sort()).toEqual(moved.map((r) => r.id).sort());
    for (const l of moves) {
      const r = originalById.get(l.blockId)!;
      expect(l.row).toEqual({ conversion: "moved", position: r.position, parentBlockId: r.parentBlockId, plainText: r.plainText });
    }
    const markers = legacy.filter((l) => isSplitMarker(l.row));
    expect(markers.map((l) => l.blockId).sort()).toEqual([...createdIds].sort());
    expect(legacy.length).toBe(originals.length + moves.length + markers.length);

    // A second run converts zero rows and writes nothing.
    const state = await pageState(page.id);
    const again = await convertPage(prisma, page.id, "apply");
    expect(again.failures).toEqual([]);
    expect(again.converted).toBe(0);
    expect(again.moved).toBe(0);
    expect(again.status).toBe("unchanged");
    expect(await pageState(page.id)).toEqual(state);
  });

  it("the six seed types are renamed and counted in renamed", async () => {
    const { rows } = everyShapeRows();
    const { page } = await seedRawPage(rows);
    const expected: Record<string, number> = {};
    for (const r of rows) if (SEED_TYPES.includes(r.type)) expected[r.type] = (expected[r.type] ?? 0) + 1;
    expect(Object.keys(expected).sort()).toEqual([...SEED_TYPES].sort());

    const result = await convertPage(prisma, page.id, "apply");

    expect(result.renamed).toEqual(expected);
    const after = await rowsOf(page.id);
    expect(after.some((r) => SEED_TYPES.includes(r.type))).toBe(false);
  });

  it("splits a paragraph holding uploads into text, image and link rows, in order, the original id on the first part", async () => {
    const { page, ids } = await seedRawPage([
      { type: "heading", content: { text: "Title" }, props: { level: 1 } },
      { type: "paragraph", content: MEDIA_DOC },
      { type: "paragraph", content: { text: "After" } },
    ]);

    const result = await convertPage(prisma, page.id, "apply");

    expect(result.failures).toEqual([]);
    expect(result.split).toBe(1);
    expect(result.splitRowsAdded).toBe(3);
    const after = await rowsOf(page.id);
    expect(after.map((r) => r.type)).toEqual(["heading", "paragraph", "image", "paragraph", "paragraph", "paragraph"]);
    expect(after[0]!.id).toBe(ids[0]);
    expect(after[1]!.id).toBe(ids[1]);
    expect(after[5]!.id).toBe(ids[2]);
    expect(after[1]!.content).toEqual(para(text("Before the picture")));
    expect(after[2]!.props).toEqual({ url: "/uploads/cat.png", alt: "A cat", width: null, filename: "cat.png", mimeType: "image/png" });
    expect(after[3]!.content).toEqual(para(text("Between "), text("them", [{ type: "bold" }])));
    expect(after[4]!.content).toEqual(para(text("report.pdf", [{ type: "link", attrs: { href: "https://files.test/report.pdf" } }])));
    expect(after.map((r) => r.position)).toEqual([0, 1, 2, 3, 4, 5]);

    const again = await convertPage(prisma, page.id, "apply");
    expect(again.converted + again.moved).toBe(0);
  });

  it("a row made to fail the text check leaves its page untouched and is reported", async () => {
    const { page, ids } = await seedRawPage([
      { type: "paragraph", content: { text: "Keep **all** of this" } },
      { type: "heading", content: { text: "Second" }, props: { level: 2 } },
    ]);
    const before = await pageState(page.id);
    const target = ids[0]!;
    const dropText = (row: StoredBlock): CanonicalBlock =>
      row.id === target ? { ...normalizeBlock(row), content: para(text("Keep of this")) } : normalizeBlock(row);

    const result = await convertPage(prisma, page.id, "apply", { normalize: dropText });

    expect(result.failures).toEqual([{ blockId: target, check: "text", detail: expect.any(String) }]);
    expect(result.status).toBe("failed");
    // A page that is not converted counts no converted rows (a re-run reads the same).
    expect(result.converted).toBe(0);
    expect(result.renamed).toEqual({});
    expect(await pageState(page.id)).toEqual(before);
  });

  it("a row flagged unrecognised is a failure and is not written; nor is the rest of its page", async () => {
    const { page, ids } = await seedRawPage([
      { type: "paragraph", content: { text: "Fine" } },
      { type: "paragraph", content: { mystery: "value nothing reads" } },
      { type: "paragraph", content: [{ type: "text", text: "link", marks: [{ type: "link", attrs: { href: "example.com" } }] }] },
      { type: "", content: { text: "no type" } },
    ]);
    const before = await pageState(page.id);

    for (const mode of ["report", "apply"] as const) {
      const result = await convertPage(prisma, page.id, mode);
      expect(result.failures.map((f) => [f.blockId, f.check])).toEqual([
        [ids[1], "unrecognised"],
        [ids[2], "unrecognised"],
        [ids[3], "unrecognised"],
      ]);
    }
    expect(await pageState(page.id)).toEqual(before);
  });

  it("the summary counts, per type, rows whose inline markers were interpreted and rows that begin with a block marker", async () => {
    const { page } = await seedRawPage([
      { type: "paragraph", content: { text: "* not a list" } },
      { type: "paragraph", content: { text: "A **bold** claim" } },
      { type: "paragraph", content: { text: "Plain words" } },
      { type: "bulletListItem", content: { text: "- dash and `code`" } },
      { type: "heading", content: { text: "# Title" }, props: { level: 1 } },
      { type: "codeBlock", content: { text: "x = **2**" } },
    ]);

    const summary = await runConversion(prisma, null, { mode: "report", pageId: page.id });

    expect(summary.inlineMarkers).toEqual({ paragraph: 1, bulletListItem: 1 });
    expect(summary.blockMarkers).toEqual({ paragraph: 1, bulletListItem: 1, heading: 1 });
    const out = formatSummary(summary);
    expect(out).toContain("\"inlineMarkers\"");
    expect(out).toContain("\"blockMarkers\"");
  });

  it("rows with duplicate positions and a parent keep the load order and get positions 0..n-1", async () => {
    const owner = await seedOwner();
    const t = Date.UTC(2026, 0, 1);
    const { page } = await seedRawPage(
      [
        { id: "cdupzzzzzzzzzzzzzzzzzzzzb", type: "paragraph", content: { text: "b" }, position: 3, createdAt: new Date(t) },
        { id: "cdupzzzzzzzzzzzzzzzzzzzza", type: "paragraph", content: { text: "a" }, position: 3, createdAt: new Date(t) },
        { id: "cdupzzzzzzzzzzzzzzzzzzzzc", type: "paragraph", content: { text: "c" }, position: 3, createdAt: new Date(t - 5) },
        { id: "cdupzzzzzzzzzzzzzzzzzzzzd", type: "paragraph", content: { text: "d" }, position: 1.5, parentBlockId: "cdupzzzzzzzzzzzzzzzzzzzza" },
      ],
      owner,
    );
    const order = (await rowsOf(page.id)).map((r) => r.id);
    expect(order).toEqual(["cdupzzzzzzzzzzzzzzzzzzzzd", "cdupzzzzzzzzzzzzzzzzzzzzc", "cdupzzzzzzzzzzzzzzzzzzzza", "cdupzzzzzzzzzzzzzzzzzzzzb"]);

    await convertPage(prisma, page.id, "apply");

    const after = await rowsOf(page.id);
    expect(after.map((r) => r.id)).toEqual(order);
    expect(after.map((r) => [r.position, r.parentBlockId])).toEqual([
      [0, null],
      [1, null],
      [2, null],
      [3, null],
    ]);
  });
});

describe("runConversion (the command line)", () => {
  it("--apply skips a page whose fence is held, lists it, converts the others and exits 0 with a rerun-later count", async () => {
    const owner = await seedOwner();
    const open = await seedRawPage([{ type: "paragraph", content: { text: "Open elsewhere" } }], owner);
    const closed = await seedRawPage([{ type: "paragraph", content: { text: "Nobody here" } }], owner);
    await redis.set(fenceKey(open.page.id), "another-process", "PX", 15_000);
    const before = await pageState(open.page.id);

    const summary = await runConversion(prisma, redis, { mode: "apply" });

    expect(summary.skipped).toEqual([{ pageId: open.page.id, reason: "live" }]);
    expect(summary.rerunLater).toBe(1);
    expect(exitCodeOf(summary)).toBe(0);
    expect(await pageState(open.page.id)).toEqual(before);
    expect((await rowsOf(closed.page.id))[0]!.content).toEqual(para(text("Nobody here")));
    expect(await redis.get(fenceKey(closed.page.id))).toBeNull(); // released
    expect(await redis.get(fenceKey(open.page.id))).toBe("another-process"); // not touched

    await redis.del(fenceKey(open.page.id));
    const rerun = await runConversion(prisma, redis, { mode: "apply" });
    expect(rerun.skipped).toEqual([]);
    expect(rerun.pagesConverted).toBe(1);
    expect((await rowsOf(open.page.id))[0]!.content).toEqual(para(text("Open elsewhere")));
  });

  it("exits 1 when any failure exists, and --report never takes a fence", async () => {
    const { page } = await seedRawPage([{ type: "paragraph", content: { mystery: 1 } }]);
    const spy = vi.spyOn(redis, "eval");
    const summary = await runConversion(prisma, redis, { mode: "report" });
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0]!.pageId).toBe(page.id);
    expect(exitCodeOf(summary)).toBe(1);
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses --apply when NODE_ENV is test and the database is not the test database", () => {
    expect(refuseUnsafeTarget({ mode: "apply", nodeEnv: "test", databaseUrl: "postgresql://u:p@db:5432/axon" })).toMatch(/refus/i);
    expect(refuseUnsafeTarget({ mode: "apply", nodeEnv: "test", databaseUrl: "postgresql://u:p@db:5432/axon_test" })).toBeNull();
    expect(refuseUnsafeTarget({ mode: "report", nodeEnv: "test", databaseUrl: "postgresql://u:p@db:5432/axon" })).toBeNull();
    expect(refuseUnsafeTarget({ mode: "apply", nodeEnv: "production", databaseUrl: "postgresql://u:p@db:5432/axon" })).toBeNull();
  });
});

// ─── 1. Stopped anywhere, nothing is half done ──────────────────────────────

describe("a stop at any point leaves each page as it was or fully converted", () => {
  const rowsWithEverything = (): SeedRow[] => [
    { type: "heading", content: { text: "Plan" }, props: { level: 7 } },
    { type: "bulletList", content: { text: "Seeded" } },
    { type: "paragraph", content: MEDIA_DOC },
    { type: "embed", content: {}, props: { sourceType: "task", sourceId: "t1" } },
    { type: "table", content: { headers: ["A", "B"], rows: [["1", "2"]] } },
    { type: "paragraph", content: { text: "child" }, position: 0.5, parentBlockId: null },
  ];

  it("a fault after each statement of the apply rolls the whole page back; the re-run converts it", async () => {
    // Learn the steps of one apply.
    const probe = await seedRawPage(rowsWithEverything());
    const steps: string[] = [];
    await convertPage(prisma, probe.page.id, "apply", { onStep: (s) => void steps.push(s) });
    expect(steps).toEqual(expect.arrayContaining(["locked", "bumped", "originals", "created", "markers", "verified"]));
    expect(steps.filter((s) => s.startsWith("row:")).length).toBeGreaterThan(2);
    const converted = (await rowsOf(probe.page.id)).map((r) => ({ type: r.type, content: r.content, props: r.props, position: r.position }));

    const owner = await seedOwner();
    for (const step of steps) {
      const { page } = await seedRawPage(rowsWithEverything(), owner);
      const before = await pageState(page.id);
      const stop = new Error(`stopped at ${step}`);
      const result = await convertPage(prisma, page.id, "apply", {
        onStep: (s) => {
          if (s === step) throw stop;
        },
      }).catch((e: unknown) => e);
      if (result instanceof Error) expect(result).toBe(stop);
      else expect((result as PageConversionResult).status, step).not.toBe("converted");
      expect(await pageState(page.id), step).toEqual(before);

      const rerun = await convertPage(prisma, page.id, "apply");
      expect(rerun.status, step).toBe("converted");
      const after = (await rowsOf(page.id)).map((r) => ({ type: r.type, content: r.content, props: r.props, position: r.position }));
      expect(after, step).toEqual(converted);
    }
  });
});

// ─── 2. People are working while it runs ────────────────────────────────────

describe("a write made between the read and the commit is never lost", () => {
  it("a REST block update: the page is left for the re-run, listed, and the update survives it", async () => {
    const { page, ids, user } = await seedRawPage([
      { type: "paragraph", content: { text: "First" } },
      { type: "paragraph", content: { text: "Second" } },
    ]);
    const result = await convertPage(prisma, page.id, "apply", {
      onStep: async (step) => {
        if (step === "planned") {
          const r = await updateBlock(prisma, ids[1]!, { content: { text: "Second, edited meanwhile" }, updatedById: user.id });
          expect("data" in r).toBe(true);
        }
      },
    });
    expect(result.status).toBe("skipped");
    expect(result.skipped).toBe("changed");
    expect((await rowsOf(page.id))[1]!.plainText).toBe("Second, edited meanwhile");

    const rerun = await convertPage(prisma, page.id, "apply");
    expect(rerun.status).toBe("converted");
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["First", "Second, edited meanwhile"]);
  });

  it("an assistant insert: the page is left for the re-run and the inserted block survives it", async () => {
    const { page, user } = await seedRawPage([{ type: "paragraph", content: { text: "Only" } }]);
    const summary = await runConversion(prisma, redis, {
      mode: "apply",
      pageId: page.id,
      onStep: async (step) => {
        if (step === "planned") {
          const r = await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "From the assistant" }, createdById: user.id });
          expect("data" in r).toBe(true);
        }
      },
    });
    expect(summary.skipped).toEqual([{ pageId: page.id, reason: "changed" }]);
    expect(summary.rerunLater).toBe(1);
    const rerun = await runConversion(prisma, redis, { mode: "apply", pageId: page.id });
    expect(rerun.pagesConverted).toBe(1);
    expect((await rowsOf(page.id)).map((r) => r.plainText)).toEqual(["Only", "From the assistant"]);
  });

  it("a live open while the page is being converted is fenced, and then loads the converted rows", async () => {
    const { page } = await seedRawPage([{ type: "paragraph", content: { text: "Hello **there**" } }]);
    const { deps } = makeDeps(redis, time);
    let during: unknown = null;
    const summary = await runConversion(prisma, redis, {
      mode: "apply",
      pageId: page.id,
      onStep: async (step) => {
        if (step === "planned") during = await acquireLiveDoc(deps, page.id);
      },
    });
    expect(during).toEqual({ fenced: true });
    expect(summary.pagesConverted).toBe(1);
    const live = await own(deps, page.id);
    expect(live.projectedVersion).toBe(await versionOf(page.id));
  });

  it("a page open live (its fence held) is skipped and listed", async () => {
    const { page } = await seedRawPage([{ type: "paragraph", content: { text: "Being edited" } }]);
    const { deps } = makeDeps(redis, time);
    const live = await own(deps, page.id);
    live.sockets.add("s1");
    const before = await pageState(page.id);

    const summary = await runConversion(prisma, redis, { mode: "apply", pageId: page.id });

    expect(summary.skipped).toEqual([{ pageId: page.id, reason: "live" }]);
    expect(await pageState(page.id)).toEqual(before);
  });

  it("a page whose saved live state holds edits not yet in its rows is skipped; one whose state matches its rows is converted", async () => {
    const owner = await seedOwner();
    const crashed = await seedRawPage([{ type: "paragraph", content: { text: "Draft" } }], owner);
    const a = makeDeps(redis, time);
    const liveA = await own(a.deps, crashed.page.id);
    await applyClientUpdate(a.deps, liveA, clientOf(liveA).type(crashed.ids[0]!, " typed"), crashed.user.id);
    await time.advance(1000); // state saved, not projected
    __resetLiveRegistryForTests(); // the process dies
    await redis.del(fenceKey(crashed.page.id));

    const dropped = await seedRawPage([{ type: "paragraph", content: { text: "Draft" } }, { type: "bulletList", content: { text: "Item" } }], owner);
    const b = makeDeps(redis, time);
    const liveB = await own(b.deps, dropped.page.id);
    liveB.sockets.add("s1");
    await applyClientUpdate(b.deps, liveB, clientOf(liveB).type(dropped.ids[0]!, " typed"), dropped.user.id);
    await leaveLiveDoc(b.deps, dropped.page.id, "s1");
    await time.advance(DROP_AFTER_MS); // projected, saved, released
    expect(await prisma.pageCollabState.findUnique({ where: { pageId: dropped.page.id } })).not.toBeNull();

    const before = await pageState(crashed.page.id);
    const summary = await runConversion(prisma, redis, { mode: "apply" });

    expect(summary.skipped).toEqual([{ pageId: crashed.page.id, reason: "live_state" }]);
    expect(await pageState(crashed.page.id)).toEqual(before);
    expect((await rowsOf(dropped.page.id)).map((r) => r.type)).toEqual(["paragraph", "bulletListItem"]);
    expect((await rowsOf(dropped.page.id))[0]!.plainText).toBe("Draft typed");
  });
});

async function own(deps: LiveDeps, pageId: string): Promise<LiveDoc> {
  const acquired = await acquireLiveDoc(deps, pageId);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  return acquired.live;
}

function clientOf(live: LiveDoc): ClientDoc {
  return new ClientDoc(Y.encodeStateAsUpdate(live.ydoc));
}

// ─── 3. The checks do not use the code they check ───────────────────────────

describe("a normaliser that silently drops a field's text is caught", () => {
  /** The real normaliser, run on the row with one field taken out of its content: the text of that field is gone. */
  const dropping =
    (target: string, strip: (content: Record<string, unknown> | unknown[]) => unknown) =>
    (row: StoredBlock): CanonicalBlock => {
      if (row.id !== target) return normalizeBlock(row);
      const content = row.content as Record<string, unknown> | unknown[];
      return { ...normalizeBlock({ ...row, content: strip(content) }), id: row.id };
    };

  const cases: Array<{ name: string; row: SeedRow; strip: (c: Record<string, unknown> | unknown[]) => unknown; checks: string[] }> = [
    {
      name: "a text row (the second run of a paragraph)",
      row: { type: "paragraph", content: [{ type: "text", text: "Run one " }, { type: "text", text: "run two", styles: { bold: true } }] },
      strip: (c) => (c as unknown[]).slice(0, 1),
      checks: ["text"],
    },
    {
      name: "a table with headers (the headers)",
      row: { type: "table", content: { headers: ["Owner", "Due"], rows: [["Ann", "May"]] } },
      strip: (c) => ({ rows: (c as Record<string, unknown>)["rows"] }),
      checks: ["text"],
    },
    {
      name: "a list (the last item)",
      row: { type: "bulletListItem", content: [{ text: "first item" }, { text: "second item" }] },
      strip: (c) => (c as unknown[]).slice(0, 1),
      checks: ["text"],
    },
    {
      name: "a toggle (its summary)",
      row: { type: "toggle", content: { text: "Summary words", blocks: [{ type: "paragraph", content: "Body" }] } },
      strip: (c) => ({ blocks: (c as Record<string, unknown>)["blocks"] }),
      checks: ["text"],
    },
    {
      name: "a column (the blocks of the second column)",
      row: {
        type: "columnList",
        content: { columns: [{ blocks: [{ type: "paragraph", content: "Left" }] }, { blocks: [{ type: "heading", content: "Right", props: { level: 3 } }] }] },
        props: { columnCount: 2 },
      },
      strip: (c) => ({ columns: [((c as Record<string, unknown>)["columns"] as unknown[])[0], { blocks: [] }] }),
      checks: ["text", "nested"],
    },
  ];

  for (const c of cases) {
    it(c.name, async () => {
      const { page, ids } = await seedRawPage([c.row]);
      // Control: the real normaliser passes the same row.
      expect((await convertPage(prisma, page.id, "report")).failures).toEqual([]);

      const result = await convertPage(prisma, page.id, "report", { normalize: dropping(ids[0]!, c.strip) });

      expect(result.failures.length).toBeGreaterThan(0);
      expect(result.failures.every((f) => f.blockId === ids[0])).toBe(true);
      expect(c.checks).toContain(result.failures[0]!.check);
    });
  }

  it("the checks module reads stored content on its own: it imports nothing from @axon/page-doc", async () => {
    const source = await readFile(resolve(__dirname, "../page-conversion-checks.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["']@axon\/page-doc/);
    expect(source).not.toMatch(/import\(["']@axon\/page-doc/);
    expect(source).not.toMatch(/from\s+["'][^"']*page-doc/);
  });

  it("an island whose content or props the normaliser changed fails the island check", async () => {
    const { page, ids } = await seedRawPage([{ type: "embed", content: { a: 1 }, props: { sourceType: "task", sourceId: "t1" } }]);
    const result = await convertPage(prisma, page.id, "report", {
      normalize: (row) => ({ ...normalizeBlock(row), props: { sourceType: "task" } }),
    });
    expect(result.failures).toEqual([{ blockId: ids[0], check: "island", detail: expect.any(String) }]);
  });
});

// ─── 4. The way back knows what was done ────────────────────────────────────

describe("the kept originals restore every converted page exactly", () => {
  it("rows written by the conversion are restored from their originals, split parts are removed by their markers, the rest are untouched", async () => {
    const { rows } = everyShapeRows();
    const { page } = await seedRawPage(rows);
    // Some rows are already canonical and in place, so the conversion leaves them alone.
    const owner = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    const original = (await rowsOf(page.id)).map(wholeRow);

    await convertPage(prisma, page.id, "apply");
    expect(owner.id).toBe(page.id);

    // The procedure the report describes for Phase 10, done by hand.
    const legacy = await legacyOf(page.id);
    const created = new Set(legacy.filter((l) => isSplitMarker(l.row)).map((l) => l.blockId));
    const copies = new Map(legacy.filter((l) => isWholeCopy(l.row)).map((l) => [l.blockId, l.row]));
    const moves = new Map(legacy.filter((l) => isMoveMarker(l.row)).map((l) => [l.blockId, l.row as { position: number; parentBlockId: string | null; plainText: string }]));
    expect(created.size).toBe(4);
    expect(copies.size).toBeGreaterThan(50);
    expect(moves.size).toBeGreaterThan(0);
    const restored = (await rowsOf(page.id))
      .filter((r) => !created.has(r.id))
      .map((r) => {
        const copy = copies.get(r.id);
        if (copy) return copy;
        const move = moves.get(r.id);
        return move ? { ...wholeRow(r), position: move.position, parentBlockId: move.parentBlockId, plainText: move.plainText } : wholeRow(r);
      });
    const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
    const plain = (rows: unknown[]) => JSON.parse(JSON.stringify(rows)) as Array<{ id: string }>;
    // Every column, updatedAt included (the conversion keeps each row's own, I3).
    expect(plain(restored).sort(byId)).toEqual(plain(original).sort(byId));
  });
});

function isSplitMarker(row: unknown): boolean {
  return typeof row === "object" && row !== null && !Array.isArray(row) && "splitFrom" in row;
}

function isMoveMarker(row: unknown): boolean {
  return typeof row === "object" && row !== null && !Array.isArray(row) && (row as Record<string, unknown>)["conversion"] === "moved";
}

function isWholeCopy(row: unknown): boolean {
  return typeof row === "object" && row !== null && !Array.isArray(row) && "id" in row;
}

function contentChanged(before: PageBlock, after: PageBlock | undefined): boolean {
  if (!after) return true;
  const pick = (r: PageBlock) => ({ type: r.type, content: r.content, props: r.props, direction: r.direction });
  return JSON.stringify(pick(before)) !== JSON.stringify(pick(after));
}

/** A paragraph document the conversion splits into rows (a block other than a paragraph at its top level). */
function isDocumentToSplit(content: unknown): boolean {
  if (typeof content !== "object" || content === null || Array.isArray(content)) return false;
  const c = content as { type?: unknown; content?: unknown };
  return c.type === "doc" && Array.isArray(c.content) && c.content.some((n) => (n as { type?: unknown }).type !== "paragraph");
}

// ─── 5. The output holds no customer content ────────────────────────────────

describe("the output holds no customer content", () => {
  it("summary, failures, skips and errors carry ids, types, counts and check names only", async () => {
    const SECRET = "SECRET-CUSTOMER-TEXT";
    const owner = await seedOwner();
    const ok = await seedRawPage(
      [
        { type: "paragraph", content: { text: `${SECRET} **bold** [link](https://secret-target.example/path)` } },
        { type: "table", content: { headers: [`${SECRET}-H`], rows: [[`${SECRET}-C`]] } },
      ],
      owner,
      `${SECRET}-TITLE`,
    );
    const failing = await seedRawPage(
      [
        { type: "paragraph", content: { [`${SECRET}-KEY`]: `${SECRET}-VALUE` } },
        { type: "paragraph", content: { text: `${SECRET} two` } },
        { type: `${SECRET}-TYPE`, content: { text: SECRET } },
      ],
      owner,
      `${SECRET}-TITLE-2`,
    );
    const erroring = await seedRawPage([{ type: "paragraph", content: { text: `${SECRET} three` } }], owner);
    await redis.set(fenceKey(ok.page.id), "someone", "PX", 15_000);

    const summary = await runConversion(prisma, redis, {
      mode: "apply",
      normalize: (row: StoredBlock) => {
        if (row.id === failing.ids[1]) return { ...normalizeBlock(row), content: para(text(`${SECRET} changed`)) };
        if (row.id === erroring.ids[0]) throw new Error(`boom ${SECRET} https://secret-target.example`);
        return normalizeBlock(row);
      },
    });
    const out = formatSummary(summary);

    expect(summary.failures.length).toBeGreaterThan(0);
    expect(summary.errors.length).toBe(1);
    expect(summary.skipped.length).toBe(1);
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("secret-target");
    expect(out).not.toContain("bold");
    expect(out).toContain(failing.ids[0]!);
    expect(out).toContain(erroring.page.id);
  });
});

// ─── Fix round 1: what a person sees on main, they still see after the conversion ─

const li = (...c: unknown[]) => ({ type: "listItem", content: c });
const doc = (...c: unknown[]) => ({ type: "doc", content: c });
const itemsOf = (row: PageBlock) => ((row.content as { content?: Array<{ attrs?: { checked?: boolean } }> }).content ?? []);

describe("fix round 1, C1: a list stored as one text shows one item per line", () => {
  it("splits string and {text} list rows the way main's ListBlock does: empty lines dropped, items unchecked", async () => {
    const { page, ids } = await seedRawPage([
      { type: "numberedListItem", content: { text: "Do A\nDo B\nDo C" } },
      { type: "bulletListItem", content: "one\n\ntwo\nthree" },
      { type: "checkListItem", content: { text: "buy\nsell", checked: true } },
      { type: "checkListItem", content: [{ text: "done", checked: true }, { text: "open", checked: false }] },
    ]);

    const report = await convertPage(prisma, page.id, "report");
    expect(report.failures).toEqual([]);
    expect(report.listSplits).toEqual({ numberedListItem: 1, bulletListItem: 1, checkListItem: 1 });

    await convertPage(prisma, page.id, "apply");
    const byId = new Map((await rowsOf(page.id)).map((r) => [r.id, r]));
    expect(itemsOf(byId.get(ids[0]!)!)).toHaveLength(3);
    expect(itemsOf(byId.get(ids[1]!)!)).toHaveLength(3);
    expect(itemsOf(byId.get(ids[2]!)!).map((i) => i.attrs?.checked)).toEqual([false, false]);
    expect(itemsOf(byId.get(ids[3]!)!).map((i) => i.attrs?.checked)).toEqual([true, false]);
    expect(byId.get(ids[1]!)!.plainText).toBe("one\ntwo\nthree");
  });

  it("a normaliser that keeps the lines as one item is caught by the item count taken from the raw row", async () => {
    const { page, ids } = await seedRawPage([{ type: "numberedListItem", content: { text: "Do A\nDo B\nDo C" } }]);
    // The caller's rule: one item, its lines as hard breaks. Same text, one item instead of three.
    const result = await convertPage(prisma, page.id, "report", { normalize: (row) => (row.id === ids[0] ? normalizeInput(row) : normalizeBlock(row)) });
    expect(result.failures).toEqual([{ blockId: ids[0], check: "nested", detail: expect.stringContaining("list items differ") }]);
  });
});

describe("fix round 1, C2: a backslash that main shows stays", () => {
  it("keeps backslashes in text main shows as typed, and a stored paragraph's escape still escapes", async () => {
    const { page, ids } = await seedRawPage([
      { type: "heading", content: "\\\\server\\share\\_tmp", props: { level: 2 } },
      { type: "table", content: { rows: [["Path", "Note"], ["C:\\Users\\_admin\\[x]", "a_b"]] } },
      { type: "bulletListItem", content: { text: "C:\\dir\\*.txt" } },
      { type: "callout", content: { text: "use \\` here" } },
      { type: "toggle", content: { text: "path \\_x", blocks: [{ type: "paragraph", content: "inner \\*star", props: {} }] } },
      { type: "paragraph", content: { text: "a \\*b\\* and C:\\dir" } },
    ]);

    const report = await convertPage(prisma, page.id, "report");
    expect(report.failures).toEqual([]);
    expect(report.keptBackslashes).toEqual({ heading: 1, table: 1, bulletListItem: 1, callout: 1, toggle: 1 });

    await convertPage(prisma, page.id, "apply");
    const plain = new Map((await rowsOf(page.id)).map((r) => [r.id, r.plainText]));
    expect(plain.get(ids[0]!)).toBe("\\\\server\\share\\_tmp");
    expect(plain.get(ids[1]!)).toContain("C:\\Users\\_admin\\[x]");
    expect(plain.get(ids[2]!)).toBe("C:\\dir\\*.txt");
    expect(plain.get(ids[3]!)).toBe("use \\` here");
    expect(plain.get(ids[4]!)).toContain("path \\_x");
    expect(plain.get(ids[4]!)).toContain("inner \\*star");
    // main reads a paragraph's text as Markdown: the escaped stars show as stars.
    expect(plain.get(ids[5]!)).toBe("a *b* and C:\\dir");
  });

  it("a normaliser that eats a backslash is caught by the independent reading", async () => {
    const rows: SeedRow[] = [
      { type: "heading", content: "\\\\server\\share\\_tmp", props: { level: 2 } },
      { type: "table", content: { rows: [["C:\\Users\\_admin\\[x]"]] } },
    ];
    for (const row of rows) {
      const { page, ids } = await seedRawPage([row]);
      // The caller's rule reads `\\` and `\_` as escapes: two characters fewer.
      const result = await convertPage(prisma, page.id, "report", { normalize: (r) => (r.id === ids[0] ? normalizeInput(r) : normalizeBlock(r)) });
      expect(result.failures.map((f) => [f.blockId, f.check])).toEqual([[ids[0], "text"]]);
    }
  });
});

describe("fix round 1, C3: a paragraph holding a whole document becomes one typed row per block", () => {
  const WHOLE = doc(
    para(text("Shopping:")),
    { type: "bulletList", content: [li(para(text("milk"))), li(para(text("eggs")))] },
    { type: "heading", attrs: { level: 1 }, content: [text("Big title")] },
    { type: "codeBlock", attrs: { language: "bash" }, content: [text("npm ci\n  npm test")] },
    { type: "horizontalRule" },
    { type: "blockquote", content: [para(text("see")), { type: "media", attrs: { src: "/uploads/a.png", mimeType: "image/png", filename: "a.png" } }, para(text("after"))] },
    { type: "orderedList", attrs: { start: 1 }, content: [li(para(text("first")), { type: "bulletList", content: [li(para(text("nested")))] }), li(para(text("second")))] },
  );

  it("splits it in order, uploads inside a quote included; the original id on the first row; counted; a re-run writes nothing", async () => {
    const { page, ids } = await seedRawPage([{ type: "heading", content: { text: "Before" }, props: { level: 2 } }, { type: "paragraph", content: WHOLE }]);

    const result = await convertPage(prisma, page.id, "apply");

    expect(result.failures).toEqual([]);
    expect(result.documentSplits).toEqual({ paragraph: 1 });
    const after = await rowsOf(page.id);
    // A list is one row per item (T107): two bullet items, two numbered items (the first holding its nested list).
    expect(after.map((r) => r.type)).toEqual([
      "heading",
      "paragraph",
      "bulletListItem",
      "bulletListItem",
      "heading",
      "codeBlock",
      "divider",
      "quote",
      "image",
      "quote",
      "numberedListItem",
      "numberedListItem",
    ]);
    expect(after[1]!.id).toBe(ids[1]);
    expect(after.slice(2, 4).map((r) => [itemsOf(r).length, r.plainText])).toEqual([
      [1, "milk"],
      [1, "eggs"],
    ]);
    expect(after[4]!.props).toEqual({ level: 1 });
    expect(after[5]!.props).toEqual({ language: "bash" });
    expect(after[5]!.plainText).toBe("npm ci\n  npm test");
    expect(after[8]!.props).toMatchObject({ url: "/uploads/a.png" });
    expect(after.slice(10).map((r) => itemsOf(r).length)).toEqual([1, 1]);
    expect(after[10]!.plainText).toContain("nested");
    // The second numbered item keeps its number.
    expect((after[11]!.content as { attrs?: { start?: number } }).attrs?.start).toBe(2);
    expect(result.splitRowsAdded).toBe(10);
    const markers = (await legacyOf(page.id)).filter((l) => isSplitMarker(l.row));
    expect(markers).toHaveLength(10);

    const again = await convertPage(prisma, page.id, "apply");
    expect(again.status).toBe("unchanged");
  });

  it("splits a document with no upload in it: a list, a heading and a rule each get their row", async () => {
    const { page, ids } = await seedRawPage([
      { type: "paragraph", content: doc(para(text("above")), { type: "bulletList", content: [li(para(text("milk")))] }, { type: "heading", attrs: { level: 3 }, content: [text("H")] }, { type: "horizontalRule" }) },
      // A document of paragraphs only stays one paragraph row.
      { type: "paragraph", content: doc(para(text("one")), para(text("two"))) },
    ]);
    await convertPage(prisma, page.id, "apply");
    const after = await rowsOf(page.id);
    expect(after.map((r) => r.type)).toEqual(["paragraph", "bulletListItem", "heading", "divider", "paragraph"]);
    expect(after[0]!.id).toBe(ids[0]);
    expect(after[4]!.id).toBe(ids[1]);
    expect(after[4]!.plainText).toBe("one\ntwo");
  });

  it("T107: two list items in such a row become two rows, for bullet, numbered (numbers kept) and task items", async () => {
    const task = (t: string, checked: boolean) => ({ type: "taskItem", attrs: { checked }, content: [para(text(t))] });
    const { page, ids } = await seedRawPage([
      // The shape the census and Phase 12 saw: a heading, a paragraph and a list of two items.
      { type: "paragraph", content: doc({ type: "heading", attrs: { level: 2 }, content: [text("A heading")] }, para(text("body text")), { type: "bulletList", content: [li(para(text("item one"))), li(para(text("item two")))] }) },
      { type: "paragraph", content: doc({ type: "orderedList", attrs: { start: 4 }, content: [li(para(text("four"))), li(para(text("five"))), li(para(text("six")))] }) },
      { type: "paragraph", content: doc({ type: "taskList", content: [task("done", true), task("open", false)] }) },
    ]);
    const result = await convertPage(prisma, page.id, "apply");
    expect(result.failures).toEqual([]);
    expect(result.documentSplits).toEqual({ paragraph: 3 });
    expect(result.split).toBe(3);
    // 4 rows from the first (one list item more than before T107), 3 from the second, 2 from the third.
    expect(result.splitRowsAdded).toBe(3 + 2 + 1);
    const after = await rowsOf(page.id);
    expect(after.map((r) => [r.type, r.plainText])).toEqual([
      ["heading", "A heading"],
      ["paragraph", "body text"],
      ["bulletListItem", "item one"],
      ["bulletListItem", "item two"],
      ["numberedListItem", "four"],
      ["numberedListItem", "five"],
      ["numberedListItem", "six"],
      ["checkListItem", "done"],
      ["checkListItem", "open"],
    ]);
    expect([after[0]!.id, after[4]!.id, after[7]!.id]).toEqual(ids);
    expect(after.slice(4, 7).map((r) => (r.content as { attrs?: { start?: number } }).attrs?.start ?? 1)).toEqual([4, 5, 6]);
    expect(after.slice(7).map((r) => itemsOf(r)[0]?.attrs?.checked)).toEqual([true, false]);
    for (const row of after) if (row.type.endsWith("ListItem")) expect(itemsOf(row)).toHaveLength(1);
  });

  it("T107: the summary lists the pages holding such a row, with the rows, also when the page fails a check", async () => {
    const shaped = await seedRawPage([
      { type: "heading", content: { text: "Title" }, props: { level: 1 } },
      { type: "paragraph", content: doc(para(text("a")), { type: "bulletList", content: [li(para(text("b"))), li(para(text("c")))] }) },
    ]);
    // A row to split that carries props fails its page: it is still listed.
    const failing = await seedRawPage([{ type: "paragraph", content: doc({ type: "horizontalRule" }), props: { color: "red" } }]);
    const plain = await seedRawPage([{ type: "paragraph", content: doc(para(text("one")), para(text("two"))) }]);
    const listed = async (pageId: string) => (await runConversion(prisma, null, { mode: "report", pageId })).documentPages;
    expect(await listed(shaped.page.id)).toEqual([{ pageId: shaped.page.id, blockIds: [shaped.ids[1]] }]);
    expect(await listed(failing.page.id)).toEqual([{ pageId: failing.page.id, blockIds: [failing.ids[0]] }]);
    expect(await listed(plain.page.id)).toEqual([]);
    const summary = await runConversion(prisma, null, { mode: "report", pageId: shaped.page.id });
    expect(formatSummary(summary)).toContain(`pages holding a paragraph row with a whole document: 1 (${shaped.page.id})`);
  });

  it("T107: a splitter that keeps two items in one row is caught by the sequence of block kinds", async () => {
    const { page, ids } = await seedRawPage([{ type: "paragraph", content: doc(para(text("x")), { type: "bulletList", content: [li(para(text("a"))), li(para(text("b")))] }) }]);
    let seen = 0;
    // Gives the first list row both items and the second none: the text is all there, the rows are not.
    const merge = (row: StoredBlock): CanonicalBlock => {
      if (row.type !== "bulletListItem") return normalizeBlock(row);
      seen += 1;
      const both = { type: "bulletList", content: [li(para(text("a"))), li(para(text("b")))] };
      return seen === 1 ? normalizeBlock({ ...row, content: both }) : { ...normalizeBlock(row), type: "paragraph", content: doc(para()), props: {} };
    };
    const result = await convertPage(prisma, page.id, "report", { normalize: merge });
    expect(result.failures.map((f) => f.blockId)).toEqual([ids[0]]);
    // The independent reading counts a list as one row per item, nested lists inside an item included.
    const nested = { type: "orderedList", content: [li(para(text("1")), { type: "bulletList", content: [li(para(text("1a"))), li(para(text("1b")))] }), li(para(text("2")))] };
    expect(documentKinds(doc(para(text("x")), { type: "bulletList", content: [li(para(text("a"))), li(para(text("b")))] }, nested))).toEqual([
      "paragraph",
      "bulletListItem",
      "bulletListItem",
      "numberedListItem",
      "numberedListItem",
    ]);
  });

  it("rows that do not hold the document's blocks are caught by the sequence of block kinds", async () => {
    const { page, ids } = await seedRawPage([{ type: "paragraph", content: WHOLE }]);
    // A splitter that makes the heading a paragraph keeps the text but not the block.
    const flatten = (row: StoredBlock): CanonicalBlock => {
      const block = normalizeBlock(row);
      return row.type === "heading" ? { ...block, type: "paragraph", content: para(text("Big title")), props: {} } : block;
    };
    const result = await convertPage(prisma, page.id, "report", { normalize: flatten });
    expect(result.failures).toEqual([{ blockId: ids[0], check: "count", detail: expect.stringContaining("block kinds differ") }]);
  });
});

describe("fix round 1, I1 and I3: a re-run leaves converted pages alone; nothing is stamped as edited", () => {
  it("a converted page people edited since (a block added, a block moved) is unchanged by a re-run: no write, no version, no original", async () => {
    const { page, ids, user } = await seedRawPage([
      { type: "paragraph", content: { text: "one" } },
      { type: "paragraph", content: { text: "two" } },
      { type: "paragraph", content: { text: "three" } },
    ]);
    await convertPage(prisma, page.id, "apply");
    const added = await insertBlock(prisma, { pageId: page.id, type: "paragraph", content: { text: "added later" }, position: 7.5, createdById: user.id });
    expect("data" in added).toBe(true);
    await updateBlock(prisma, ids[0]!, { position: 2.5, updatedById: user.id });
    const before = await pageState(page.id);

    const rerun = await convertPage(prisma, page.id, "apply");

    expect(rerun.status).toBe("unchanged");
    expect(await pageState(page.id)).toEqual(before);
  });

  it("a page whose rows are all canonical is unchanged whatever its positions and parents", async () => {
    const canonical = (t: string) => normalizeBlock({ id: "x", type: "paragraph", content: t, props: {} });
    const { page, ids } = await seedRawPage([
      { type: "paragraph", content: canonical("a").content, position: 5 },
      { type: "paragraph", content: canonical("b").content, position: 9 },
    ]);
    await prisma.pageBlock.update({ where: { id: ids[0]! }, data: { plainText: "a" } });
    await prisma.pageBlock.update({ where: { id: ids[1]! }, data: { plainText: "b", parentBlockId: ids[0]! } });
    const before = await pageState(page.id);

    const result = await convertPage(prisma, page.id, "apply");

    expect(result.status).toBe("unchanged");
    expect(result.plainTextMissing).toBe(0);
    expect(await pageState(page.id)).toEqual(before);
  });

  it("the page and every existing row keep the time they were last edited; rows a split adds take the original's", async () => {
    const { page, ids } = await seedRawPage([
      { type: "heading", content: { text: "Title" }, props: { level: 1 } },
      { type: "paragraph", content: MEDIA_DOC },
      { type: "embed", content: {}, props: { sourceType: "task", sourceId: "t1" }, position: 9 },
    ]);
    const old = new Date(Date.UTC(2025, 5, 1));
    await prisma.pageBlock.updateMany({ where: { pageId: page.id }, data: { updatedAt: old } });
    await prisma.page.update({ where: { id: page.id }, data: { updatedAt: old } });

    const result = await convertPage(prisma, page.id, "apply");

    expect(result.status).toBe("converted");
    expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).updatedAt).toEqual(old);
    const after = await rowsOf(page.id);
    expect(after.length).toBe(6);
    expect(after.every((r) => r.updatedAt.getTime() === old.getTime())).toBe(true);
    expect(after.find((r) => r.id === ids[2])!.position).toBe(5);
  });
});

describe("fix round 1, I4: a Redis that stops answering does not hold the page", () => {
  it("rolls the page back within seconds and frees its row lock", async () => {
    const { page, ids, user } = await seedRawPage([{ type: "paragraph", content: { text: "Hello **there**" } }]);
    const before = await pageState(page.id);
    const started = Date.now();

    const summary = await runConversion(prisma, redis, {
      mode: "apply",
      pageId: page.id,
      onStep: (step) => {
        // From here on Redis accepts commands and never answers.
        if (step === "planned") vi.spyOn(redis, "eval").mockImplementation(() => new Promise(() => undefined) as ReturnType<Redis["eval"]>);
      },
    });

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(summary.errors).toEqual([{ pageId: page.id, error: "Error" }]);
    expect(await pageState(page.id)).toEqual(before);
    const writeStarted = Date.now();
    const write = await updateBlock(prisma, ids[0]!, { content: { text: "after" }, updatedById: user.id });
    expect("data" in write).toBe(true);
    expect(Date.now() - writeStarted).toBeLessThan(2_000);
  });
});

describe("fix round 1, I2, I5, I6 and the entry point", () => {
  it("refuses any argument it does not know; reads --page <id> and --page=<id>", () => {
    expect(parseConversionArgs(["--report"])).toEqual({ mode: "report" });
    expect(parseConversionArgs(["--apply", "--page=abc"])).toEqual({ mode: "apply", pageId: "abc" });
    expect(parseConversionArgs(["--page", "abc", "--report"])).toEqual({ mode: "report", pageId: "abc" });
    for (const argv of [["--apply", "--pag", "nope"], ["--apply", "--page"], ["--report", "--apply"], ["--apply", "-x"], ["--apply", "extra"], []]) {
      expect(typeof parseConversionArgs(argv), JSON.stringify(argv)).toBe("string");
    }
  });

  it("names the database and Redis it will use, never their credentials", () => {
    const line = describeTarget("postgresql://user:s3cretpw@db.example:5432/tellzm?sslmode=require", "redis://default:r3dispw@cache.example:6380/2");
    expect(line).toBe("database db.example:5432/tellzm; redis cache.example:6380 db 2");
    expect(line).not.toMatch(/s3cretpw|r3dispw|user|default/);
  });

  it("counts a block marker at the start of any line, not only the first", async () => {
    const { page } = await seedRawPage([{ type: "paragraph", content: { text: "Steps:\n- a\n- b" } }, { type: "heading", content: "Plain", props: { level: 2 } }]);
    const result = await convertPage(prisma, page.id, "report");
    expect(result.blockMarkers).toEqual({ paragraph: 1 });
  });

  it("from the command line: an unknown argument exits 2 before connecting, also through a symbolic link; a missing --page exits 2", async () => {
    const script = resolve(__dirname, "../convert-page-blocks.ts");
    const link = join(mkdtempSync(join(tmpdir(), "convert-link-")), "convert.ts");
    symlinkSync(script, link);
    const unreachable = { DATABASE_URL: "postgresql://nobody:none@127.0.0.1:1/none_test", REDIS_URL: "redis://127.0.0.1:1" };
    for (const path of [script, link]) {
      const out = await runScript(path, ["--apply", "--pag", "nope"], unreachable);
      expect(out.code, path).toBe(2);
      expect(out.stderr).toContain("Unknown argument");
    }
    const env = { DATABASE_URL: process.env["DATABASE_URL"] ?? "", REDIS_URL: process.env["REDIS_URL"] ?? "" };
    const missing = await runScript(script, ["--report", "--page=no-such-page"], env);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("No page has that id");
    expect(missing.stderr).toMatch(/\[convert-page-blocks\] report: database [^ ]+; redis: not used/);
  });

  it("T076 M1: --report runs without REDIS_URL (it never connects to Redis) and says so; --apply still refuses without it", async () => {
    const script = resolve(__dirname, "../convert-page-blocks.ts");
    const report = await runScript(script, ["--report", "--page=no-such-page"], { DATABASE_URL: process.env["DATABASE_URL"] ?? "" });
    // It reached the database: the page is looked up there.
    expect(report.stderr).toContain("No page has that id");
    expect(report.stderr).toMatch(/\[convert-page-blocks\] report: database [^ ]+; redis: not used/);
    const apply = await runScript(script, ["--apply", "--page=no-such-page"], { DATABASE_URL: process.env["DATABASE_URL"] ?? "" });
    expect(apply.code).toBe(2);
    expect(apply.stderr).toContain("REDIS_URL is not set");
    expect(apply.stderr).not.toContain("No page has that id");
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

// ─── Fix round 2 ─────────────────────────────────────────────────────────────

describe("fix round 2, N2: a stored paragraph's Markdown escapes hide their backslash, as main's Markdown does", () => {
  it("consumes a backslash before any ASCII punctuation in a stored top-level paragraph only; counted", async () => {
    const { page, ids } = await seedRawPage([
      { type: "paragraph", content: { text: "1\\. First \\# tag \\- dash \\! and C:\\dir" } },
      { type: "heading", content: "1\\. First \\# tag", props: { level: 2 } },
      { type: "toggle", content: { text: "t", blocks: [{ type: "paragraph", content: "in \\# toggle", props: {} }] } },
    ]);
    const report = await convertPage(prisma, page.id, "report");
    expect(report.failures).toEqual([]);
    expect(report.paragraphEscapes).toEqual({ paragraph: 1 });

    await convertPage(prisma, page.id, "apply");
    const plain = new Map((await rowsOf(page.id)).map((r) => [r.id, r.plainText]));
    expect(plain.get(ids[0]!)).toBe("1. First # tag - dash ! and C:\\dir");
    expect(plain.get(ids[1]!)).toBe("1\\. First \\# tag");
    expect(plain.get(ids[2]!)).toContain("in \\# toggle");
  });

  it("a normaliser that keeps the hidden backslashes is caught by the independent reading", async () => {
    const { page, ids } = await seedRawPage([{ type: "paragraph", content: { text: "1\\. First \\# tag" } }]);
    // The caller's rule escapes only the seven marker characters: `\.` and `\#` keep their backslash.
    const result = await convertPage(prisma, page.id, "report", { normalize: (r) => (r.id === ids[0] ? normalizeInput(r) : normalizeBlock(r)) });
    expect(result.failures.map((f) => [f.blockId, f.check])).toEqual([[ids[0], "text"]]);
  });
});

describe("fix round 2, N3: a page whose rows are all canonical gets its search text, and nothing else", () => {
  async function canonicalPage() {
    const canonical = (t: string) => normalizeBlock({ id: "x", type: "paragraph", content: t, props: {} });
    const seeded = await seedRawPage([
      { type: "paragraph", content: canonical("alpha").content, position: 4 },
      { type: "embed", content: {}, props: { sourceType: "task", sourceId: "t1" }, position: 9 },
      { type: "paragraph", content: canonical("beta").content, position: 12 },
    ]);
    const old = new Date(Date.UTC(2025, 1, 1));
    await prisma.pageBlock.updateMany({ where: { pageId: seeded.page.id }, data: { plainText: "", updatedAt: old } });
    await prisma.page.update({ where: { id: seeded.page.id }, data: { updatedAt: old } });
    return seeded;
  }

  it("writes plainText only: no version, no edit time, no position, no kept original; a second run writes nothing; the report writes nothing", async () => {
    const { page, ids } = await canonicalPage();
    const before = await pageState(page.id);

    const report = await runConversion(prisma, redis, { mode: "report", pageId: page.id });
    expect(report.plainTextMissing).toBe(2);
    expect(await pageState(page.id)).toEqual(before);

    const result = await runConversion(prisma, redis, { mode: "apply", pageId: page.id });
    expect(result.pagesFilled).toBe(1);
    expect(result.plainTextFilled).toBe(2);
    const after = await pageState(page.id);
    expect(after.version).toBe(before.version);
    expect(after.legacy).toBe(0);
    const pageRow = await prisma.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(pageRow.updatedAt).toEqual(new Date(Date.UTC(2025, 1, 1)));
    expect(after.rows.map((r) => r.plainText)).toEqual(["alpha", "", "beta"]);
    const strip = (rows: typeof after.rows) => rows.map(({ plainText: _p, ...rest }) => rest);
    expect(strip(after.rows)).toEqual(strip(before.rows));
    expect(ids).toHaveLength(3);

    const again = await runConversion(prisma, redis, { mode: "apply", pageId: page.id });
    expect(again.pagesFilled).toBe(0);
    expect(again.pagesUnchanged).toBe(1);
    expect(await pageState(page.id)).toEqual(after);
  });

  it("waits for nobody: a page open live is skipped, and a write between the read and the lock leaves it for the re-run", async () => {
    const open = await canonicalPage();
    await redis.set(fenceKey(open.page.id), "another-process", "PX", 15_000);
    const before = await pageState(open.page.id);
    const live = await runConversion(prisma, redis, { mode: "apply", pageId: open.page.id });
    expect(live.skipped).toEqual([{ pageId: open.page.id, reason: "live" }]);
    expect(await pageState(open.page.id)).toEqual(before);

    const busy = await canonicalPage();
    const changed = await runConversion(prisma, redis, {
      mode: "apply",
      pageId: busy.page.id,
      onStep: async (step) => {
        if (step === "planned") await updateBlock(prisma, busy.ids[0]!, { content: { text: "edited" }, updatedById: busy.user.id });
      },
    });
    expect(changed.skipped).toEqual([{ pageId: busy.page.id, reason: "changed" }]);
  });
});

describe("fix round 2, N4: a row that is the source of a synced block is not split", () => {
  it("fails its check and leaves the page untouched; an unsplit synced source converts", async () => {
    const owner = await seedOwner();
    const { page, ids } = await seedRawPage([{ type: "paragraph", content: MEDIA_DOC }, { type: "paragraph", content: { text: "plain source" } }], owner);
    const host = await seedRawPage([{ type: "synced_ref", content: {}, props: {} }, { type: "synced_ref", content: {}, props: {} }], owner);
    await prisma.syncedBlockRef.create({ data: { canonicalBlockId: ids[0]!, hostPageId: host.page.id, hostBlockId: host.ids[0]! } });
    const before = await pageState(page.id);

    const result = await convertPage(prisma, page.id, "apply");

    expect(result.failures).toEqual([{ blockId: ids[0], check: "count", detail: expect.stringContaining("synced") }]);
    expect(await pageState(page.id)).toEqual(before);

    await prisma.syncedBlockRef.deleteMany({});
    await prisma.syncedBlockRef.create({ data: { canonicalBlockId: ids[1]!, hostPageId: host.page.id, hostBlockId: host.ids[1]! } });
    const other = await convertPage(prisma, page.id, "apply");
    expect(other.failures).toEqual([]);
    expect(other.status).toBe("converted");
  });
});

describe("fix round 2: checked flags that stop counting are counted and listed", () => {
  it("counts per type, with ids, a stored {text, checked: true} and a props.checked: true", async () => {
    const { page, ids } = await seedRawPage([
      { type: "checkListItem", content: { text: "done", checked: true } },
      { type: "checkListItem", content: { text: "open" }, props: { checked: true } },
      { type: "checkListItem", content: [{ text: "array keeps it", checked: true }] },
      { type: "bulletListItem", content: { text: "plain" } },
    ]);
    const summary = await runConversion(prisma, null, { mode: "report", pageId: page.id });
    expect(summary.checkedFlags).toEqual({ checkListItem: 2 });
    expect(summary.checkedFlagRows).toEqual([
      { pageId: page.id, blockId: ids[0] },
      { pageId: page.id, blockId: ids[1] },
    ]);
    expect(formatSummary(summary)).toContain(ids[1]!);
  });
});

// ─── Phase 16 fix: table cells holding styled text (found on a copy of production) ─
// Made-up content of the shape found: `{rows: [{cells: [[{type: "text", text, styles}] | []]}]}`.

const styled = (t: string, styles: Record<string, unknown> = {}) => ({ type: "text", text: t, styles });

/** A table of the shape production holds: one or no styled run per cell, styles empty, bold or italic. */
const STYLED_TABLE = {
  rows: [
    { cells: [[styled("Step", { bold: true })], [styled("Who", { bold: true })], [styled("When")]] },
    { cells: [[styled("Prepare the list")], [styled("Team A", { italic: true })], []] },
    { cells: [[styled("Send it", {})], [], [styled("Friday", { bold: true })]] },
  ],
};

/** A copy of a document node with every mark of `type` taken off its text. */
function withoutMark(node: unknown, type: string): unknown {
  if (Array.isArray(node)) return node.map((n) => withoutMark(n, type));
  if (typeof node !== "object" || node === null) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "marks" && Array.isArray(value)) {
      const kept = value.filter((m) => (m as { type?: unknown }).type !== type);
      if (kept.length > 0) out[key] = kept;
    } else {
      out[key] = withoutMark(value, type);
    }
  }
  return out;
}

/** Every text node of a document node, with its mark types. */
function runsOf(node: unknown): Array<[string, string[]]> {
  const out: Array<[string, string[]]> = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n !== "object" || n === null) return;
    const r = n as { type?: unknown; text?: unknown; marks?: Array<{ type: string }>; content?: unknown };
    if (r.type === "text" && typeof r.text === "string") out.push([r.text, (r.marks ?? []).map((m) => m.type)]);
    walk(r.content);
  };
  walk(node);
  return out;
}

describe("phase 16: a table whose cells hold styled text converts with its formatting", () => {
  it("--report passes, --apply stores the formatting as marks, the check passes, a second run changes nothing", async () => {
    const { page, ids } = await seedRawPage([
      { type: "heading", content: { text: "Plan" }, props: { level: 2 } },
      { type: "table", content: STYLED_TABLE, props: {} },
      { type: "paragraph", content: { text: "After the table" } },
    ]);

    const report = await convertPage(prisma, page.id, "report");
    expect(report.failures).toEqual([]);
    expect(report.status).toBe("would_convert");
    expect(report.byType["table"]).toEqual({ rows: 1, alreadyCanonical: 0, converted: 1, failures: 0 });
    // Text read as typed: no Markdown markers interpreted, no block markers, nothing renamed.
    expect(report.inlineMarkers).toEqual({});
    expect(report.blockMarkers).toEqual({});
    expect(report.renamed).toEqual({});

    const applied = await convertPage(prisma, page.id, "apply");
    expect(applied.failures).toEqual([]);
    expect(applied.status).toBe("converted");
    const row = (await rowsOf(page.id)).find((r) => r.id === ids[1])!;
    expect(row.type).toBe("table");
    expect(runsOf(row.content)).toEqual([
      ["Step", ["bold"]],
      ["Who", ["bold"]],
      ["When", []],
      ["Prepare the list", []],
      ["Team A", ["italic"]],
      ["Send it", []],
      ["Friday", ["bold"]],
    ]);
    expect(row.plainText).toBe(["Step\tWho\tWhen", "Prepare the list\tTeam A\t", "Send it\t\tFriday"].join("\n"));
    expect((await legacyOf(page.id)).some((l) => l.blockId === ids[1])).toBe(true);

    const state = await pageState(page.id);
    const again = await convertPage(prisma, page.id, "apply");
    expect(again.failures).toEqual([]);
    expect(again.converted).toBe(0);
    expect(again.status).toBe("unchanged");
    expect(await pageState(page.id)).toEqual(state);
  });

  it("a table mixing plain, {text} and styled cells, and a styled cell holding only an empty string, converts", async () => {
    const { page, ids } = await seedRawPage([
      {
        type: "table",
        content: {
          rows: [
            ["**Plain**", { text: "Object" }, [styled("Styled", { bold: true })]],
            [[styled("", { bold: true })], ["a", "b"], [styled("x"), "*y*"]],
          ],
        },
      },
      { type: "table", content: { rows: [["Name", "Role"], ["Ann", "Lead"]] } },
    ]);
    const result = await convertPage(prisma, page.id, "apply");
    expect(result.failures).toEqual([]);
    const row = (await rowsOf(page.id)).find((r) => r.id === ids[0])!;
    expect(runsOf(row.content)).toEqual([
      ["Plain", ["bold"]],
      ["Object", []],
      ["Styled", ["bold"]],
      ["ab", []],
      ["x", []],
      ["y", ["italic"]],
    ]);
  });

  it("the check compares formatting: a normaliser that drops bold fails the text check and the page is left as it is", async () => {
    const { page, ids } = await seedRawPage([
      { type: "table", content: STYLED_TABLE },
      { type: "paragraph", content: { text: "A **bold** claim" } },
      { type: "bulletListItem", content: [{ text: "Item", styles: { bold: true } }] },
      { type: "paragraph", content: [styled("run", { italic: true })] },
    ]);
    // Control: the real normaliser passes every row.
    expect((await convertPage(prisma, page.id, "report")).failures).toEqual([]);
    const before = await pageState(page.id);

    const dropping = (type: string) => (row: StoredBlock): CanonicalBlock => {
      const out = normalizeBlock(row);
      return { ...out, content: withoutMark(out.content, type) };
    };
    const bold = await convertPage(prisma, page.id, "apply", { normalize: dropping("bold") });
    expect(bold.failures).toEqual([
      { blockId: ids[0], check: "text", detail: "formatting differs: bold on 13 characters before, 0 after" },
      { blockId: ids[1], check: "text", detail: "formatting differs: bold on 4 characters before, 0 after" },
      { blockId: ids[2], check: "text", detail: "formatting differs: bold on 4 characters before, 0 after" },
    ]);
    expect(bold.status).toBe("failed");
    const italic = await convertPage(prisma, page.id, "apply", { normalize: dropping("italic") });
    expect(italic.failures.map((f) => [f.blockId, f.check])).toEqual([
      [ids[0], "text"],
      [ids[3], "text"],
    ]);
    // Bold moved to another cell of as many characters is caught too ("Step" plain, "When" bold).
    const moveBold = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(moveBold);
      if (typeof node !== "object" || node === null) return node;
      const n = node as Record<string, unknown>;
      if (n["type"] === "text" && n["text"] === "Step") return { type: "text", text: "Step" };
      if (n["type"] === "text" && n["text"] === "When") return { type: "text", text: "When", marks: [{ type: "bold" }] };
      return { ...n, ...(n["content"] !== undefined ? { content: moveBold(n["content"]) } : {}) };
    };
    const moved = await convertPage(prisma, page.id, "apply", {
      normalize: (row) => {
        const out = normalizeBlock(row);
        return row.id === ids[0] ? { ...out, content: moveBold(out.content) } : out;
      },
    });
    expect(moved.failures).toEqual([{ blockId: ids[0], check: "text", detail: "formatting differs: bold on 13 characters before, 13 after" }]);
    expect(await pageState(page.id)).toEqual(before);
  });

  it("a style with no mark refuses the row, and the report names the style, never a key it does not know", async () => {
    const { page, ids } = await seedRawPage([
      { type: "table", content: { rows: [{ cells: [[styled("u", { underline: true, bold: true })], [styled("c", { textColor: "red", "SECRET-KEY": true })]] }] } },
    ]);
    const before = await pageState(page.id);
    const summary = await runConversion(prisma, null, { mode: "report", pageId: page.id });
    expect(summary.failures).toEqual([
      { pageId: page.id, blockId: ids[0], check: "unrecognised", detail: "content that matches no stored shape (styles with no mark: (other), textColor, underline)" },
    ]);
    expect(formatSummary(summary)).not.toContain("SECRET");
    expect(await pageState(page.id)).toEqual(before);
  });
});
