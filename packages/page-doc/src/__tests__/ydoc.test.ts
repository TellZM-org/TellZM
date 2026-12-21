import * as Y from "yjs";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import { describe, expect, it } from "vitest";
import { blocksToDoc, docToBlocks } from "../convert.js";
import { pageDocSchema } from "../schema.js";
import type { CanonicalBlock, DocNode, PageDocJSON } from "../types.js";
import {
  Y_FRAGMENT,
  applyServerOp,
  docToYDoc,
  findTopLevelIndex,
  repairTopLevelIds,
  topLevelBlockIds,
  yDocIsEmpty,
  yDocToDoc,
} from "../ydoc.js";
import type { ServerOp } from "../ydoc.js";
import { allFixtures, buildAllShapesPage, buildAllShapesPageExpected, buildMixedPage, buildMixedPageExpected } from "./fixtures.js";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function para(id: string, text: string): CanonicalBlock {
  return {
    id,
    type: "paragraph",
    content: { type: "paragraph", content: text === "" ? [] : [{ type: "text", text }] },
    props: {},
    direction: "auto",
  };
}

function heading(id: string, text: string): CanonicalBlock {
  return { id, type: "heading", content: { type: "heading", content: [{ type: "text", text }] }, props: { level: 2 }, direction: "auto" };
}

/** Paragraphs `p0 … p{n-1}`, text `text i`. */
function sample(count: number): CanonicalBlock[] {
  return Array.from({ length: count }, (_, i) => para(`p${i}`, `text ${i}`));
}

function ydocOf(blocks: CanonicalBlock[]): Y.Doc {
  return docToYDoc(blocksToDoc(blocks));
}

function fragmentOf(ydoc: Y.Doc): Y.XmlFragment {
  return ydoc.getXmlFragment(Y_FRAGMENT);
}

function ids(ydoc: Y.Doc): (string | null)[] {
  return topLevelBlockIds(ydoc);
}

/** What the schema stores for a document: every attribute present. */
function full(doc: PageDocJSON): PageDocJSON {
  return pageDocSchema.nodeFromJSON(doc).toJSON() as PageDocJSON;
}

function textOf(ydoc: Y.Doc, blockId: string): string {
  const node = yDocToDoc(ydoc).content.find((n) => n.attrs?.blockId === blockId);
  if (node === undefined) throw new Error(`no block ${blockId}`);
  return (node.content ?? []).map((c: DocNode) => c.text ?? "").join("");
}

/** The first Y.XmlText of a top-level paragraph, as the editor binding keeps it. */
function textType(ydoc: Y.Doc, blockId: string): Y.XmlText {
  const index = findTopLevelIndex(ydoc, blockId);
  const element = fragmentOf(ydoc).get(index);
  if (!(element instanceof Y.XmlElement)) throw new Error(`no element for ${blockId}`);
  const text = element.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error(`block ${blockId} has no text`);
  return text;
}

/** A user typing: an insert into the paragraph's Y.XmlText at an offset. */
function typeInto(ydoc: Y.Doc, blockId: string, offset: number, text: string): void {
  const type = textType(ydoc, blockId);
  ydoc.transact(() => type.insert(offset, text), "typing");
}

/** A second document created EMPTY and filled from the first one's state. */
function fork(source: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(source));
  return copy;
}

/** Each document gets what the other has that it lacks. */
function sync(a: Y.Doc, b: Y.Doc): void {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, toB, "remote");
  Y.applyUpdate(a, toA, "remote");
}

function assertHealthy(ydoc: Y.Doc): void {
  pageDocSchema.nodeFromJSON(yDocToDoc(ydoc)).check();
  expect(() => docToBlocks(yDocToDoc(ydoc))).not.toThrow();
  const list = ids(ydoc);
  expect(new Set(list).size).toBe(list.length);
}

function assertConverged(a: Y.Doc, b: Y.Doc): void {
  expect(yDocToDoc(a)).toStrictEqual(yDocToDoc(b));
  assertHealthy(a);
  assertHealthy(b);
}

type Captured = { update: Uint8Array; origin: unknown };
function capture(ydoc: Y.Doc): Captured[] {
  const seen: Captured[] = [];
  ydoc.on("update", (update: Uint8Array, origin: unknown) => seen.push({ update, origin }));
  return seen;
}

// ─── Conversion ──────────────────────────────────────────────────────────────

describe("Y_FRAGMENT", () => {
  it("is the fragment name of Tiptap's Collaboration extension", () => {
    expect(Y_FRAGMENT).toBe("default");
  });

  it("is the fragment docToYDoc fills, and what the binding's own read path turns back into the same document", () => {
    const doc = blocksToDoc(buildMixedPage(40));
    const ydoc = docToYDoc(doc);
    expect(fragmentOf(ydoc).length).toBe(40);
    // `yXmlFragmentToProseMirrorRootNode` is what the sync plugin reads the fragment with.
    const node = yXmlFragmentToProseMirrorRootNode(fragmentOf(ydoc), pageDocSchema);
    node.check();
    expect(node.toJSON()).toStrictEqual(full(doc));
  });
});

