/**
 * T107: a paragraph row that holds a whole document (today's paragraph editor
 * stored a StarterKit document in one row; 3 such rows at the census) is split
 * into typed rows on every server path that copies stored rows, as the
 * conversion splits it: a page copy (and the workspace copy), a version
 * restore, a page made from a template version. A list becomes one row per
 * item. Before T107 each of these stored the document as one paragraph of
 * lines (its lists and headings flattened).
 *
 * The census shapes: (A) a heading, a paragraph and a list of two items (seen
 * in Phase 12); (B) a document of every kind (lists, a nested list, code, a
 * rule, a quote holding an upload: the conversion's test shape); (C) a
 * document of paragraphs only, which stays one row.
 */
import { describe, it, expect } from "vitest";
import type { PageBlock, Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import { duplicatePage } from "../page.service.js";
import { instantiateTemplate } from "../page-instantiate.service.js";
import { replacePageBlocks } from "../page-document.service.js";
import { pageAdapter } from "../../entity-snapshot/adapters/page.adapter.js";
import pagesCloner from "../../workspace-duplication/cloners/pages.cloner.js";
import type { DuplicateRequest } from "../../workspace-duplication/types.js";

const text = (t: string) => ({ type: "text", text: t });
const para = (...c: unknown[]) => (c.length > 0 ? { type: "paragraph", content: c } : { type: "paragraph" });
const li = (...c: unknown[]) => ({ type: "listItem", content: c });
const doc = (...c: unknown[]) => ({ type: "doc", content: c });

const SHAPE_A = doc(
  { type: "heading", attrs: { level: 2 }, content: [text("A heading")] },
  para(text("body text")),
  { type: "bulletList", content: [li(para(text("item one"))), li(para(text("item two")))] },
);
const SHAPE_B = doc(
  para(text("Shopping:")),
  { type: "bulletList", content: [li(para(text("milk"))), li(para(text("eggs")))] },
  { type: "codeBlock", attrs: { language: "bash" }, content: [text("npm ci")] },
  { type: "horizontalRule" },
  { type: "blockquote", content: [para(text("see")), { type: "media", attrs: { src: "/uploads/a.png", mimeType: "image/png", filename: "a.png" } }, para(text("after"))] },
  { type: "orderedList", attrs: { start: 1 }, content: [li(para(text("first")), { type: "bulletList", content: [li(para(text("nested")))] }), li(para(text("second")))] },
);
const SHAPE_C = doc(para(text("one")), para(text("two")));

/** What each shape becomes, row by row: type and search text. */
const ROWS_A: Array<[string, string]> = [
  ["heading", "A heading"],
  ["paragraph", "body text"],
  ["bulletListItem", "item one"],
  ["bulletListItem", "item two"],
];
const ROWS_B: Array<[string, string]> = [
  ["paragraph", "Shopping:"],
  ["bulletListItem", "milk"],
  ["bulletListItem", "eggs"],
  ["codeBlock", "npm ci"],
  ["divider", ""],
  ["quote", "see"],
  ["image", ""],
  ["quote", "after"],
  ["numberedListItem", "first\nnested"],
  ["numberedListItem", "second"],
];
const ROWS_C: Array<[string, string]> = [["paragraph", "one\ntwo"]];

/** Rows of a page around the three shapes, in the order they are written. */
const PAGE_ROWS = [
  { type: "heading", content: { text: "Before" }, props: { level: 1 } },
  { type: "paragraph", content: SHAPE_A, props: {} },
  { type: "paragraph", content: SHAPE_B, props: {} },
  { type: "paragraph", content: SHAPE_C, props: {} },
  { type: "paragraph", content: { text: "After" }, props: {} },
];
const EXPECTED: Array<[string, string]> = [["heading", "Before"], ...ROWS_A, ...ROWS_B, ...ROWS_C, ["paragraph", "After"]];

async function world() {
  const w = await seedTwoWorkspaces();
  const ctx = { userId: w.a.owner.id, workspaceId: w.a.workspace.id };
  return { w, ctx };
}

/** A page whose rows are stored as the old editor stored them (written raw, as the database holds them). */
async function oldPage(ctx: { userId: string; workspaceId: string }) {
  const page = await prisma.page.create({ data: { workspaceId: ctx.workspaceId, title: "Old page", ownerId: ctx.userId } });
  const ids: string[] = [];
  for (const [i, row] of PAGE_ROWS.entries()) {
    const created = await prisma.pageBlock.create({
      data: { pageId: page.id, type: row.type, content: row.content as Prisma.InputJsonValue, props: row.props, position: i + 1, createdById: ctx.userId },
    });
    ids.push(created.id);
  }
  return { page, ids };
}

const ORDER = [{ position: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];
const rowsOf = (pageId: string) => prisma.pageBlock.findMany({ where: { pageId }, orderBy: ORDER });
const shape = (rows: PageBlock[]) => rows.map((r): [string, string] => [r.type, r.plainText]);

/** The details every path must keep: one item per list row, the second numbered item's number, the image. */
function expectDetails(rows: PageBlock[]): void {
  for (const row of rows) {
    if (row.type.endsWith("ListItem")) expect((row.content as { content?: unknown[] }).content).toHaveLength(1);
  }
  const numbered = rows.filter((r) => r.type === "numberedListItem");
  expect(numbered.map((r) => (r.content as { attrs?: { start?: number } }).attrs?.start ?? 1)).toEqual([1, 2]);
  expect(rows.find((r) => r.type === "image")?.props).toMatchObject({ url: "/uploads/a.png" });
  expect(rows.find((r) => r.type === "heading" && r.plainText === "A heading")?.props).toEqual({ level: 2 });
}

describe("T107: a page copy splits a paragraph row holding a whole document", () => {
  it("duplicatePage: the census shapes become typed rows, a list one row per item; the original is untouched", async () => {
    const { ctx } = await world();
    const { page } = await oldPage(ctx);
    const before = await rowsOf(page.id);

    const result = await duplicatePage(prisma, page.id, ctx.userId);
    if ("error" in result) throw new Error(result.message);

    const copy = await rowsOf(result.data.id);
    expect(shape(copy)).toEqual(EXPECTED);
    expectDetails(copy);
    expect(copy.every((r) => r.parentBlockId === null)).toBe(true);
    expect(await rowsOf(page.id)).toEqual(before);
  });

  it("the workspace copy splits them the same way, and maps the old row to its first part", async () => {
    const { w, ctx } = await world();
    const { page, ids } = await oldPage(ctx);
    const registry = new Map<string, string>();
    const req = {
      sourceWorkspaceId: ctx.workspaceId,
      targetCompanyId: w.b.company.id,
      actorId: ctx.userId,
      newName: "Copy",
      entities: { pages: "with_content" },
    } as unknown as DuplicateRequest;
    await prisma.$transaction((tx) => pagesCloner.create(tx, req, registry, w.b.workspace.id, { skippedMembers: [], droppedLinks: [] }));
    const copy = await rowsOf(registry.get(page.id)!);
    expect(shape(copy)).toEqual(EXPECTED);
    expect(registry.get(ids[1]!)).toBe(copy[1]!.id);
    expect(registry.get(ids[2]!)).toBe(copy[5]!.id);
  });
});

describe("T107: a version restore splits a paragraph row holding a whole document", () => {
  it("restore (replacePageBlocks): the first part keeps the row's id, the others get new ids", async () => {
    const { ctx } = await world();
    const { page, ids } = await oldPage(ctx);
    const saved = await pageAdapter.serialize(prisma, page.id);
    if (!saved) throw new Error("no snapshot");
    await prisma.pageBlock.deleteMany({ where: { pageId: page.id } });

    await replacePageBlocks(
      null,
      page.id,
      saved.blocks.map((b) => ({ ...b, createdAt: new Date(b.createdAt) })),
      { id: ctx.userId, name: "Owner" },
      "restore",
      { prisma },
    );

    const rows = await rowsOf(page.id);
    expect(shape(rows)).toEqual(EXPECTED);
    expectDetails(rows);
    expect([rows[0]!.id, rows[1]!.id, rows[5]!.id, rows[15]!.id, rows[16]!.id]).toEqual(ids);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it("restore (pageAdapter.apply, the snapshot path): the same rows", async () => {
    const { ctx } = await world();
    const { page, ids } = await oldPage(ctx);
    const saved = await pageAdapter.serialize(prisma, page.id);
    if (!saved) throw new Error("no snapshot");
    await prisma.$transaction((tx) => pageAdapter.apply(tx, page.id, saved));
    const rows = await rowsOf(page.id);
    expect(shape(rows)).toEqual(EXPECTED);
    expect(rows[1]!.id).toBe(ids[1]);
  });

  it("a row that is the source of a synced block is restored whole: its copies mirror one row", async () => {
    const { ctx } = await world();
    const { page, ids } = await oldPage(ctx);
    const host = await prisma.page.create({ data: { workspaceId: ctx.workspaceId, title: "Host", ownerId: ctx.userId } });
    const hostBlock = await prisma.pageBlock.create({ data: { pageId: host.id, type: "paragraph", content: {}, props: {}, position: 1, createdById: ctx.userId } });
    await prisma.syncedBlockRef.create({ data: { canonicalBlockId: ids[1]!, hostPageId: host.id, hostBlockId: hostBlock.id } });
    const saved = await pageAdapter.serialize(prisma, page.id);
    if (!saved) throw new Error("no snapshot");
    await prisma.$transaction((tx) => pageAdapter.apply(tx, page.id, saved));
    const rows = await rowsOf(page.id);
    expect(rows[1]!.id).toBe(ids[1]);
    expect(rows[1]!.type).toBe("paragraph");
    // Shape A stays one row; shape B is still split.
    expect(rows).toHaveLength(EXPECTED.length - ROWS_A.length + 1);
  });
});

describe("T107: a page made from a template version splits such a block", () => {
  async function template(blocks: unknown[], conditions: unknown[], ctx: { userId: string; workspaceId: string }) {
    const t = await prisma.pageTemplate.create({
      data: { workspaceId: ctx.workspaceId, name: "T", authorId: ctx.userId, status: "published", currentVersion: 1, tags: [] },
    });
    await prisma.pageTemplateVersion.create({
      data: {
        templateId: t.id, version: 1, blocks: blocks as Prisma.InputJsonValue,
        variables: [] as Prisma.InputJsonValue, actions: [] as Prisma.InputJsonValue, conditions: conditions as Prisma.InputJsonValue,
      },
    });
    return t;
  }

  it("the census shapes become typed rows; the conditions still name the stored blocks by index; tokens are filled in the parts", async () => {
    const { w, ctx } = await world();
    const withToken = doc({ type: "heading", attrs: { level: 2 }, content: [text("For {{client}}")] }, { type: "bulletList", content: [li(para(text("a"))), li(para(text("b")))] });
    const blocks = [
      ...PAGE_ROWS.map((row) => ({ type: row.type, content: row.content, props: row.props })),
      { type: "paragraph", content: withToken, props: {} },
      { type: "paragraph", content: { text: "Only when urgent" }, props: {} },
    ];
    // Index 6 is the last stored block; the split of the blocks before it must not move it.
    const t = await template(blocks, [{ blockPosition: 6, variable: "urgent", operator: "=", value: "yes" }], ctx);

    const out = await instantiateTemplate(prisma, t.id, w.a.owner.id, { variableValues: { client: "Acme", urgent: "no" }, workspaceId: ctx.workspaceId });
    if ("error" in out) throw new Error(out.message);
    const rows = await rowsOf(out.data.page.id);
    expect(shape(rows)).toEqual([
      ...EXPECTED,
      ["heading", "For Acme"],
      ["bulletListItem", "a"],
      ["bulletListItem", "b"],
    ]);
    expectDetails(rows);

    const urgent = await instantiateTemplate(prisma, t.id, w.a.owner.id, { variableValues: { client: "Acme", urgent: "yes" }, workspaceId: ctx.workspaceId });
    if ("error" in urgent) throw new Error(urgent.message);
    expect(shape(await rowsOf(urgent.data.page.id)).at(-1)).toEqual(["paragraph", "Only when urgent"]);
  });
});
