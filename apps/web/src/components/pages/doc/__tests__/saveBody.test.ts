/**
 * Phase 6 fix round 1, C2 — a save whose answer was lost is recognised by its
 * key: the page read back after it builds the same key as the body that was
 * sent. Proved here with the package's fixtures (every stored shape, and a page
 * with production's mix) run through the server's own row builder.
 */
import { describe, expect, it } from "vitest";
import { isIslandBlockType, pageDocSchema } from "@axon/page-doc";
import type { StoredBlock } from "@axon/page-doc";
import type { PageBlockDTO } from "@axon/shared-types";
import { buildAllShapesPage, buildMixedPage } from "../../../../../../../packages/page-doc/src/__tests__/fixtures";
import { toBlockRow } from "../../../../../../api/src/services/page/page-block-row";
import { canonicalJson, docToSaveBlocks, documentFromRows, saveBodyOf, saveBodyOfRows } from "../saveBody";
import { blockNode } from "../blockCommands";
import { BLOCK_ITEMS } from "../../BlockCommandMenu";
import type { SaveBlock } from "../saveBody";

function asRow(block: StoredBlock, position: number): PageBlockDTO {
  return {
    id: block.id,
    pageId: "page-1",
    parentBlockId: null,
    type: block.type as PageBlockDTO["type"],
    content: block.content,
    props: (block.props ?? {}) as PageBlockDTO["props"],
    position,
    direction: (block.direction ?? "auto") as PageBlockDTO["direction"],
    createdById: "u1",
    updatedById: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

/** Postgres jsonb key order: shorter keys first, then bytewise (fix round 2, R1). */
function jsonb(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonb);
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(keys.map((key) => [key, jsonb((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/** The stored rows as Postgres hands them back: every object's keys in jsonb order. */
function throughJsonb(rows: PageBlockDTO[]): PageBlockDTO[] {
  return rows.map((row) => ({ ...row, content: jsonb(row.content), props: jsonb(row.props) as PageBlockDTO["props"] }));
}

/** What the server stores for a save body, as `saveDocument` does: an opaque block keeps its row, the rest go through `toBlockRow`. */
function store(sent: SaveBlock[], before: PageBlockDTO[]): PageBlockDTO[] {
  const byId = new Map(before.map((row) => [row.id, row]));
  return sent.map((block, position) => {
    if ("opaque" in block) {
      const kept = byId.get(block.id);
      if (kept === undefined) throw new Error(`opaque block ${block.id} is not a row`);
      return { ...kept, position };
    }
    const row = toBlockRow({ id: block.id, type: block.type, content: block.content, props: block.props, direction: block.direction }, { onUnrecognised: "reject" });
    const props = typeof row.props === "object" && row.props !== null && !Array.isArray(row.props) ? row.props : {};
    const direction = row.direction === "ltr" || row.direction === "rtl" ? row.direction : "auto";
    return asRow({ id: block.id, type: row.type, content: row.content, props, direction }, position);
  });
}

/** The editor's document for these rows, as the editor holds it. */
function editorDocument(rows: PageBlockDTO[]) {
  return pageDocSchema.nodeFromJSON(documentFromRows(rows)).toJSON();
}

describe("a stored save reads back to the same key", () => {
  it.each([
    ["every stored shape", buildAllShapesPage()],
    ["a page with production's mix", buildMixedPage()],
  ])("%s", (_name, page) => {
    const rows = page.map(asRow);
    const sent = docToSaveBlocks(editorDocument(rows));
    const key = canonicalJson(sent);
    const readBack = saveBodyOfRows(store(sent, rows));
    expect(readBack).not.toBeNull();
    expect(readBack!.key).toBe(key);
  });

  it.each([
    ["every stored shape", buildAllShapesPage()],
    ["a page with production's mix", buildMixedPage()],
  ])("%s, read back through jsonb's key order", (_name, page) => {
    const rows = page.map(asRow);
    const sent = docToSaveBlocks(editorDocument(rows));
    const sentText = JSON.stringify(sent);
    const readBack = saveBodyOfRows(throughJsonb(store(sent, rows)));
    expect(readBack?.key).toBe(saveBodyOf(editorDocument(rows))?.key);
    // The body that is sent is unchanged by the key.
    expect(JSON.stringify(docToSaveBlocks(editorDocument(rows)))).toBe(sentText);
  });

  it("every island type's default settings, read back through jsonb's key order", () => {
    const types = BLOCK_ITEMS.map((item) => item.type).filter((type) => isIslandBlockType(type));
    expect(types.length).toBeGreaterThan(5);
    for (const type of types) {
      const node = blockNode(type, `id-${type}`, "auto");
      expect(node).not.toBeNull();
      const doc = pageDocSchema.nodeFromJSON({ type: "doc", content: [node] }).toJSON();
      const sent = docToSaveBlocks(doc);
      const readBack = saveBodyOfRows(throughJsonb(store(sent, [])));
      expect({ type, key: readBack?.key }).toEqual({ type, key: saveBodyOf(doc)?.key });
    }
  });

  it("each shape alone", () => {
    for (const [index, block] of buildAllShapesPage().entries()) {
      const rows = [asRow(block, 0)];
      const sent = docToSaveBlocks(editorDocument(rows));
      expect({ index, key: saveBodyOfRows(store(sent, rows))?.key }).toEqual({ index, key: canonicalJson(sent) });
    }
  });

  it("the key does not depend on the order of object keys, and nothing else is equal by it", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(canonicalJson({ a: { c: null, d: [2, { x: 2, y: 1 }] }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: "1" }));
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
    expect(Object.getPrototypeOf(JSON.parse(canonicalJson(JSON.parse('{"__proto__":{"x":1}}'))))).toBe(Object.prototype);
    expect(canonicalJson(JSON.parse('{"__proto__":{"x":1}}'))).toBe('{"__proto__":{"x":1}}');
  });

  it("a different document builds a different key", () => {
    const rows = buildMixedPage(10).map(asRow);
    const doc = editorDocument(rows);
    const body = saveBodyOf(doc);
    const first = doc.content?.[0];
    expect(first).toBeDefined();
    const changed = { ...doc, content: [{ type: "paragraph", attrs: { blockId: "zz", dir: "auto", props: null }, content: [{ type: "text", text: "x" }] }, ...(doc.content ?? [])] };
    expect(saveBodyOf(changed)?.key).not.toBe(body?.key);
  });
});

// Spec 079 T097 fix round 5 (A): the page opened in the browser is one read of one page.
describe("the page's rows as the editor's document: one budget of filler cells", () => {
  const cellsIn = (value: unknown): number => {
    let n = 0;
    const walk = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      const { type, content } = node as { type?: unknown; content?: unknown };
      if (type === "tableCell" || type === "tableHeader") n++;
      if (Array.isArray(content)) content.forEach(walk);
    };
    walk(value);
    return n;
  };
  /** A table of the older form: 1,000 empty cells above 20 empty rows. Alone it is filled with 20,000 cells. */
  const hostile = (id: string, position: number) =>
    asRow({ id, type: "table", content: { rows: [Array.from({ length: 1000 }, () => ""), ...Array.from({ length: 20 }, () => [])] }, props: {}, direction: "auto" }, position);

  it("five such tables gain 40,000 cells, not 100,000: the first two are filled and the others stay short", () => {
    const rows = Array.from({ length: 5 }, (_, i) => hostile(`t${i}`, i));
    const document = documentFromRows(rows);
    expect(document.content.map((node) => cellsIn(node))).toEqual([21_000, 21_000, 1000, 1000, 1000]);
    // What the editor would send back for the page as opened holds the same tables: the short ones short.
    expect(saveBodyOfRows(rows)?.blocks.map((block) => ("opaque" in block ? 0 : cellsIn(block.content)))).toEqual([21_000, 21_000, 1000, 1000, 1000]);
  });
});