describe("docToYDoc / yDocToDoc", () => {
  it("yDocToDoc(docToYDoc(d)) is d in the schema's full form for the 126-row page", () => {
    const doc = blocksToDoc(buildMixedPage(126));
    expect(yDocToDoc(docToYDoc(doc))).toStrictEqual(full(doc));
  });

  it("rows survive blocksToDoc → Y.Doc → docToBlocks unchanged: the 126-row page", () => {
    const back = docToBlocks(yDocToDoc(docToYDoc(blocksToDoc(buildMixedPage(126)))));
    expect(back).toStrictEqual(buildMixedPageExpected(126));
  });

  it("rows survive the same trip: the all-shapes page", () => {
    const back = docToBlocks(yDocToDoc(docToYDoc(blocksToDoc(buildAllShapesPage()))));
    expect(back).toStrictEqual(buildAllShapesPageExpected());
  });

  for (const fixture of allFixtures) {
    it(`rows survive the same trip: ${fixture.name || fixture.expected.type}`, () => {
      const back = docToBlocks(yDocToDoc(docToYDoc(blocksToDoc([fixture.expected]))));
      expect(back).toStrictEqual([fixture.expected]);
    });
  }

  it("comes back with null attributes restored, which the Yjs binding does not store", () => {
    const ydoc = ydocOf([para("a", "x")]);
    const node = yDocToDoc(ydoc).content[0];
    expect(node?.attrs).toMatchObject({ blockId: "a", dir: "auto", props: null });
  });

  it("keeps object and array attributes (island content, props, generic props) deep-equal", () => {
    const island: CanonicalBlock = {
      id: "i1",
      type: "database",
      content: { z: [3, 2, 1], a: { nested: [null, "x", { deep: true }] }, n: null },
      props: { list: [], obj: {}, nul: null, k: [1, { a: 2 }] },
      direction: "rtl",
    };
    const withProps: CanonicalBlock = { ...para("p", "x"), props: { custom: { a: [1, 2], b: null } } };
    const back = docToBlocks(yDocToDoc(ydocOf([island, withProps])));
    expect(back).toStrictEqual([island, withProps]);
  });

  it("an empty page is one empty paragraph with no block id, and no rows", () => {
    const ydoc = docToYDoc(blocksToDoc([]));
    expect(yDocIsEmpty(ydoc)).toBe(false);
    expect(ids(ydoc)).toStrictEqual([null]);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual([]);
  });
});

describe("a Y.Doc that was never seeded", () => {
  it("yDocToDoc returns a doc with no content and does not throw; yDocIsEmpty says so", () => {
    const ydoc = new Y.Doc();
    expect(yDocIsEmpty(ydoc)).toBe(true);
    expect(yDocToDoc(ydoc)).toStrictEqual({ type: "doc", content: [] });
    expect(ids(ydoc)).toStrictEqual([]);
    // the seeded one is not empty
    expect(yDocIsEmpty(ydocOf(sample(2)))).toBe(false);
  });

  it("applyServerOp can seed it (insert) and rejects an op on a block that is not there", () => {
    const ydoc = new Y.Doc();
    expect(applyServerOp(ydoc, { op: "delete", blockId: "x" }, "o")).toStrictEqual({ ok: false, reason: "not_found" });
    expect(applyServerOp(ydoc, { op: "insert", index: 0, block: para("a", "A") }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["a"]);
    assertHealthy(ydoc);
  });

  it("replaceAll [] on an unseeded document seeds the placeholder", () => {
    const ydoc = new Y.Doc();
    expect(applyServerOp(ydoc, { op: "replaceAll", blocks: [] }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual([null]);
    assertHealthy(ydoc);
  });
});

// ─── topLevelBlockIds / findTopLevelIndex ────────────────────────────────────

describe("topLevelBlockIds and findTopLevelIndex", () => {
  it("list the ids in order, null for the placeholder", () => {
    expect(ids(ydocOf(sample(4)))).toStrictEqual(["p0", "p1", "p2", "p3"]);
    expect(ids(docToYDoc(blocksToDoc([])))).toStrictEqual([null]);
  });

  it("read the attributes of the top-level elements without converting the document", () => {
    const ydoc = ydocOf(sample(3));
    // An element the schema does not know: converting the document would throw, listing the ids must not.
    const hostile = new Y.XmlElement("notANode");
    hostile.setAttribute("blockId", "hostile");
    fragmentOf(ydoc).push([hostile]);
    expect(() => yDocToDoc(ydoc)).toThrow();
    expect(ids(ydoc)).toStrictEqual(["p0", "p1", "p2", "hostile"]);
    expect(findTopLevelIndex(ydoc, "hostile")).toBe(3);
  });

  it("answer null for a top-level element whose blockId is not a string", () => {
    const ydoc = ydocOf(sample(1));
    const odd = new Y.XmlElement("paragraph");
    odd.setAttribute("blockId", JSON.parse("5"));
    fragmentOf(ydoc).push([odd, new Y.XmlText("loose")]);
    expect(ids(ydoc)).toStrictEqual(["p0", null, null]);
  });

  it("findTopLevelIndex answers -1 for an absent id and for the placeholder's null", () => {
    const ydoc = ydocOf(sample(3));
    expect(findTopLevelIndex(ydoc, "p2")).toBe(2);
    expect(findTopLevelIndex(ydoc, "nope")).toBe(-1);
    expect(findTopLevelIndex(new Y.Doc(), "p0")).toBe(-1);
  });
});

// ─── Server operations ───────────────────────────────────────────────────────

describe("applyServerOp: insert", () => {
  it("inserts at the start, the middle and the end", () => {
    const ydoc = ydocOf(sample(3));
    expect(applyServerOp(ydoc, { op: "insert", index: 0, block: para("a", "A") }, "o")).toStrictEqual({ ok: true });
    expect(applyServerOp(ydoc, { op: "insert", index: 2, block: para("b", "B") }, "o")).toStrictEqual({ ok: true });
    expect(applyServerOp(ydoc, { op: "insert", index: 5, block: para("c", "C") }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["a", "p0", "b", "p1", "p2", "c"]);
    expect(docToBlocks(yDocToDoc(ydoc)).map((b) => b.id)).toStrictEqual(["a", "p0", "b", "p1", "p2", "c"]);
    assertHealthy(ydoc);
  });

  it("clamps the index into [0, length]", () => {
    const ydoc = ydocOf(sample(2));
    applyServerOp(ydoc, { op: "insert", index: -7, block: para("first", "F") }, "o");
    applyServerOp(ydoc, { op: "insert", index: 99, block: para("last", "L") }, "o");
    applyServerOp(ydoc, { op: "insert", index: Number.POSITIVE_INFINITY, block: para("last2", "L2") }, "o");
    expect(ids(ydoc)).toStrictEqual(["first", "p0", "p1", "last", "last2"]);
  });

  it("the block comes back as given, island and heading included", () => {
    const ydoc = ydocOf(sample(1));
    const island: CanonicalBlock = { id: "isl", type: "database", content: { a: [1, { b: null }] }, props: { x: { y: [] } }, direction: "auto" };
    applyServerOp(ydoc, { op: "insert", index: 1, block: island }, "o");
    applyServerOp(ydoc, { op: "insert", index: 2, block: heading("h", "Title") }, "o");
    expect(docToBlocks(yDocToDoc(ydoc)).slice(1)).toStrictEqual([island, heading("h", "Title")]);
  });

  for (const fixture of allFixtures) {
    it(`inserts every kind of block intact: ${fixture.name || fixture.expected.type}`, () => {
      const ydoc = ydocOf(sample(2));
      const block = { ...fixture.expected, id: "ins" };
      expect(applyServerOp(ydoc, { op: "insert", index: 1, block }, "o")).toStrictEqual({ ok: true });
      expect(docToBlocks(yDocToDoc(ydoc))[1]).toStrictEqual(block);
      assertHealthy(ydoc);
    });
  }

  it("replaces the placeholder of an empty page", () => {
    const ydoc = docToYDoc(blocksToDoc([]));
    expect(applyServerOp(ydoc, { op: "insert", index: 0, block: para("a", "A") }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["a"]);
    // wherever the index points
    const other = docToYDoc(blocksToDoc([]));
    applyServerOp(other, { op: "insert", index: 5, block: para("b", "B") }, "o");
    expect(ids(other)).toStrictEqual(["b"]);
    assertHealthy(ydoc);
    assertHealthy(other);
  });

  it("answers duplicate_id for an id that is already on the page, and changes nothing", () => {
    const ydoc = ydocOf(sample(3));
    const before = Y.encodeStateAsUpdate(ydoc);
    const seen = capture(ydoc);
    expect(applyServerOp(ydoc, { op: "insert", index: 1, block: para("p1", "again") }, "o")).toStrictEqual({ ok: false, reason: "duplicate_id" });
    expect(seen).toHaveLength(0);
    expect(Y.encodeStateAsUpdate(ydoc)).toStrictEqual(before);
  });

  it("answers invalid for a block that cannot be converted, and changes nothing", () => {
    const ydoc = ydocOf(sample(2));
    const seen = capture(ydoc);
    const bad: CanonicalBlock = { id: "bad", type: "paragraph", content: { type: "heading" }, props: {}, direction: "auto" };
    expect(applyServerOp(ydoc, { op: "insert", index: 1, block: bad }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    const noId: CanonicalBlock = { ...para("x", "x"), id: "" };
    expect(applyServerOp(ydoc, { op: "insert", index: 1, block: noId }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    const unknownType: CanonicalBlock = { id: "u", type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "nope" }] }] }, props: {}, direction: "auto" };
    expect(applyServerOp(ydoc, { op: "insert", index: 1, block: unknownType }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    expect(seen).toHaveLength(0);
    expect(ids(ydoc)).toStrictEqual(["p0", "p1"]);
  });
});

describe("applyServerOp: replace", () => {
  it("keeps the blockId and the position, and puts the new content in", () => {
    const ydoc = ydocOf(sample(4));
    expect(applyServerOp(ydoc, { op: "replace", blockId: "p2", block: para("p2", "changed") }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["p0", "p1", "p2", "p3"]);
    expect(docToBlocks(yDocToDoc(ydoc))[2]).toStrictEqual(para("p2", "changed"));
    assertHealthy(ydoc);
  });

  it("can change the kind of the block", () => {
    const ydoc = ydocOf(sample(2));
    expect(applyServerOp(ydoc, { op: "replace", blockId: "p1", block: heading("p1", "Now a heading") }, "o")).toStrictEqual({ ok: true });
    expect(docToBlocks(yDocToDoc(ydoc))[1]).toStrictEqual(heading("p1", "Now a heading"));
  });

  it("answers not_found for an unknown id", () => {
    const ydoc = ydocOf(sample(2));
    expect(applyServerOp(ydoc, { op: "replace", blockId: "zz", block: para("zz", "x") }, "o")).toStrictEqual({ ok: false, reason: "not_found" });
  });

  it("answers invalid when block.id differs from blockId, or the block cannot be converted, and changes nothing", () => {
    const ydoc = ydocOf(sample(2));
    const seen = capture(ydoc);
    expect(applyServerOp(ydoc, { op: "replace", blockId: "p0", block: para("other", "x") }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    const bad: CanonicalBlock = { id: "p0", type: "heading", content: { type: "paragraph" }, props: {}, direction: "auto" };
    expect(applyServerOp(ydoc, { op: "replace", blockId: "p0", block: bad }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    expect(seen).toHaveLength(0);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual(sample(2));
  });
});

describe("applyServerOp: delete", () => {
  it("removes the block", () => {
    const ydoc = ydocOf(sample(3));
    expect(applyServerOp(ydoc, { op: "delete", blockId: "p1" }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["p0", "p2"]);
    assertHealthy(ydoc);
  });

  it("answers not_found for an unknown id and changes nothing", () => {
    const ydoc = ydocOf(sample(3));
    const seen = capture(ydoc);
    expect(applyServerOp(ydoc, { op: "delete", blockId: "nope" }, "o")).toStrictEqual({ ok: false, reason: "not_found" });
    expect(seen).toHaveLength(0);
  });

  it("deleting the last remaining block leaves the placeholder", () => {
    const ydoc = ydocOf(sample(1));
    expect(applyServerOp(ydoc, { op: "delete", blockId: "p0" }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual([null]);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual([]);
    assertHealthy(ydoc);
    // and the page can be written again
    expect(applyServerOp(ydoc, { op: "insert", index: 0, block: para("n", "new") }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["n"]);
  });

  it("the placeholder is one change: the delete and the placeholder are in one update", () => {
    const ydoc = ydocOf(sample(1));
    const seen = capture(ydoc);
    applyServerOp(ydoc, { op: "delete", blockId: "p0" }, "o");
    expect(seen).toHaveLength(1);
  });
});

describe("applyServerOp: move", () => {
  it("reorders without changing ids or content", () => {
    const blocks = sample(5);
    const ydoc = ydocOf(blocks);
    expect(applyServerOp(ydoc, { op: "move", blockId: "p1", toIndex: 3 }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["p0", "p2", "p3", "p1", "p4"]);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual(["p0", "p2", "p3", "p1", "p4"].map((id) => blocks.find((b) => b.id === id)));
    expect(applyServerOp(ydoc, { op: "move", blockId: "p4", toIndex: 0 }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["p4", "p0", "p2", "p3", "p1"]);
    assertHealthy(ydoc);
  });

  it("toIndex is the position the block has afterwards, clamped to the list", () => {
    const ydoc = ydocOf(sample(4));
    applyServerOp(ydoc, { op: "move", blockId: "p0", toIndex: 99 }, "o");
    expect(ids(ydoc)).toStrictEqual(["p1", "p2", "p3", "p0"]);
    applyServerOp(ydoc, { op: "move", blockId: "p0", toIndex: -4 }, "o");
    expect(ids(ydoc)).toStrictEqual(["p0", "p1", "p2", "p3"]);
  });

  it("moving a block to where it is answers ok and emits no update", () => {
    const ydoc = ydocOf(sample(3));
    const seen = capture(ydoc);
    expect(applyServerOp(ydoc, { op: "move", blockId: "p1", toIndex: 1 }, "o")).toStrictEqual({ ok: true });
    expect(applyServerOp(ydoc, { op: "move", blockId: "p2", toIndex: 50 }, "o")).toStrictEqual({ ok: true });
    expect(seen).toHaveLength(0);
    expect(ids(ydoc)).toStrictEqual(["p0", "p1", "p2"]);
  });

  it("answers not_found for an unknown id", () => {
    const ydoc = ydocOf(sample(3));
    expect(applyServerOp(ydoc, { op: "move", blockId: "nope", toIndex: 0 }, "o")).toStrictEqual({ ok: false, reason: "not_found" });
  });

  it("keeps an island's content and a table's cells through the copy", () => {
    const rows = buildAllShapesPageExpected();
    const ydoc = docToYDoc(blocksToDoc(rows));
    const last = rows[rows.length - 1] as CanonicalBlock;
    const mid = rows[Math.floor(rows.length / 2)] as CanonicalBlock;
    applyServerOp(ydoc, { op: "move", blockId: last.id, toIndex: 0 }, "o");
    applyServerOp(ydoc, { op: "move", blockId: mid.id, toIndex: 1 }, "o");
    const back = docToBlocks(yDocToDoc(ydoc));
    expect(back[0]).toStrictEqual(last);
    expect(back[1]).toStrictEqual(mid);
    expect(back).toHaveLength(rows.length);
  });
});

describe("applyServerOp: replaceAll", () => {
  it("replaces every block", () => {
    const ydoc = ydocOf(sample(4));
    const next = [para("n1", "one"), heading("n2", "two"), para("p1", "reused id")];
    expect(applyServerOp(ydoc, { op: "replaceAll", blocks: next }, "o")).toStrictEqual({ ok: true });
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual(next);
    assertHealthy(ydoc);
  });

  it("with [] leaves the placeholder, and the page can be written again", () => {
    const ydoc = ydocOf(sample(3));
    expect(applyServerOp(ydoc, { op: "replaceAll", blocks: [] }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual([null]);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual([]);
    assertHealthy(ydoc);
    // already the placeholder: nothing to do
    const seen = capture(ydoc);
    expect(applyServerOp(ydoc, { op: "replaceAll", blocks: [] }, "o")).toStrictEqual({ ok: true });
    expect(seen).toHaveLength(0);
  });

  it("answers duplicate_id for a repeated id and invalid for a block that cannot be converted, changing nothing", () => {
    const ydoc = ydocOf(sample(3));
    const seen = capture(ydoc);
    expect(applyServerOp(ydoc, { op: "replaceAll", blocks: [para("a", "1"), para("a", "2")] }, "o")).toStrictEqual({ ok: false, reason: "duplicate_id" });
    const bad: CanonicalBlock = { id: "b", type: "paragraph", content: null, props: {}, direction: "auto" };
    expect(applyServerOp(ydoc, { op: "replaceAll", blocks: [para("a", "1"), bad] }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    expect(seen).toHaveLength(0);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual(sample(3));
  });
});

describe("applyServerOp: malformed operations", () => {
  it("never throws and changes nothing", () => {
    const ydoc = ydocOf(sample(3));
    const seen = capture(ydoc);
    const bad: ServerOp[] = [
      JSON.parse("null"),
      JSON.parse('"insert"'),
      JSON.parse("{}"),
      JSON.parse('{"op":"explode"}'),
      JSON.parse('{"op":"insert","index":0}'),
      JSON.parse('{"op":"insert","index":"0","block":null}'),
      JSON.parse('{"op":"insert","index":null,"block":{"id":"a"}}'),
      JSON.parse('{"op":"replace","blockId":"p0"}'),
      JSON.parse('{"op":"replace","blockId":5,"block":{}}'),
      JSON.parse('{"op":"delete"}'),
      JSON.parse('{"op":"delete","blockId":7}'),
      JSON.parse('{"op":"move","blockId":"p0"}'),
      JSON.parse('{"op":"move","blockId":"p0","toIndex":"1"}'),
      JSON.parse('{"op":"move","blockId":"p0","toIndex":null}'),
      JSON.parse('{"op":"replaceAll"}'),
      JSON.parse('{"op":"replaceAll","blocks":[null]}'),
      JSON.parse('{"op":"replaceAll","blocks":{}}'),
    ];
    for (const op of bad) {
      const result = applyServerOp(ydoc, op, "o");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(["invalid", "not_found"]).toContain(result.reason);
    }
    expect(applyServerOp(ydoc, { op: "insert", index: Number.NaN, block: para("a", "a") }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    expect(applyServerOp(ydoc, { op: "move", blockId: "p0", toIndex: Number.NaN }, "o")).toStrictEqual({ ok: false, reason: "invalid" });
    expect(seen).toHaveLength(0);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual(sample(3));
  });
});

describe("applyServerOp: transaction and origin", () => {
  const ops: { name: string; op: ServerOp }[] = [
    { name: "insert", op: { op: "insert", index: 1, block: para("n", "new") } },
    { name: "replace", op: { op: "replace", blockId: "p1", block: para("p1", "other") } },
    { name: "delete", op: { op: "delete", blockId: "p1" } },
    { name: "move", op: { op: "move", blockId: "p0", toIndex: 2 } },
    { name: "replaceAll", op: { op: "replaceAll", blocks: [para("x", "x"), para("y", "y")] } },
  ];
  for (const { name, op } of ops) {
    it(`${name} runs in one transaction carrying the origin it was given`, () => {
      const ydoc = ydocOf(sample(3));
      const origin = { source: "assistant", id: 1 };
      const seen = capture(ydoc);
      expect(applyServerOp(ydoc, op, origin)).toStrictEqual({ ok: true });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.origin).toBe(origin);
    });
  }

  it("is replayable on another document from the update alone", () => {
    const a = ydocOf(sample(5));
    const b = fork(a);
    const seen = capture(a);
    applyServerOp(a, { op: "move", blockId: "p4", toIndex: 1 }, "o");
    applyServerOp(a, { op: "replace", blockId: "p2", block: para("p2", "changed") }, "o");
    for (const { update } of seen) Y.applyUpdate(b, update);
    assertConverged(a, b);
  });
});

// ─── Touches only what it concerns ───────────────────────────────────────────

describe("applyServerOp on the 126-block page", () => {
  const rows = buildMixedPageExpected(126);
  const shortParagraph = rows.findIndex((b) => b.type === "paragraph" && JSON.stringify(b.content).length < 200);

  function measure(op: (ids: string[]) => ServerOp): { update: Uint8Array; before: unknown[]; after: unknown[]; ydoc: Y.Doc } {
    const ydoc = docToYDoc(blocksToDoc(rows));
    const before = fragmentOf(ydoc).toArray();
    const seen = capture(ydoc);
    const result = applyServerOp(ydoc, op(rows.map((b) => b.id)), "o");
    expect(result).toStrictEqual({ ok: true });
    expect(seen).toHaveLength(1);
    return { update: (seen[0] as Captured).update, before, after: fragmentOf(ydoc).toArray(), ydoc };
  }

  it("has a short paragraph to work on", () => {
    expect(shortParagraph).toBeGreaterThanOrEqual(0);
  });

  it("replace: an update under 4 KB, the other 125 elements are the same Y objects", () => {
    const target = rows[shortParagraph] as CanonicalBlock;
    const { update, before, after, ydoc } = measure(() => ({ op: "replace", blockId: target.id, block: para(target.id, "a short replacement") }));
    expect(update.byteLength).toBeLessThan(4096);
    expect(after).toHaveLength(126);
    after.forEach((el, i) => {
      if (i !== shortParagraph) expect(el).toBe(before[i]);
    });
    expect(after[shortParagraph]).not.toBe(before[shortParagraph]);
    expect(docToBlocks(yDocToDoc(ydoc))[shortParagraph]).toStrictEqual(para(target.id, "a short replacement"));
  });

  it("insert: an update under 4 KB, all 126 old elements are the same Y objects", () => {
    const { update, before, after } = measure(() => ({ op: "insert", index: 60, block: para("brand-new", "inserted") }));
    expect(update.byteLength).toBeLessThan(4096);
    expect(after).toHaveLength(127);
    expect(after.filter((el) => before.includes(el))).toHaveLength(126);
    expect(after.slice(0, 60)).toStrictEqual(before.slice(0, 60));
    expect(after.slice(61)).toStrictEqual(before.slice(60));
  });

  it("delete: an update under 4 KB, the other 125 elements are the same Y objects", () => {
    const { update, before, after } = measure(() => ({ op: "delete", blockId: (rows[40] as CanonicalBlock).id }));
    expect(update.byteLength).toBeLessThan(4096);
    expect(after).toHaveLength(125);
    expect(after).toStrictEqual(before.filter((_, i) => i !== 40));
    after.forEach((el, i) => expect(el).toBe(before[i < 40 ? i : i + 1]));
  });

  it("move: an update under 4 KB, the other 125 elements are the same Y objects", () => {
    const movable = rows.findIndex((b, i) => i > 10 && b.type === "paragraph" && JSON.stringify(b.content).length < 200);
    const target = rows[movable] as CanonicalBlock;
    const { update, before, after, ydoc } = measure(() => ({ op: "move", blockId: target.id, toIndex: 5 }));
    expect(update.byteLength).toBeLessThan(4096);
    expect(after).toHaveLength(126);
    const kept = after.filter((el) => before.includes(el));
    expect(kept).toHaveLength(125);
    expect(docToBlocks(yDocToDoc(ydoc))[5]).toStrictEqual(target);
  });
});

// ─── Two documents ───────────────────────────────────────────────────────────

describe("two documents kept in sync", () => {
  it("each typing into the same paragraph at a different offset converge with both insertions", () => {
    const a = ydocOf([para("x", "hello world")]);
    const b = fork(a);
    typeInto(a, "x", 0, "AAA");
    typeInto(b, "x", 11, "BBB");
    sync(a, b);
    assertConverged(a, b);
    expect(textOf(a, "x")).toBe("AAAhello worldBBB");
  });

  it("an insert at index 3 on A while B types in block 1: converge, the new block at index 3, B's text kept", () => {
    const a = ydocOf(sample(6));
    const b = fork(a);
    expect(applyServerOp(a, { op: "insert", index: 3, block: para("new", "inserted") }, "server")).toStrictEqual({ ok: true });
    typeInto(b, "p1", 4, "!!");
    sync(a, b);
    assertConverged(a, b);
    expect(ids(a)).toStrictEqual(["p0", "p1", "p2", "new", "p3", "p4", "p5"]);
    expect(textOf(a, "p1")).toBe("text!! 1");
  });

  it("two inserts at the same index, one on each document, converge to the same order with both blocks", () => {
    const a = ydocOf(sample(4));
    const b = fork(a);
    applyServerOp(a, { op: "insert", index: 2, block: para("fromA", "A") }, "server");
    applyServerOp(b, { op: "insert", index: 2, block: para("fromB", "B") }, "server");
    sync(a, b);
    assertConverged(a, b);
    const list = ids(a);
    expect(list).toHaveLength(6);
    expect(list).toContain("fromA");
    expect(list).toContain("fromB");
    expect(ids(a)).toStrictEqual(ids(b));
    expect(list.filter((id) => id !== "fromA" && id !== "fromB")).toStrictEqual(["p0", "p1", "p2", "p3"]);
  });

  it("typing in block Y on B while A deletes block X keeps Y's text", () => {
    const a = ydocOf(sample(4));
    const b = fork(a);
    applyServerOp(a, { op: "delete", blockId: "p1" }, "server");
    typeInto(b, "p2", 0, ">> ");
    sync(a, b);
    assertConverged(a, b);
    expect(ids(a)).toStrictEqual(["p0", "p2", "p3"]);
    expect(textOf(a, "p2")).toBe(">> text 2");
  });

  it("typing in X on B while A replaces X: converge; B's typing is lost with the replaced node", () => {
    const a = ydocOf(sample(4));
    const b = fork(a);
    expect(applyServerOp(a, { op: "replace", blockId: "p1", block: para("p1", "replaced") }, "server")).toStrictEqual({ ok: true });
    typeInto(b, "p1", 4, "ZZ");
    sync(a, b);
    assertConverged(a, b);
    expect(ids(a)).toStrictEqual(["p0", "p1", "p2", "p3"]);
    // Pinned: the replace deletes the element B typed into, and the typing goes with it.
    expect(textOf(a, "p1")).toBe("replaced");
    expect(textOf(b, "p1")).toBe("replaced");
  });

  it("typing in X on B while A moves X: converge; B's typing is lost (a move is a delete and an insert of a copy)", () => {
    const a = ydocOf(sample(5));
    const b = fork(a);
    expect(applyServerOp(a, { op: "move", blockId: "p1", toIndex: 4 }, "server")).toStrictEqual({ ok: true });
    typeInto(b, "p1", 4, "ZZ");
    sync(a, b);
    assertConverged(a, b);
    expect(ids(a)).toStrictEqual(["p0", "p2", "p3", "p4", "p1"]);
    // Pinned: Yjs has no move for XML. The copy is made from the text A saw; B's characters sit in the deleted original.
    expect(textOf(a, "p1")).toBe("text 1");
  });

  it("typing in another block while A moves X is kept", () => {
    const a = ydocOf(sample(5));
    const b = fork(a);
    applyServerOp(a, { op: "move", blockId: "p1", toIndex: 4 }, "server");
    typeInto(b, "p3", 0, "~");
    sync(a, b);
    assertConverged(a, b);
    expect(textOf(a, "p3")).toBe("~text 3");
  });

  it("bold applied over a range on A while B types inside it: converge, and the rows can be written", () => {
    const a = ydocOf([para("x", "hello world")]);
    const b = fork(a);
    const textA = textType(a, "x");
    a.transact(() => textA.format(0, 5, { bold: {} }), "typing");
    typeInto(b, "x", 2, "ZZ");
    sync(a, b);
    assertConverged(a, b);
    expect(textOf(a, "x")).toBe("heZZllo world");
    const blocks = docToBlocks(yDocToDoc(a));
    expect(blocks).toHaveLength(1);
    const runs = ((blocks[0]?.content as DocNode).content ?? []) as DocNode[];
    const bold = runs.filter((r) => r.marks?.some((m) => m.type === "bold")).map((r) => r.text);
    // Text typed inside a formatted range joins the format.
    expect(bold.join("")).toBe("heZZllo");
  });

  it("a document created empty and filled from the first one's state has each block once", () => {
    const rows = buildMixedPage(126);
    const a = docToYDoc(blocksToDoc(rows));
    const b = fork(a);
    sync(a, b);
    expect(ids(b)).toHaveLength(126);
    expect(docToBlocks(yDocToDoc(b))).toStrictEqual(buildMixedPageExpected(126));
  });

  it("two documents built independently from the same rows DUPLICATE the page when merged (the reason for the session epoch)", () => {
    const rows = sample(5);
    const a = ydocOf(rows);
    const b = ydocOf(rows);
    sync(a, b);
    // Every block twice, with the same ids: Yjs treats the two builds as unrelated inserts.
    expect(ids(a)).toHaveLength(10);
    expect(ids(a)).toStrictEqual(ids(b));
    expect(new Set(ids(a)).size).toBe(5);
  });

  it("a server operation sequence on A with typing on B converges, stays valid and keeps ids unique", () => {
    // A small deterministic generator, so a failure can be replayed.
    let seed = 20261214;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const a = ydocOf(sample(8));
    const b = fork(a);
    let counter = 0;
    for (let step = 0; step < 120; step++) {
      const list = ids(a).filter((id): id is string => id !== null);
      const pick = (): string => list[next(list.length)] ?? "none";
      switch (next(6)) {
        case 0:
          applyServerOp(a, { op: "insert", index: next(list.length + 2) - 1, block: para(`n${counter++}`, `new ${step}`) }, "server");
          break;
        case 1:
          if (list.length > 1) applyServerOp(a, { op: "delete", blockId: pick() }, "server");
          break;
        case 2: {
          const id = pick();
          applyServerOp(a, { op: "replace", blockId: id, block: para(id, `rep ${step}`) }, "server");
          break;
        }
        case 3:
          applyServerOp(a, { op: "move", blockId: pick(), toIndex: next(list.length + 2) - 1 }, "server");
          break;
        default: {
          const target = ids(b).filter((id): id is string => id !== null);
          const id = target[next(target.length)];
          if (id !== undefined && findTopLevelIndex(b, id) >= 0 && fragmentOf(b).get(findTopLevelIndex(b, id)).length > 0) typeInto(b, id, 0, "t");
        }
      }
      if (step % 7 === 0) sync(a, b);
      assertHealthy(a);
    }
    sync(a, b);
    assertConverged(a, b);
  });
});

// ─── Fix round 1 ─────────────────────────────────────────────────────────────

describe("applyServerOp: an exception from an update listener is the listener's, not a rejected op", () => {
  const ops: { name: string; op: ServerOp; check: (ydoc: Y.Doc) => void }[] = [
    { name: "insert", op: { op: "insert", index: 1, block: para("n", "new") }, check: (d) => expect(ids(d)).toStrictEqual(["p0", "n", "p1", "p2"]) },
    { name: "replace", op: { op: "replace", blockId: "p1", block: para("p1", "other") }, check: (d) => expect(textOf(d, "p1")).toBe("other") },
    { name: "delete", op: { op: "delete", blockId: "p1" }, check: (d) => expect(ids(d)).toStrictEqual(["p0", "p2"]) },
    { name: "move", op: { op: "move", blockId: "p0", toIndex: 2 }, check: (d) => expect(ids(d)).toStrictEqual(["p1", "p2", "p0"]) },
    { name: "replaceAll", op: { op: "replaceAll", blocks: [para("x", "x")] }, check: (d) => expect(ids(d)).toStrictEqual(["x"]) },
  ];
  for (const { name, op, check } of ops) {
    it(`${name}: the change is in the document and the listener's error reaches the caller`, () => {
      const ydoc = ydocOf(sample(3));
      ydoc.on("update", () => {
        throw new Error("listener boom");
      });
      let result: unknown = "not returned";
      expect(() => {
        result = applyServerOp(ydoc, op, "o");
      }).toThrow("listener boom");
      expect(result).toBe("not returned");
      check(ydoc);
    });
  }

  it("a rejected op is still a result, not a throw", () => {
    const ydoc = ydocOf(sample(2));
    ydoc.on("update", () => {
      throw new Error("listener boom");
    });
    expect(applyServerOp(ydoc, { op: "delete", blockId: "nope" }, "o")).toStrictEqual({ ok: false, reason: "not_found" });
  });
});

describe("the empty-page placeholder is the one convert.ts knows", () => {
  function idlessParagraph(attrs: Record<string, unknown>): Y.Doc {
    return docToYDoc({ type: "doc", content: [{ type: "paragraph", attrs: { blockId: null, ...attrs } }] });
  }

  it("a paragraph with no id but dir rtl is not the placeholder: insert keeps it and docToBlocks refuses it", () => {
    const ydoc = idlessParagraph({ dir: "rtl" });
    expect(() => docToBlocks(yDocToDoc(ydoc))).toThrow();
    expect(applyServerOp(ydoc, { op: "insert", index: 0, block: para("a", "A") }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["a", null]);
  });

  it("a paragraph with no id but props is not the placeholder: replaceAll [] rebuilds the page", () => {
    const ydoc = idlessParagraph({ dir: "auto", props: { x: 1 } });
    const seen = capture(ydoc);
    expect(applyServerOp(ydoc, { op: "replaceAll", blocks: [] }, "o")).toStrictEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(docToBlocks(yDocToDoc(ydoc))).toStrictEqual([]);
  });

  it("the plain placeholder (dir auto, no props) is still replaced by an insert", () => {
    const ydoc = idlessParagraph({ dir: "auto" });
    applyServerOp(ydoc, { op: "insert", index: 0, block: para("a", "A") }, "o");
    expect(ids(ydoc)).toStrictEqual(["a"]);
  });
});

describe("applyServerOp inside an open transaction", () => {
  it("joins it: the outer origin applies and one update is emitted", () => {
    const ydoc = ydocOf(sample(3));
    const seen = capture(ydoc);
    ydoc.transact(() => {
      expect(applyServerOp(ydoc, { op: "insert", index: 0, block: para("n", "n") }, "inner")).toStrictEqual({ ok: true });
    }, "outer");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.origin).toBe("outer");
    expect(ids(ydoc)).toStrictEqual(["n", "p0", "p1", "p2"]);
  });
});

describe("repairTopLevelIds", () => {
  function counter(prefix = "gen"): () => string {
    let n = 0;
    return () => `${prefix}-${n++}`;
  }

  /** A deletes the last block (leaving the placeholder) while B inserts one: both end with [placeholder, block]. */
  function mergedPlaceholder(): { a: Y.Doc; b: Y.Doc } {
    const a = ydocOf([para("x", "x")]);
    const b = fork(a);
    applyServerOp(a, { op: "delete", blockId: "x" }, "server");
    applyServerOp(b, { op: "insert", index: 1, block: para("y", "from B") }, "server");
    sync(a, b);
    return { a, b };
  }

  it("without the repair, a page holding a placeholder next to a block cannot be written (pinned)", () => {
    const { a, b } = mergedPlaceholder();
    expect(yDocToDoc(a)).toStrictEqual(yDocToDoc(b));
    expect(ids(a)).toHaveLength(2);
    expect(ids(a)).toContain(null);
    expect(() => docToBlocks(yDocToDoc(a))).toThrow();
  });

  it("gives the id-less node an id; after the exchange both documents convert and are equal", () => {
    const { a, b } = mergedPlaceholder();
    expect(repairTopLevelIds(a, counter(), "repair")).toStrictEqual({ assigned: 1, deduped: 0 });
    sync(a, b);
    assertConverged(a, b);
    expect(docToBlocks(yDocToDoc(a))).toHaveLength(2);
    expect(ids(a)).toContain("y");
  });

  it("an insert beside a placeholder someone typed into: the typed paragraph gets an id and keeps its text", () => {
    const ydoc = docToYDoc(blocksToDoc([]));
    const placeholder = fragmentOf(ydoc).get(0);
    if (!(placeholder instanceof Y.XmlElement)) throw new Error("no placeholder");
    ydoc.transact(() => placeholder.insert(0, [new Y.XmlText("typed")]), "typing");
    expect(applyServerOp(ydoc, { op: "insert", index: 0, block: para("a", "A") }, "o")).toStrictEqual({ ok: true });
    expect(ids(ydoc)).toStrictEqual(["a", null]);
    expect(repairTopLevelIds(ydoc, counter(), "repair")).toStrictEqual({ assigned: 1, deduped: 0 });
    assertHealthy(ydoc);
    const blocks = docToBlocks(yDocToDoc(ydoc));
    expect(blocks.map((b) => b.id)).toStrictEqual(["a", "gen-0"]);
    expect(JSON.stringify(blocks[1]?.content)).toContain("typed");
  });

  it("an empty paragraph without an id becomes an ordinary empty block; nothing is deleted", () => {
    const ydoc = ydocOf(sample(2));
    ydoc.transact(() => fragmentOf(ydoc).push([new Y.XmlElement("paragraph")]), "typing");
    expect(repairTopLevelIds(ydoc, counter(), "repair")).toStrictEqual({ assigned: 1, deduped: 0 });
    expect(ids(ydoc)).toStrictEqual(["p0", "p1", "gen-0"]);
    assertHealthy(ydoc);
  });

  it("after two concurrent moves of one block the id occurs twice; the repair keeps the first and renames the later one", () => {
    const a = ydocOf(sample(5));
    const b = fork(a);
    applyServerOp(a, { op: "move", blockId: "p1", toIndex: 4 }, "server");
    applyServerOp(b, { op: "move", blockId: "p1", toIndex: 0 }, "server");
    sync(a, b);
    expect(ids(a).filter((id) => id === "p1")).toHaveLength(2);
    expect(() => assertHealthy(a)).toThrow();
    const before = ids(a);
    const firstAt = before.indexOf("p1");
    expect(repairTopLevelIds(a, counter(), "repair")).toStrictEqual({ assigned: 0, deduped: 1 });
    sync(a, b);
    assertConverged(a, b);
    const after = ids(a);
    expect(after[firstAt]).toBe("p1");
    expect(after.filter((id) => id === "p1")).toHaveLength(1);
    // The two copies both stay: four others and the block twice.
    expect(after).toHaveLength(6);
  });

  it("is idempotent: the second call returns zeros and emits nothing", () => {
    const { a } = mergedPlaceholder();
    repairTopLevelIds(a, counter(), "repair");
    const seen = capture(a);
    expect(repairTopLevelIds(a, counter(), "repair")).toStrictEqual({ assigned: 0, deduped: 0 });
    expect(seen).toHaveLength(0);
  });

  it("leaves an unseeded document, the placeholder and a clean page alone", () => {
    const fresh: [string, Y.Doc][] = [
      ["unseeded", new Y.Doc()],
      ["placeholder", docToYDoc(blocksToDoc([]))],
      ["clean", ydocOf(sample(3))],
    ];
    for (const [, ydoc] of fresh) {
      const seen = capture(ydoc);
      let called = 0;
      expect(
        repairTopLevelIds(
          ydoc,
          () => {
            called++;
            return "never";
          },
          "repair",
        ),
      ).toStrictEqual({ assigned: 0, deduped: 0 });
      expect(seen).toHaveLength(0);
      expect(called).toBe(0);
    }
  });

  it("runs in one transaction with the given origin, writes only blockId, and leaves the other Y objects alone", () => {
    const rows = buildMixedPageExpected(126);
    const ydoc = docToYDoc(blocksToDoc(rows));
    const stray = new Y.XmlElement("paragraph");
    ydoc.transact(() => fragmentOf(ydoc).insert(50, [stray]), "typing");
    const dup = fragmentOf(ydoc).get(10);
    if (!(dup instanceof Y.XmlElement)) throw new Error("no element");
    const clone = dup.clone();
    ydoc.transact(() => fragmentOf(ydoc).insert(100, [clone]), "typing");
    const before = fragmentOf(ydoc).toArray();
    const origin = { repair: true };
    const seen = capture(ydoc);
    expect(repairTopLevelIds(ydoc, counter(), origin)).toStrictEqual({ assigned: 1, deduped: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.origin).toBe(origin);
    expect((seen[0] as Captured).update.byteLength).toBeLessThan(4096);
    const after = fragmentOf(ydoc).toArray();
    expect(after).toHaveLength(before.length);
    after.forEach((el, i) => expect(el).toBe(before[i]));
    assertHealthy(ydoc);
  });

  it("typing into the id-less node while the other side repairs: the text is there and the node has one id", () => {
    const doc: PageDocJSON = {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { blockId: null, dir: "auto" }, content: [{ type: "text", text: "abc" }] },
        { type: "paragraph", attrs: { blockId: "a", dir: "auto" }, content: [{ type: "text", text: "A" }] },
      ],
    };
    const a = docToYDoc(doc);
    const b = fork(a);
    expect(repairTopLevelIds(a, counter(), "repair")).toStrictEqual({ assigned: 1, deduped: 0 });
    const idless = fragmentOf(b).get(0);
    if (!(idless instanceof Y.XmlElement)) throw new Error("no element");
    const text = idless.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("no text");
    b.transact(() => text.insert(1, "ZZ"), "typing");
    sync(a, b);
    assertConverged(a, b);
    expect(ids(a)).toStrictEqual(["gen-0", "a"]);
    expect(textOf(a, "gen-0")).toBe("aZZbc");
  });

  it("both documents repairing at once with different ids converge to one id per node, and still convert", () => {
    const { a, b } = mergedPlaceholder();
    expect(repairTopLevelIds(a, counter("fromA"), "repair")).toStrictEqual({ assigned: 1, deduped: 0 });
    expect(repairTopLevelIds(b, counter("fromB"), "repair")).toStrictEqual({ assigned: 1, deduped: 0 });
    sync(a, b);
    assertConverged(a, b);
    const list = ids(a);
    expect(list).toHaveLength(2);
    expect(list.filter((id) => id !== "y")).toHaveLength(1);
    expect(docToBlocks(yDocToDoc(a))).toHaveLength(2);
  });

  it("a generated id that is already on the page is not used", () => {
    const ydoc = ydocOf(sample(2));
    ydoc.transact(() => fragmentOf(ydoc).push([new Y.XmlElement("paragraph")]), "typing");
    const offered = ["p0", "p1", "fresh"];
    expect(repairTopLevelIds(ydoc, () => offered.shift() ?? "none", "repair")).toStrictEqual({ assigned: 1, deduped: 0 });
    expect(ids(ydoc)).toStrictEqual(["p0", "p1", "fresh"]);
  });
});
