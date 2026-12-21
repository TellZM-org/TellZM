/**
 * `normalizeBlock` never returns content the page schema rejects (Task 10 fix round 1, finding 3).
 *
 * Marks, nodes and attributes the schema does not have are dropped or replaced
 * by their text, and the block is reported as unrecognised; what the schema has
 * is left exactly as before.
 */
import type { ContentMatch, Node as PmNode, NodeType } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  NODE_NAME,
  Y_FRAGMENT,
  blockMentions,
  blockToNode,
  blocksToDoc,
  docToBlocks,
  docToYDoc,
  inspectBlock,
  inspectForReading,
  isCanonical,
  nodeNameFor,
  nodeToBlock,
  normalizeBlock,
  pageDocSchema,
  TEXT_BLOCK_TYPES,
  ISLAND_BLOCK_TYPES,
  yDocToDoc,
} from "../index.js";
import type { CanonicalBlock, DocNode, StoredBlock } from "../index.js";
import { allFixtures } from "./fixtures.js";

/** Every text character of a node tree, in document order (no separators). */
function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node !== "object" || node === null) return "";
  const n = node as DocNode;
  if (n.type === "text") return typeof n.text === "string" ? n.text : "";
  return Array.isArray(n.content) ? n.content.map(textOf).join("") : "";
}

/**
 * Asserts the output keeps every string text of the input, in order. A text node
 * without string text may become nothing or its JSON as literal text (the
 * normaliser's rule for unrecognised content), so it matches anything.
 */
function expectTextKept(out: unknown, input: unknown, context = ""): void {
  const pattern = (node: unknown): string => {
    if (Array.isArray(node)) return node.map(pattern).join("");
    if (typeof node !== "object" || node === null) return "";
    const n = node as DocNode;
    if (n.type === "text") return typeof n.text === "string" ? n.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "[\\s\\S]*";
    return Array.isArray(n.content) ? n.content.map(pattern).join("") : "";
  };
  expect(textOf(out), context).toMatch(new RegExp(`^${pattern(input)}$`));
}

/** Throws unless the block's content is a node the schema accepts, and the whole round trip runs. */
function assertStorable(block: CanonicalBlock): void {
  pageDocSchema.nodeFromJSON(blockToNode(block)).check();
  const doc = blocksToDoc([block]);
  pageDocSchema.nodeFromJSON(doc).check();
  docToBlocks(yDocToDoc(docToYDoc(doc)));
}

/**
 * Throws unless `block` is a fixed point of both round trips a row goes through:
 * the node conversion, and rows → live (Yjs) document → rows.
 */
function assertRoundTrip(block: CanonicalBlock, context = ""): void {
  const strip = (b: { type: string; content: unknown; props: unknown; direction: string }) => ({
    type: b.type,
    content: b.content,
    props: b.props,
    direction: b.direction,
  });
  const viaNode = nodeToBlock(blockToNode(block));
  expect(strip(viaNode), `${context} node round trip`).toEqual(strip(block));
  const viaLive = docToBlocks(yDocToDoc(docToYDoc(blocksToDoc([block]))))[0];
  expect(viaLive && strip(viaLive), `${context} live round trip`).toEqual(strip(block));
}

/**
 * The three conditions of fix round 4 for one stored row, with `fitted = normalizeBlock(raw)`:
 * 1. the node conversion writes `fitted` back as it is;
 * 2. rows → live (Yjs) document → rows writes `fitted` back as it is;
 * 3. normalising `fitted` again changes nothing, and `fitted` is canonical.
 */
function assertFixedPoint(raw: StoredBlock, context = ""): { block: CanonicalBlock; unrecognised: boolean } {
  let out: { block: CanonicalBlock; unrecognised: boolean };
  try {
    out = inspectBlock(raw);
  } catch (err) {
    throw new Error(`${context}: normalising threw: ${(err as Error).message}`);
  }
  const fitted = out.block;
  try {
    assertRoundTrip(fitted, context);
  } catch (err) {
    throw new Error(`${context}: ${(err as Error).message}\n  raw ${JSON.stringify(raw.content)} ${JSON.stringify(raw.props)}\n  fitted ${JSON.stringify(fitted.content)} ${JSON.stringify(fitted.props)}`);
  }
  const again = normalizeBlock(fitted);
  expect({ type: again.type, content: again.content, props: again.props, direction: again.direction }, `${context} second pass`).toEqual({
    type: fitted.type,
    content: fitted.content,
    props: fitted.props,
    direction: fitted.direction,
  });
  expect(isCanonical(fitted), `${context} canonical`).toBe(true);
  return out;
}

const row = (content: unknown, type = "paragraph", props: Record<string, unknown> = {}): StoredBlock => ({
  id: "b1",
  type,
  content,
  props,
  direction: "auto",
});

describe("normalizeBlock: content the schema does not have", () => {
  it("the reviewer's probe: unknown marks and an unknown inline node are dropped, text kept, flagged, storable", () => {
    const raw = row({
      type: "paragraph",
      content: [
        { type: "text", text: "hi ", marks: [{ type: "highlight" }, { type: "bold" }] },
        { type: "text", text: "there", marks: [{ type: "bogus", attrs: { x: 1 } }] },
        { type: "weirdInline", attrs: { a: 1 }, content: [{ type: "text", text: "!" }] },
      ],
    });
    const { block, unrecognised, schemaOnly } = inspectBlock(raw);
    expect(unrecognised).toBe(true);
    expect(schemaOnly).toBe(true); // only fitted to the schema: nothing kept as literal JSON
    expect(inspectBlock(row({ text: "x", extra: 1 }))).toMatchObject({ unrecognised: true, schemaOnly: false });
    expect(block.content).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "hi ", marks: [{ type: "bold" }] },
        // "there" lost its mark and "!" its node: one run, as the document round trip keeps it (fix round 2)
        { type: "text", text: "there!" },
      ],
    });
    assertStorable(block);
  });

  it("an unknown inline node with no text is dropped", () => {
    const { block, unrecognised } = inspectBlock(row({ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "gadget", attrs: { id: 1 } }] }));
    expect(unrecognised).toBe(true);
    expect(block.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "a" }] });
    assertStorable(block);
  });

  it("an unknown block node inside a block's content becomes a paragraph of its text", () => {
    const raw = row(
      {
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "one" }] },
          { type: "aside", content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }] },
        ],
      },
      "quote",
    );
    const { block, unrecognised } = inspectBlock(raw);
    expect(unrecognised).toBe(true);
    expect(block.content).toEqual({
      type: "blockquote",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "one" }] },
        { type: "paragraph", content: [{ type: "text", text: "two" }] },
      ],
    });
    assertStorable(block);
  });

  it("attributes the schema does not define are dropped, on nodes and on marks", () => {
    const heading = inspectBlock(row({ type: "heading", attrs: { level: 3, colour: "red" }, content: [{ type: "text", text: "T" }] }, "heading"));
    expect(heading.unrecognised).toBe(true);
    expect(heading.block.content).toEqual({ type: "heading", content: [{ type: "text", text: "T" }] });
    expect(heading.block.props).toEqual({ level: 3 });
    assertStorable(heading.block);

    const link = inspectBlock(
      row({ type: "paragraph", content: [{ type: "text", text: "go", marks: [{ type: "link", attrs: { href: "https://x", target: "_blank" } }] }] }),
    );
    expect(link.unrecognised).toBe(true);
    expect(link.block.content).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "go", marks: [{ type: "link", attrs: { href: "https://x" } }] }],
    });
    assertStorable(link.block);
  });

  it("an unknown mark or node inside a code block is reported (the code's text is kept)", () => {
    const { block, unrecognised } = inspectBlock(
      row(
        { type: "codeBlock", attrs: { language: "js" }, content: [{ type: "text", text: "x()", marks: [{ type: "bogus" }] }] },
        "codeBlock",
        { language: "js" },
      ),
    );
    expect(unrecognised).toBe(true);
    expect(textOf(block.content)).toBe("x()");
    assertStorable(block);
  });

  it("a known node in a place the schema does not allow it is made storable and reported", () => {
    const { block, unrecognised } = inspectBlock(
      row({ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "paragraph", content: [{ type: "text", text: "b" }] }] }),
    );
    expect(unrecognised).toBe(true);
    expect(textOf(block.content)).toBe("ab");
    assertStorable(block);
  });

  it("a mention an older writer stored becomes the schema's mention, reported; the readers still see the stored one", () => {
    const raw = row({
      type: "paragraph",
      content: [
        { type: "text", text: "see " },
        { type: "pageMention", attrs: { pageId: "p1", label: "Plan" } },
        { type: "mention", attrs: { entityType: "task", entityId: "t1" } },
        { type: "pageMention", attrs: {} },
      ],
    });
    const { block, unrecognised } = inspectBlock(raw);
    expect(unrecognised).toBe(true);
    expect(block.content).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "see " },
        { type: "mention", attrs: { kind: "page", id: "p1", label: "Plan" } },
        { type: "mention", attrs: { kind: "task", id: "t1", label: null } },
      ],
    });
    assertStorable(block);
    expect(blockMentions(raw)).toEqual([
      { kind: "page", id: "p1" },
      { kind: "task", id: "t1" },
    ]);
  });

  it("fitted content is a fixed point of the round trips: runs left next to each other by a dropped mark are merged", () => {
    const out = inspectBlock(
      row({ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "text", text: "b", marks: [{ type: "highlight" }] }] }),
    );
    expect(out.unrecognised).toBe(true);
    expect(out.block.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "ab" }] });
    assertRoundTrip(out.block);
  });

  it("fitted content is a fixed point of the round trips: a known node in the wrong place", () => {
    const out = inspectBlock(
      row({ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "paragraph", content: [{ type: "text", text: "b" }] }] }),
    );
    expect(out.unrecognised).toBe(true);
    expect(textOf(out.block.content)).toBe("ab");
    assertRoundTrip(out.block);
  });

  it("text directly under an unknown block node is kept (it was dropped before any fitting)", () => {
    const out = inspectBlock(
      row(
        {
          type: "toggle",
          content: [
            { type: "toggleSummary", content: [{ type: "text", text: "s" }] },
            { type: "zz", content: [{ type: "text", text: "q", marks: [{ type: "bold" }] }] },
            { type: "toggleBody", content: [{ type: "paragraph", content: [{ type: "text", text: "b" }] }] },
          ],
        },
        "toggle",
      ),
    );
    expect(out.unrecognised).toBe(true);
    expect(textOf(out.block.content)).toBe("sqb");
    assertStorable(out.block);
    assertRoundTrip(out.block);
  });

  it("every fixture's canonical form is storable and unchanged by a second pass", () => {
    for (const fixture of allFixtures) {
      const once = normalizeBlock(fixture.raw);
      if (TEXT_BLOCK_TYPES.has(once.type) && !ISLAND_BLOCK_TYPES.has(once.type)) assertStorable(once);
      expect(inspectBlock(once)).toEqual({ block: once, unrecognised: false, schemaOnly: false, unmarkedStyles: [] });
    }
  });
});

// ─── Fitted content is a fixed point for any stored row (fix round 3) ────────

describe("normalizeBlock: fitted content is a fixed point for any stored row", () => {
  const linked = (marks: unknown[]) => row({ type: "paragraph", content: [{ type: "text", text: "x" }, { type: "text", text: "y", marks }] });
  const REFUSED: ReadonlyArray<[string, unknown]> = [
    ["schemeless", { type: "link", attrs: { href: "example.com" } }],
    ["www", { type: "link", attrs: { href: "www.example.com" } }],
    ["ftp", { type: "link", attrs: { href: "ftp://h/f" } }],
    ["script", { type: "link", attrs: { href: "javascript:alert(1)" } }],
    ["empty", { type: "link", attrs: { href: "" } }],
    ["null", { type: "link", attrs: { href: null } }],
    ["not a string", { type: "link", attrs: { href: 5 } }],
    ["empty attrs", { type: "link", attrs: {} }],
    ["no attrs", { type: "link" }],
  ];
  const ACCEPTED = ["https://e.example/a", "http://e.example", "mailto:a@b.example", "tel:+1", "/docs", "./a", "../b", "#top"];

  it.each(REFUSED)("a link the converter refuses (%s) is dropped with its text kept, and flagged; the raw row is not canonical", (_name, mark) => {
    const raw = linked([mark, { type: "bold" }]);
    const out = inspectBlock(raw);
    expect(out.unrecognised).toBe(true);
    expect(isCanonical(raw)).toBe(false);
    expect(out.block.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "x" }, { type: "text", text: "y", marks: [{ type: "bold" }] }] });
    assertRoundTrip(out.block);
  });

  it.each(ACCEPTED)("a link the converter keeps (%s) is kept as it is, not flagged", (href) => {
    const raw = linked([{ type: "link", attrs: { href } }]);
    const out = inspectBlock(raw);
    expect(out.unrecognised).toBe(false);
    expect(isCanonical(raw)).toBe(true);
    expect(JSON.stringify(out.block.content)).toContain(JSON.stringify(href));
    assertRoundTrip(out.block);
  });

  it("the fitter and the converter keep exactly the same links (one predicate)", () => {
    for (const href of [...ACCEPTED, "example.com", "ftp://x", "", " https://x", "HTTPS://X", "//evil.example", "/\\evil", "mailto:", "javascript:x"]) {
      const block: CanonicalBlock = { id: "b1", type: "paragraph", props: {}, direction: "auto", content: { type: "paragraph", content: [{ type: "text", text: "t", marks: [{ type: "link", attrs: { href } }] }] } };
      const fitterKeeps = JSON.stringify(normalizeBlock(block).content).includes('"link"');
      const converterKeeps = JSON.stringify(nodeToBlock(blockToNode(block)).content).includes('"link"');
      expect(fitterKeeps, href).toBe(converterKeeps);
    }
  });

  it("an empty unknown node inside a quote is fitted to the form the converter writes, flagged", () => {
    for (const inner of [{ type: "zz" }, { type: "zz", content: [] }, { type: "text" }, { type: "text", text: null }, { type: "text", text: "" }]) {
      const out = inspectBlock(row({ type: "blockquote", content: [inner] }, "quote"));
      expect(out.unrecognised, JSON.stringify(inner)).toBe(true);
      expect(out.block.content, JSON.stringify(inner)).toEqual({ type: "blockquote", content: [{ type: "paragraph" }] });
      assertRoundTrip(out.block, JSON.stringify(inner));
    }
  });

  it("an empty unknown node, or a text without text, inside every block container of every base is a fixed point, flagged", () => {
    const bases = allFixtures.map((f) => normalizeBlock(f.raw)).filter((b) => TEXT_BLOCK_TYPES.has(b.type) && !ISLAND_BLOCK_TYPES.has(b.type));
    let containers = 0;
    for (const base of bases) {
      const count = nodesOf(base.content as DocNode).length;
      for (let at = 0; at < count; at++) {
        for (const inner of [{ type: "zz" }, { type: "zz", content: [] }, { type: "text" }, { type: "text", text: null }, { type: "text", text: { a: "b" } }]) {
          // Next to what the container holds, and as all it holds (then the schema's filler is needed).
          for (const alone of [false, true]) {
            const copy = JSON.parse(JSON.stringify(base.content)) as DocNode;
            const target = nodesOf(copy)[at] as DocNode;
            const type = pageDocSchema.nodes[target.type];
            if (!type || type.inlineContent || type.isLeaf || target.type === "text") continue;
            if (inner.type === "zz" && !alone) containers++;
            target.content = alone ? [inner as DocNode] : [...(Array.isArray(target.content) ? target.content : []), inner as DocNode];
            const context = `${base.type} ${target.type} ${alone ? "alone" : "appended"} ${JSON.stringify(inner)}`;
            const out = inspectBlock({ ...base, content: copy });
            expect(out.unrecognised, context).toBe(true);
            expectTextKept(out.block.content, copy, context);
            assertRoundTrip(out.block, context);
          }
        }
      }
    }
    expect(containers).toBeGreaterThan(10);
  });

  it("a text without string text inside inline content becomes its JSON as literal text, flagged (the normaliser's rule)", () => {
    for (const inner of [{ type: "text" }, { type: "text", text: null }, { type: "text", text: { a: "b" } }]) {
      const out = inspectBlock(row({ type: "paragraph", content: [{ type: "text", text: "a" }, inner, { type: "text", text: "b" }] }));
      expect(out.unrecognised, JSON.stringify(inner)).toBe(true);
      expect(out.block.content).toEqual({ type: "paragraph", content: [{ type: "text", text: `a${JSON.stringify(inner)}b` }] });
      assertRoundTrip(out.block);
    }
  });

  it("a number as a text's text: inline it reads as its digits (a scalar, as before); where a block belongs it is dropped, flagged", () => {
    const inline = inspectBlock(row({ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "text", text: 5 }] }));
    expect(inline.unrecognised).toBe(false);
    expect(inline.block.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "a5" }] });
    assertRoundTrip(inline.block);
    const block = inspectBlock(row({ type: "blockquote", content: [{ type: "text", text: 5 }] }, "quote"));
    expect(block.unrecognised).toBe(true);
    expect(block.block.content).toEqual({ type: "blockquote", content: [{ type: "paragraph" }] });
    assertRoundTrip(block.block);
  });

  it("known marks on a hard break or a mention are removed without a flag", () => {
    const bold = [{ type: "bold" }];
    const out = inspectBlock(
      row({
        type: "paragraph",
        content: [
          { type: "text", text: "a", marks: bold },
          { type: "hardBreak", marks: bold },
          { type: "mention", attrs: { kind: "page", id: "p", label: "L" }, marks: [{ type: "italic" }, { type: "bold" }] },
          { type: "text", text: "b", marks: bold },
        ],
      }),
    );
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "a", marks: bold },
        { type: "hardBreak" },
        { type: "mention", attrs: { kind: "page", id: "p", label: "L" } },
        { type: "text", text: "b", marks: bold },
      ],
    });
    assertRoundTrip(out.block);
  });

  it("an older writer's pageMention with marks becomes the schema's mention without them (flagged for the shape)", () => {
    const out = inspectBlock(row({ type: "paragraph", content: [{ type: "pageMention", attrs: { pageId: "p", label: "L" }, marks: [{ type: "bold" }] }] }));
    expect(out.unrecognised).toBe(true);
    expect(out.block.content).toEqual({ type: "paragraph", content: [{ type: "mention", attrs: { kind: "page", id: "p", label: "L" } }] });
    assertRoundTrip(out.block);
  });
});

// ─── The fixed point holds by construction (fix round 4) ─────────────────────
//
// The last step of fitting is the converter's own write form, so whatever the
// fitter keeps is spelled the way a projection spells it. These tests take
// their cases from the schema, not from a list of shapes.

describe("normalizeBlock: spellings of known content (fix round 4)", () => {
  const t = (text: string): DocNode => ({ type: "text", text });
  const P = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
  const Q = (...content: unknown[]) => ({ type: "blockquote", content });
  const cell = (attrs?: Record<string, unknown>) => ({ type: "tableCell", ...(attrs ? { attrs } : {}), content: [P(t("c"))] });
  const table = (attrs?: Record<string, unknown>) => ({ type: "table", content: [{ type: "tableRow", content: [cell(attrs)] }] });
  const ordered = (attrs?: Record<string, unknown>) => ({ type: "orderedList", ...(attrs ? { attrs } : {}), content: [{ type: "listItem", content: [P(t("i"))] }] });
  const inBullet = (inner: unknown) => ({ type: "bulletList", content: [{ type: "listItem", content: [P(t("a")), inner] }] });
  const mention = (attrs?: Record<string, unknown>) => ({ type: "mention", ...(attrs ? { attrs } : {}) });
  const tasks = (attrs?: Record<string, unknown>) => ({ type: "taskList", content: [{ type: "taskItem", ...(attrs ? { attrs } : {}), content: [P(t("i"))] }] });

  /** [name, block type, stored content, the content the round trips write]. */
  const SPELLINGS: ReadonlyArray<[string, string, unknown, unknown]> = [
    ["a table cell with every attribute at its default (Tiptap's getJSON)", "table", table({ colspan: 1, rowspan: 1, colwidth: null }), table()],
    ["a table cell with colwidth null", "table", table({ colwidth: null }), table()],
    ["an ordered list with start 1", "numberedListItem", ordered({ start: 1 }), ordered()],
    ["an ordered list with start 1 and type null", "numberedListItem", ordered({ start: 1, type: null }), ordered()],
    ["an ordered list with start 1 nested in a bullet list item", "bulletListItem", inBullet(ordered({ start: 1 })), inBullet(ordered())],
    ["a nested paragraph with dir auto", "quote", Q({ ...P(t("q")), attrs: { dir: "auto" } }), Q(P(t("q")))],
    ["a nested paragraph with every editor attribute at its default", "quote", Q({ ...P(t("q")), attrs: { blockId: null, dir: "auto", props: null } }), Q(P(t("q")))],
    ["a nested paragraph with dir rtl", "quote", Q({ ...P(t("q")), attrs: { dir: "rtl" } }), Q(P(t("q")))],
    ["a nested paragraph with props", "quote", Q({ ...P(t("q")), attrs: { props: { a: 1 } } }), Q(P(t("q")))],
    ["a nested paragraph with a block id", "quote", Q({ ...P(t("q")), attrs: { blockId: "b_x" } }), Q(P(t("q")))],
    ["a top-level node with props null", "quote", { ...Q(P(t("q"))), attrs: { props: null } }, Q(P(t("q")))],
    ["a top-level node with every editor attribute", "quote", { ...Q(P(t("q"))), attrs: { blockId: "x", dir: "auto", props: null } }, Q(P(t("q")))],
    ["a nested callout with no attrs", "quote", Q({ type: "callout", content: [P(t("c"))] }), Q({ type: "callout", attrs: { icon: "💡", color: "blue" }, content: [P(t("c"))] })],
    ["a nested code block with no attrs", "quote", Q({ type: "codeBlock", content: [t("x")] }), Q({ type: "codeBlock", attrs: { language: null }, content: [t("x")] })],
    ["a nested task item with no checked", "quote", Q(tasks()), Q(tasks({ checked: false }))],
    ["a nested heading with no level", "quote", Q({ type: "heading", content: [t("h")] }), Q({ type: "heading", attrs: { level: 1 }, content: [t("h")] })],
    ["a nested image with no attrs", "quote", Q({ type: "image" }), Q({ type: "image", attrs: { url: "", alt: "", width: null } })],
    ["a nested equation with no attrs", "quote", Q({ type: "equation" }), Q({ type: "equation", attrs: { expression: "" } })],
    ["a mention without a kind", "paragraph", P(t("a"), mention({ id: "u1", label: "U" })), P(t("a"), mention({ kind: "user", id: "u1", label: "U" }))],
    ["a mention with no attrs", "paragraph", P(t("a"), mention()), P(t("a"), mention({ kind: "user", id: null, label: null }))],
  ];

  it.each(SPELLINGS)("%s is written in the converter's spelling, not flagged, and the raw row is not canonical", (_name, type, content, written) => {
    const raw = row(content, type);
    const out = assertFixedPoint(raw);
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual(written);
    expect(out.block.props).toEqual({});
    // So a real edit of the row saves the original to PageBlockLegacy and the conversion rewrites it.
    expect(isCanonical(raw)).toBe(false);
    // What the fitter returns is what the converter writes for the document the row is read as.
    expect(nodeToBlock(blockToNode(out.block)).content).toEqual(written);
  });

  it("the written spelling itself is canonical and stays as it is", () => {
    for (const [name, type, , written] of SPELLINGS) {
      const raw = row(written, type);
      expect(isCanonical(raw), name).toBe(true);
      expect(inspectBlock(raw), name).toEqual({ block: raw, unrecognised: false, schemaOnly: false, unmarkedStyles: [] });
    }
  });

  it("a `props` attribute on a stored top-level node is read as the document reads it: the row's props when the row has none of its own", () => {
    const stored = { ...Q(P(t("q"))), attrs: { props: { variant: "info" } } };
    const alone = assertFixedPoint(row(stored, "quote"));
    expect(alone.unrecognised).toBe(false);
    expect(alone.block).toMatchObject({ content: Q(P(t("q"))), props: { variant: "info" } });
    // The row's own props win, as they do when the row becomes a document node.
    const both = assertFixedPoint(row(stored, "quote", { variant: "warn" }));
    expect(both.block).toMatchObject({ content: Q(P(t("q"))), props: { variant: "warn" } });
  });

  it("a nested island whose blockType is not an island type is refused by the converter: it is dropped and reported, and the row still converts", () => {
    for (const attrs of [undefined, {}, { blockType: "" }, { blockType: null }, { blockType: "paragraph", content: { a: 1 }, props: {} }, { blockType: 5 }]) {
      const island = attrs === undefined ? { type: "island" } : { type: "island", attrs };
      const out = assertFixedPoint(row(Q(P(t("kept")), island), "quote"), JSON.stringify(island));
      expect(out.unrecognised, JSON.stringify(island)).toBe(true);
      expect(out.block.content).toEqual(Q(P(t("kept"))));
      // Alone in its container, the schema's filler takes its place.
      const alone = assertFixedPoint(row(Q(island), "quote"), JSON.stringify(island));
      expect(alone.unrecognised).toBe(true);
      expect(alone.block.content).toEqual(Q({ type: "paragraph" }));
    }
    // A nested island with an island type keeps its attributes, its own block id and direction included.
    const kept = { type: "island", attrs: { blockId: "x", dir: "rtl", blockType: "embed", content: { a: 1 }, props: null } };
    const ok = assertFixedPoint(row(Q(kept), "quote"));
    expect(ok.unrecognised).toBe(false);
    expect(ok.block.content).toEqual(Q({ type: "island", attrs: { blockId: "x", dir: "rtl", blockType: "embed", content: { a: 1 } } }));
  });
});

// ─── Every node type and attribute of the schema ─────────────────────────────

const doc = pageDocSchema.nodes.doc as NodeType;

/** The attributes a node type declares, with the schema's default for each. */
function declaredAttrs(typeName: string): [string, unknown][] {
  const spec = pageDocSchema.nodes[typeName]?.spec.attrs ?? {};
  return Object.entries(spec).map(([name, attr]): [string, unknown] => [name, attr.default]);
}

/**
 * One valid value that is not the default. The attributes whose values mean
 * something (a direction, an island's type, props, column widths, a mention's
 * kind) have theirs; any other gets one from the type of its default, so a new
 * attribute is covered without a line here.
 */
const SAMPLE_VALUES: Readonly<Record<string, unknown>> = { dir: "rtl", blockType: "embed", props: { x: 1 }, colwidth: [120], kind: "page" };

function sampleValue(name: string, fallback: unknown): unknown {
  if (Object.hasOwn(SAMPLE_VALUES, name)) return SAMPLE_VALUES[name];
  if (typeof fallback === "number") return fallback + 1;
  if (typeof fallback === "boolean") return !fallback;
  if (typeof fallback === "string") return `${fallback}x`;
  return "x1";
}

/** The node types that can be a direct child of `parent`, read off its content expression. */
function childTypes(parent: NodeType): NodeType[] {
  const seen = new Set<ContentMatch>();
  const found = new Set<NodeType>();
  const walk = (match: ContentMatch): void => {
    if (seen.has(match)) return;
    seen.add(match);
    for (let i = 0; i < match.edgeCount; i++) {
      const edge = match.edge(i);
      found.add(edge.type);
      walk(edge.next);
    }
  };
  walk(parent.contentMatch);
  return [...found];
}

/** The shortest chain of node types from a top-level node down to `type`, both included. */
function chainTo(type: NodeType): NodeType[] | null {
  const queue: NodeType[][] = childTypes(doc).map((top) => [top]);
  const seen = new Set<NodeType>(queue.map((chain) => chain[0] as NodeType));
  while (queue.length > 0) {
    const chain = queue.shift() as NodeType[];
    const last = chain[chain.length - 1] as NodeType;
    if (last === type) return chain;
    for (const child of childTypes(last)) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push([...chain, child]);
    }
  }
  return null;
}

/** A node of `type` as the schema fills it. An island gets a type a row can have: the schema's default ("") is not one. */
function minimalNode(type: NodeType): PmNode | null {
  if (type.isText) return pageDocSchema.text("x");
  return type.createAndFill(type.name === "island" ? { blockType: SAMPLE_VALUES.blockType } : null);
}

/**
 * The smallest valid top-level node holding a `target` node as a direct child of
 * a `parent` node (`parent` null: the target is the top-level node), every
 * attribute written out, and the child indexes that lead to the target.
 */
function hostFor(parent: NodeType | null, target: NodeType): { top: DocNode; path: number[] } | null {
  const chain = parent === null ? [] : chainTo(parent);
  if (chain === null) return null;
  let node = minimalNode(target);
  const path: number[] = [];
  for (let i = chain.length - 1; i >= 0 && node !== null; i--) {
    const inner: PmNode = node;
    const holder = (chain[i] as NodeType).createAndFill(null, inner);
    if (holder === null) return null;
    let at = -1;
    holder.forEach((child, _offset, index) => {
      if (child === inner) at = index;
    });
    if (at < 0) return null;
    path.unshift(at);
    node = holder;
  }
  if (node === null) return null;
  node.check();
  return { top: node.toJSON() as DocNode, path };
}

function nodeAt(top: DocNode, path: readonly number[]): DocNode {
  let node = top;
  for (const index of path) {
    const child = node.content?.[index];
    if (child === undefined) throw new Error(`no node at ${path.join(".")}`);
    node = child;
  }
  return node;
}

const isIslandType = (value: unknown): boolean => typeof value === "string" && value !== "" && nodeNameFor(value) === "island";
const BLOCK_TYPE_OF_NODE = new Map(Object.entries(NODE_NAME).map(([type, node]): [string, string] => [node, type]));
const EDITOR_ONLY: ReadonlyArray<[string, Record<string, unknown>]> = [
  ["blockId added", { blockId: "x1" }],
  ["dir added", { dir: "rtl" }],
  ["props added", { props: { x: 1 } }],
  ["blockId, dir and props added at their defaults", { blockId: null, dir: "auto", props: null }],
];

/** The stored row whose document node is `top`: a text block holds the node, an island row is its attributes. */
function rowOfNode(top: DocNode, props: Record<string, unknown>): StoredBlock | null {
  if (top.type === "island") {
    const attrs = top.attrs ?? {};
    // A row always has a type; one that is not an island type is not a row this node can come from.
    if (!isIslandType(attrs.blockType)) return null;
    return { id: "b1", type: attrs.blockType as string, content: attrs.content ?? null, props: attrs.props ?? {}, direction: typeof attrs.dir === "string" ? attrs.dir : "auto" };
  }
  const type = BLOCK_TYPE_OF_NODE.get(top.type);
  if (type === undefined) throw new Error(`${top.type} is not a top-level node`);
  return { id: "b1", type, content: top, props, direction: "auto" };
}

type SchemaCase = { context: string; raw: StoredBlock; expect: "spelling" | "refused" | "unknown attribute" };

/**
 * Every case for one (parent, target) placement: the target with no attrs, an
 * empty attrs object, and per declared attribute absent, at its default, at a
 * valid other value and null; for a nested target each of those again with each
 * editor-only attribute added. Twice: the rest of the tree with every attribute
 * written out (what an editor's getJSON gives), and in the stored spelling.
 */
function casesFor(parent: NodeType | null, target: NodeType): SchemaCase[] {
  const host = hostFor(parent, target);
  if (host === null) return [];
  const full = rowOfNode(host.top, {});
  if (full === null) throw new Error(`no row for ${target.name}`);
  const stored = normalizeBlock(full);
  const nested = host.path.length > 0;
  const declared = declaredAttrs(target.name);
  const cases: SchemaCase[] = [];

  for (const [spelling, base] of [["every attribute written", full], ["stored spelling", stored]] as const) {
    const topIsIsland = host.top.type === "island";
    const baseTop = (): DocNode => (topIsIsland ? (JSON.parse(JSON.stringify(host.top)) as DocNode) : (JSON.parse(JSON.stringify(base.content)) as DocNode));
    const baseProps = isRecord(base.props) ? base.props : {};
    const add = (label: string, edit: (node: DocNode, props: Record<string, unknown>) => void, unknownAttr = false): void => {
      const top = baseTop();
      const props = JSON.parse(JSON.stringify(baseProps)) as Record<string, unknown>;
      const node = nodeAt(top, host.path);
      if (node.type !== target.name) throw new Error(`expected ${target.name} at ${host.path.join(".")}, found ${node.type}`);
      edit(node, props);
      const raw = rowOfNode(top, topIsIsland ? {} : props);
      if (raw === null) return;
      const refused = nested && node.type === "island" && !isIslandType(node.attrs?.blockType);
      const context = `${target.name} in ${parent?.name ?? "the page"} (${spelling}): ${label}`;
      cases.push({ context, raw, expect: refused ? "refused" : unknownAttr ? "unknown attribute" : "spelling" });
    };
    const set = (node: DocNode, name: string, value: unknown): void => {
      node.attrs = { ...(node.attrs ?? {}), [name]: value };
    };

    const variants: [string, (node: DocNode, props: Record<string, unknown>) => void][] = [["as it is", () => {}]];
    if (!target.isText) {
      variants.push([
        "no attrs",
        (node) => {
          delete node.attrs;
        },
      ]);
      variants.push([
        "empty attrs",
        (node) => {
          node.attrs = {};
        },
      ]);
    }
    for (const [name, fallback] of declared) {
      // A top-level attribute the stored spelling keeps in the row's props is varied there.
      const inProps = !nested && !topIsIsland && spelling === "stored spelling" && Object.hasOwn(baseProps, name);
      const write = (value: unknown) => (node: DocNode, props: Record<string, unknown>) => {
        if (inProps) props[name] = value;
        else set(node, name, value);
      };
      variants.push([
        `${name} absent`,
        (node, props) => {
          if (inProps) delete props[name];
          else if (node.attrs) delete node.attrs[name];
        },
      ]);
      variants.push([`${name} at its default ${JSON.stringify(fallback)}`, write(fallback)]);
      variants.push([`${name} = ${JSON.stringify(sampleValue(name, fallback))}`, write(sampleValue(name, fallback))]);
      variants.push([`${name} null`, write(null)]);
    }

    for (const [label, edit] of variants) {
      add(label, edit);
      if (!nested) continue;
      for (const [addLabel, attrs] of EDITOR_ONLY) {
        const unknownAttr = Object.keys(attrs).some((key) => !declared.some(([name]) => name === key));
        add(
          `${label}, ${addLabel}`,
          (node, props) => {
            edit(node, props);
            for (const [key, value] of Object.entries(attrs)) set(node, key, value);
          },
          unknownAttr,
        );
      }
    }
  }
  return cases;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("normalizeBlock: every node type and attribute of the schema is a fixed point (fix round 4)", () => {
  // Read off the schema when the file loads: a node type added later is a new row of this table.
  const targets = Object.values(pageDocSchema.nodes).filter((type) => type !== doc);
  const placements = (target: NodeType): (NodeType | null)[] => [
    ...(childTypes(doc).includes(target) ? [null] : []),
    ...Object.values(pageDocSchema.nodes).filter((parent) => parent !== doc && childTypes(parent).includes(target)),
  ];

  it("the table of cases covers every node type of the schema, in every node that can hold it", () => {
    expect(targets.map((type) => type.name).sort()).toEqual(
      Object.keys(pageDocSchema.nodes)
        .filter((name) => name !== "doc")
        .sort(),
    );
    for (const target of targets) {
      const places = placements(target);
      expect(places.length, target.name).toBeGreaterThan(0);
      for (const parent of places) expect(casesFor(parent, target).length, `${target.name} in ${parent?.name ?? "the page"}`).toBeGreaterThan(0);
    }
  });

  it.each(targets.map((type): [string, NodeType] => [type.name, type]))("%s: absent, default, other and null for each attribute, in every node that can hold it", (_name, target) => {
    let spellings = 0;
    for (const parent of placements(target)) {
      for (const item of casesFor(parent, target)) {
        const out = assertFixedPoint(item.raw, item.context);
        // A spelling changes no meaning and is never reported; what the converter refuses always is.
        if (item.expect === "spelling") {
          expect(out.unrecognised, item.context).toBe(false);
          spellings++;
        }
        if (item.expect === "refused") expect(out.unrecognised, item.context).toBe(true);
      }
    }
    expect(spellings, target.name).toBeGreaterThan(0);
  });
});

// ─── What the live (Yjs) document keeps differently from ProseMirror JSON ────
//
// Condition 2 is not implied by condition 1: the Yjs binding stores a document
// differently. Each difference known is pinned here; the two describes above
// and the property test run both round trips for every case as well.

describe("the live document and ProseMirror JSON give the same stored row (fix round 4)", () => {
  const t = (text: string, marks?: NonNullable<DocNode["marks"]>): DocNode => (marks ? { type: "text", text, marks } : { type: "text", text });
  const P = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
  const Q = (...content: unknown[]) => ({ type: "blockquote", content });
  const top = (node: DocNode): DocNode => ({ ...node, attrs: { ...(node.attrs ?? {}), blockId: "b1" } });
  /** One top-level node through the live document, as the projection reads it back. */
  const viaLive = (node: DocNode): CanonicalBlock => {
    const blocks = docToBlocks(yDocToDoc(docToYDoc({ type: "doc", content: [node] })));
    return blocks[0] as CanonicalBlock;
  };

  it("a null attribute is not stored by the binding: the schema's default stands for it, in both conversions", () => {
    const cases: [string, DocNode, unknown][] = [
      ["mention kind", top(P(t("a"), { type: "mention", attrs: { kind: null, id: "u1", label: null } })), P(t("a"), { type: "mention", attrs: { kind: "user", id: "u1", label: null } })],
      ["task item checked", top({ type: "blockquote", content: [{ type: "taskList", content: [{ type: "taskItem", attrs: { checked: null }, content: [P(t("i"))] }] }] }), Q({ type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [P(t("i"))] }] })],
      ["callout icon", top({ type: "blockquote", content: [{ type: "callout", attrs: { icon: null, color: "red" }, content: [P(t("c"))] }] }), Q({ type: "callout", attrs: { icon: "💡", color: "red" }, content: [P(t("c"))] })],
      ["heading level", top({ type: "blockquote", content: [{ type: "heading", attrs: { level: null }, content: [t("h")] }] }), Q({ type: "heading", attrs: { level: 1 }, content: [t("h")] })],
      ["ordered list start", top({ type: "blockquote", content: [{ type: "orderedList", attrs: { start: null }, content: [{ type: "listItem", content: [P(t("i"))] }] }] }), Q({ type: "orderedList", content: [{ type: "listItem", content: [P(t("i"))] }] })],
      ["image url", top({ type: "blockquote", content: [{ type: "image", attrs: { url: null, alt: "a", width: null } }] }), Q({ type: "image", attrs: { url: "", alt: "a", width: null } })],
    ];
    for (const [name, node, written] of cases) {
      expect(nodeToBlock(node).content, `${name} node`).toEqual(written);
      expect(viaLive(node).content, `${name} live`).toEqual(written);
      const out = assertFixedPoint(row(nodeToBlock(node).content, nodeToBlock(node).type), name);
      expect(out.unrecognised, name).toBe(false);
    }
    // The same in a stored row: read as the default, not reported, a fixed point.
    const stored = assertFixedPoint(row(P(t("a"), { type: "mention", attrs: { kind: null, id: "u1", label: "U" } })));
    expect(stored.unrecognised).toBe(false);
    expect(stored.block.content).toEqual(P(t("a"), { type: "mention", attrs: { kind: "user", id: "u1", label: "U" } }));
  });

  it("marks on a node that is not text are not stored by the binding: neither conversion writes them", () => {
    const bold = [{ type: "bold" }];
    const node = top(P(t("a", bold), { type: "hardBreak", marks: bold }, { type: "mention", attrs: { kind: "page", id: "p", label: "L" }, marks: [{ type: "italic" }] }));
    const written = P(t("a", bold), { type: "hardBreak" }, { type: "mention", attrs: { kind: "page", id: "p", label: "L" } });
    expect(nodeToBlock(node).content).toEqual(written);
    expect(viaLive(node).content).toEqual(written);
    // On a block node too (the schema would refuse it in a check; the conversion alone must not keep it).
    const quoted = top({ type: "blockquote", content: [{ ...P(t("q")), marks: bold }] });
    expect(nodeToBlock(quoted).content).toEqual(Q(P(t("q"))));
  });

  it("adjacent text runs with the same marks are one run, and marks come back in the schema's order", () => {
    const link = { type: "link", attrs: { href: "https://e.example" } };
    const node = top(P(t("a"), t("b"), t("c", [{ type: "italic" }, link, { type: "bold" }]), t("d", [{ type: "bold" }, { type: "italic" }, link])));
    const written = P(t("ab"), t("cd", [link, { type: "bold" }, { type: "italic" }]));
    expect(nodeToBlock(node).content).toEqual(written);
    expect(viaLive(node).content).toEqual(written);
    const out = assertFixedPoint(row(P(t("a"), t("b"), t("c", [{ type: "italic" }, link, { type: "bold" }]), t("d", [{ type: "bold" }, { type: "italic" }, link]))));
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual(written);
  });

  it("what the conversion writes is its own normal form, also for a document no fitter has seen (a hostile client's)", () => {
    const refused = { type: "link", attrs: { href: "javascript:alert(1)" } };
    const bold = [{ type: "bold" }];
    const nodes: [string, DocNode][] = [
      ["a refused link between two runs", top(P(t("click", [refused]), t(" tail")))],
      ["a refused link beside other marks", top(P(t("a", bold), t("b", [{ type: "bold" }, refused]), t("c", bold)))],
      ["a null attribute", top(P(t("a"), { type: "mention", attrs: { kind: null, id: "u1", label: "U" } }))],
      ["a mark on a hard break", top(P(t("a", bold), { type: "hardBreak", marks: bold }, t("b", bold)))],
      ["runs that are not joined", top({ type: "blockquote", content: [P(t("a"), t("b")), { type: "heading", attrs: { level: null }, content: [t("h"), t("i")] }] })],
    ];
    for (const [name, node] of nodes) {
      const written = nodeToBlock(node);
      expect(JSON.stringify(written.content), name).not.toContain("javascript");
      // Written once more it does not change; through the live document it does not change; the normaliser leaves it alone.
      expect(nodeToBlock(blockToNode(written)), name).toEqual(written);
      assertRoundTrip(written, name);
      expect(isCanonical(written), name).toBe(true);
      expect(inspectBlock(written).unrecognised, name).toBe(false);
    }
    expect(nodeToBlock(nodes[0]![1]).content).toEqual(P(t("click tail")));
    expect(nodeToBlock(nodes[1]![1]).content).toEqual(P(t("abc", bold)));
  });

  it("a null a client wrote into the live document itself is read as the schema's default, and the row written is canonical", () => {
    // The binding never writes a null attribute, but nothing stops a client: it comes back as an explicit null.
    const isElement = (value: unknown): value is Y.XmlElement<Record<string, string | null>> => value instanceof Y.XmlElement;
    const ydoc = docToYDoc({ type: "doc", content: [top(P(t("a"), { type: "mention", attrs: { kind: "page", id: "u1", label: "U" } }))] });
    const paragraph: unknown = ydoc.getXmlFragment(Y_FRAGMENT).get(0);
    const mention: unknown = isElement(paragraph) ? paragraph.get(1) : undefined;
    if (!isElement(mention)) throw new Error("expected the mention's element");
    mention.setAttribute("kind", null);
    expect(yDocToDoc(ydoc).content[0]?.content?.[1]?.attrs).toEqual({ kind: null, id: "u1", label: "U" });

    const [written] = docToBlocks(yDocToDoc(ydoc));
    expect(written?.content).toEqual(P(t("a"), { type: "mention", attrs: { kind: "user", id: "u1", label: "U" } }));
    expect(written && isCanonical(written)).toBe(true);
  });

  it("an empty content array, an empty attrs object, an empty marks array and a mark's empty attrs are absent", () => {
    const stored = {
      type: "blockquote",
      attrs: {},
      content: [
        { type: "paragraph", attrs: {}, content: [] },
        { type: "paragraph", content: [{ type: "text", text: "a", marks: [] }, { type: "text", text: "b", marks: [{ type: "bold", attrs: {} }] }, { type: "hardBreak", attrs: {}, marks: [] }] },
      ],
    };
    const out = assertFixedPoint(row(stored, "quote"));
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual(Q({ type: "paragraph" }, P(t("a"), t("b", [{ type: "bold" }]), { type: "hardBreak" })));
    expect(JSON.stringify(out.block.content)).not.toMatch(/"attrs"|\[\]/);
  });

  it("the order of attribute keys does not matter: a row that differs only in it is canonical", () => {
    const stored = { content: [{ content: [{ text: "h", type: "text" }], attrs: { level: 3 }, type: "heading" }, { attrs: { color: "red", icon: "i" }, content: [P(t("c"))], type: "callout" }], type: "blockquote" };
    const raw = row(stored, "quote");
    const out = assertFixedPoint(raw);
    expect(out.unrecognised).toBe(false);
    expect(isCanonical(raw)).toBe(true);
  });

  it("object and array attribute values are kept as they are (a cell's column widths, a nested island's content and props)", () => {
    const stored = Q(
      { type: "island", attrs: { blockType: "embed", content: { a: [1, { b: null }], c: "" }, props: { n: null, list: [] } } },
      { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colwidth: [120, 80] }, content: [P(t("c"))] }] }] },
    );
    const raw = row(stored, "quote");
    const out = assertFixedPoint(raw);
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual(stored);
    expect(isCanonical(raw)).toBe(true);
  });

  it("the binding stores one value per mark name and skips the name `ychange`: no mark of the schema may repeat on a run, and nothing has that name", () => {
    for (const mark of Object.values(pageDocSchema.marks)) {
      expect(mark.excludes(mark), mark.name).toBe(true);
      expect(mark.name).not.toBe("ychange");
      expect(Object.keys(mark.spec.attrs ?? {})).not.toContain("ychange");
    }
    for (const node of Object.values(pageDocSchema.nodes)) {
      expect(node.name).not.toBe("ychange");
      expect(Object.keys(node.spec.attrs ?? {}), node.name).not.toContain("ychange");
    }
  });
});

// ─── Media nodes of the paragraph editor (fix round 2, ruling 3) ─────────────

describe("normalizeBlock: the paragraph editor's media nodes", () => {
  const media = (attrs: Record<string, unknown>) => ({ type: "media", attrs });
  const docWith = (...nodes: unknown[]) => row({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "see" }] }, ...nodes] });
  const link = (text: string, href: string) => ({ type: "text", text, marks: [{ type: "link", attrs: { href } }] });

  it("an image becomes a linked text run naming the file, joined like any other block; not flagged", () => {
    const out = inspectBlock(docWith(media({ src: "https://files.example/a/photo.png", alt: "A photo", mimeType: "image/png", filename: "photo.png" })));
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "see" }, { type: "hardBreak" }, link("photo.png", "https://files.example/a/photo.png")],
    });
    assertStorable(out.block);
    assertRoundTrip(out.block);
  });

  it("a file keeps its name and its link; a root-relative upload path is a link too", () => {
    const out = inspectBlock(docWith(media({ src: "/uploads/u1/report.pdf", alt: null, mimeType: "application/pdf", filename: "report.pdf" })));
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "see" }, { type: "hardBreak" }, link("report.pdf", "/uploads/u1/report.pdf")] });
    assertRoundTrip(out.block);
  });

  it("an unsafe src keeps the text with no link", () => {
    const out = inspectBlock(docWith(media({ src: "javascript:alert(1)", filename: "evil.png" })));
    expect(out.unrecognised).toBe(false);
    expect(out.block.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "see" }, { type: "hardBreak" }, { type: "text", text: "evil.png" }] });
    expect(JSON.stringify(out.block)).not.toContain("javascript:");
    assertRoundTrip(out.block);
  });

  it("with no filename the alt names it, then the last path segment of src, then \"file\"", () => {
    const text = (attrs: Record<string, unknown>) => {
      const content = inspectBlock(row({ type: "doc", content: [media(attrs)] })).block.content as DocNode;
      return textOf(content);
    };
    expect(text({ src: "https://x.example/a/b.png", alt: "Alt text" })).toBe("Alt text");
    expect(text({ src: "https://x.example/a/b.png?v=2#top", alt: "  " })).toBe("b.png");
    expect(text({ src: "", filename: "" })).toBe("file");
    expect(text({})).toBe("file");
    const alone = inspectBlock(row({ type: "doc", content: [media({ src: "https://x.example/a/b.png" })] }));
    expect(alone.unrecognised).toBe(false);
    expect(alone.block.content).toEqual({ type: "paragraph", content: [link("b.png", "https://x.example/a/b.png")] });
  });

  it("the readers' path is unchanged: nothing about a media node is made up for it", () => {
    const raw = docWith(media({ src: "https://files.example/a/photo.png", filename: "photo.png" }));
    expect(JSON.stringify(inspectForReading(raw).block)).not.toContain('"link"');
  });
});

// ─── Property test ───────────────────────────────────────────────────────────

/** mulberry32: a small seeded generator, so a failure names its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rand = () => number;
const pick = <T>(rand: Rand, items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
const UNKNOWN = ["zz_mark", "zz_highlight", "zz_weird", "zz_aside", "zz_gadget"] as const;

/** Every node of a tree with a path to it, depth first. */
function nodesOf(node: DocNode, out: DocNode[] = []): DocNode[] {
  out.push(node);
  if (Array.isArray(node.content)) for (const child of node.content) if (typeof child === "object" && child !== null) nodesOf(child as DocNode, out);
  return out;
}

/** The element whose `content` holds `child` (by reference), if any. */
function parentOf(root: DocNode, child: DocNode): DocNode | undefined {
  return nodesOf(root).find((n) => Array.isArray(n.content) && n.content.includes(child));
}

const REFUSED_LINKS: readonly unknown[] = [
  { type: "link", attrs: { href: "javascript:alert(1)" } },
  { type: "link", attrs: { href: "example.com" } },
  { type: "link", attrs: { href: "www.example.com" } },
  { type: "link", attrs: { href: "ftp://h/f" } },
  { type: "link", attrs: { href: "" } },
  { type: "link", attrs: { href: null } },
  { type: "link", attrs: {} },
  { type: "link" },
];
const SAFE_LINKS = ["https://e.example/p", "mailto:a@b.example", "/docs/a", "#top", "./rel"] as const;

/** Whether adding `mark` to the marks of `text` under `parent` gives a set the schema keeps as it is. */
function markFits(parent: DocNode | undefined, text: DocNode, mark: { type: string; attrs?: Record<string, unknown> }): boolean {
  const parentType = parent ? pageDocSchema.nodes[parent.type] : undefined;
  const markType = pageDocSchema.marks[mark.type];
  if (!parentType?.inlineContent || !markType || !parentType.allowsMarkType(markType)) return false;
  try {
    const existing = (text.marks ?? []).map((m) => pageDocSchema.markFromJSON(m));
    if (existing.some((m) => m.type === markType)) return false;
    return pageDocSchema.markFromJSON(mark).addToSet(existing).length === existing.length + 1;
  } catch {
    return false;
  }
}

/**
 * Injects one random thing into a copy of `content` at a random depth. Most
 * kinds are something the schema does not have (a mark, an attribute on a mark
 * or a node, an inline node wrapping a text, a block node next to a block, a
 * link the converter refuses, an empty unknown node in a block container, a
 * text without string text); some are content the schema has (a safe link, a
 * known mark on a hard break or a mention) that must not be flagged. `flags`
 * says which. Null when this content has no place for the chosen kind.
 */
function inject(content: DocNode, rand: Rand): { content: DocNode; flags: boolean } | null {
  const copy = JSON.parse(JSON.stringify(content)) as DocNode;
  const all = nodesOf(copy);
  const texts = all.filter((n) => n.type === "text");
  const elements = all.filter((n) => n.type !== "text");
  const parentsOfText = elements.filter((n) => Array.isArray(n.content) && n.content.some((c) => (c as DocNode).type === "text"));
  const blockParents = elements.filter((n) => {
    const type = pageDocSchema.nodes[n.type];
    return type !== undefined && !type.inlineContent && !type.isLeaf && Array.isArray(n.content) && n.content.length > 0;
  });
  const inlineParents = elements.filter((n) => pageDocSchema.nodes[n.type]?.inlineContent === true);
  const name = pick(rand, UNKNOWN);
  const insertAt = (parent: DocNode, node: unknown) => {
    const children = Array.isArray(parent.content) ? (parent.content as unknown[]) : [];
    children.splice(Math.floor(rand() * (children.length + 1)), 0, node);
    parent.content = children as DocNode[];
  };
  switch (Math.floor(rand() * 10)) {
    case 0: {
      if (texts.length === 0) return null;
      const text = pick(rand, texts);
      text.marks = [...(text.marks ?? []), rand() < 0.5 ? { type: name } : { type: name, attrs: { v: Math.floor(rand() * 9) } }];
      return { content: copy, flags: true };
    }
    case 1: {
      if (texts.length === 0) return null;
      const text = pick(rand, texts);
      text.marks = [...(text.marks ?? []), { type: "link", attrs: { href: "https://x", [name]: "y" } }];
      return { content: copy, flags: true };
    }
    case 2: {
      const element = pick(rand, elements);
      element.attrs = { ...(element.attrs ?? {}), [name]: rand() < 0.5 ? "v" : { deep: [1, 2] } };
      return { content: copy, flags: true };
    }
    case 3: {
      if (parentsOfText.length === 0) return null;
      const parent = pick(rand, parentsOfText);
      const children = parent.content as DocNode[];
      const index = children.findIndex((c) => c.type === "text");
      const wrapped = children[index] as DocNode;
      children[index] = rand() < 0.3 ? { type: name, attrs: { a: 1 } } : { type: name, content: [wrapped] };
      if (children[index]?.content === undefined) children.splice(index + 1, 0, wrapped);
      return { content: copy, flags: true };
    }
    case 4: {
      if (blockParents.length === 0) return null;
      const parent = pick(rand, blockParents);
      const children = parent.content as DocNode[];
      const at = Math.floor(rand() * (children.length + 1));
      const inner: DocNode = rand() < 0.5 ? { type: "paragraph", content: [{ type: "text", text: `zz${at}` }] } : { type: "text", text: `zt${at}` };
      children.splice(at, 0, { type: name, content: [inner] });
      return { content: copy, flags: true };
    }
    case 5: {
      // A link the converter refuses: schemeless, unsafe, empty, null or missing href.
      if (texts.length === 0) return null;
      const text = pick(rand, texts);
      text.marks = [...(text.marks ?? []), JSON.parse(JSON.stringify(pick(rand, REFUSED_LINKS))) as { type: string }];
      return { content: copy, flags: true };
    }
    case 6: {
      // A safe link where the schema takes one: content the schema has, not flagged.
      const mark = { type: "link", attrs: { href: pick(rand, SAFE_LINKS) } };
      const fits = texts.filter((t) => markFits(parentOf(copy, t), t, mark));
      if (fits.length === 0) return null;
      const text = pick(rand, fits);
      text.marks = [...(text.marks ?? []), mark];
      return { content: copy, flags: false };
    }
    case 7: {
      // An empty unknown node inside a block container.
      if (blockParents.length === 0) return null;
      insertAt(pick(rand, blockParents), rand() < 0.5 ? { type: name } : { type: name, content: [] });
      return { content: copy, flags: true };
    }
    case 8: {
      // A text node with missing or non-string text, in an inline or a block position.
      const holders = rand() < 0.5 ? inlineParents : blockParents;
      if (holders.length === 0) return null;
      insertAt(pick(rand, holders), pick(rand, [{ type: "text" }, { type: "text", text: null }, { type: "text", text: { a: "b" } }, { type: "text", marks: [{ type: "bold" }] }]));
      return { content: copy, flags: true };
    }
    default: {
      // Known marks on an inline atom: removed without a flag (an older writer's pageMention is flagged for its shape).
      const atom = pick(rand, [
        { type: "hardBreak", marks: [{ type: "bold" }] },
        { type: "mention", attrs: { kind: "task", id: "t1", label: "T" }, marks: [{ type: "italic" }, { type: "bold" }] },
        { type: "pageMention", attrs: { pageId: "p1", label: "P" }, marks: [{ type: "bold" }] },
      ]);
      const target = atom.type === "pageMention" ? pageDocSchema.nodes.mention : pageDocSchema.nodes[atom.type];
      const holders = inlineParents.filter((n) => target && pageDocSchema.nodes[n.type]?.contentMatch.matchType(target) !== null);
      if (holders.length === 0) return null;
      insertAt(pick(rand, holders), atom);
      return { content: copy, flags: atom.type === "pageMention" };
    }
  }
}

/**
 * The spelling pass (fix round 4): visits every node of a tree and, for each
 * attribute its type declares, removes it, sets it to the schema's default, or
 * leaves it. At the top level an attribute the row keeps in `props` is varied
 * there. Returns whether the converter refuses the result (a nested island left
 * without an island type), which is the only way a spelling can be reported.
 */
function respell(top: DocNode, props: Record<string, unknown>, rand: Rand): { refused: boolean } {
  let refused = false;
  const visit = (node: DocNode, nested: boolean): void => {
    if (pageDocSchema.nodes[node.type] !== undefined && node.type !== "text") {
      for (const [name, fallback] of declaredAttrs(node.type)) {
        const roll = rand();
        const inProps = !nested && Object.hasOwn(props, name);
        if (roll < 1 / 3) {
          if (inProps) delete props[name];
          else if (node.attrs) delete node.attrs[name];
        } else if (roll < 2 / 3) {
          if (inProps) props[name] = fallback;
          else node.attrs = { ...(node.attrs ?? {}), [name]: fallback };
        }
      }
      // An attrs object left empty is sometimes kept as `{}` and sometimes removed: both are stored shapes.
      if (node.attrs && Object.keys(node.attrs).length === 0 && rand() < 0.5) delete node.attrs;
      if (nested && node.type === "island" && !isIslandType(node.attrs?.blockType)) refused = true;
    }
    if (Array.isArray(node.content)) for (const child of node.content) if (isRecord(child)) visit(child as DocNode, true);
  };
  visit(top, false);
  return { refused };
}

describe("normalizeBlock: property", () => {
  const bases = allFixtures
    .map((f) => normalizeBlock(f.raw))
    .filter((b) => TEXT_BLOCK_TYPES.has(b.type) && !ISLAND_BLOCK_TYPES.has(b.type) && !inspectBlock(b).unrecognised);

  it("has text-block bases to work from, each a fixed point of the round trips", () => {
    expect(bases.length).toBeGreaterThan(20);
    for (const base of bases) {
      const out = assertFixedPoint(base, `base ${base.type}`);
      expect(out.unrecognised, `base ${base.type}`).toBe(false);
    }
  });

  it("every base respelled (attributes removed, or set to their defaults) is a fixed point, 40 spellings each", () => {
    let respelled = 0;
    for (const [index, base] of bases.entries()) {
      for (let round = 0; round < 40; round++) {
        const rand = rng(100_000 + index * 100 + round);
        const content = JSON.parse(JSON.stringify(base.content)) as DocNode;
        const props = JSON.parse(JSON.stringify(base.props)) as Record<string, unknown>;
        const { refused } = respell(content, props, rand);
        const raw: StoredBlock = { ...base, content, props };
        const context = `base ${index} ${base.type}, spelling ${round}`;
        const out = assertFixedPoint(raw, context);
        expect(out.unrecognised, context).toBe(refused);
        if (!isCanonical(raw)) respelled++;
      }
    }
    expect(respelled).toBeGreaterThan(bases.length);
  });

  it("for 1500 seeded inputs, each respelled: never throws, keeps the text, flags exactly when something was dropped, and meets the three fixed-point conditions", () => {
    let injected = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const rand = rng(seed);
      const base = pick(rand, bases);
      let content = base.content as DocNode;
      let changed = false;
      let flags = false;
      const rounds = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < rounds; i++) {
        const next = inject(content, rand);
        if (next) {
          content = next.content;
          changed = true;
          flags ||= next.flags;
        }
      }
      if (changed) injected++;
      // The spelling pass runs on every seed, after the injections: over what they added as well.
      content = JSON.parse(JSON.stringify(content)) as DocNode;
      const props = JSON.parse(JSON.stringify(base.props)) as Record<string, unknown>;
      if (respell(content, props, rand).refused) flags = true;
      const raw: StoredBlock = { ...base, content, props };
      const context = `seed ${seed}, base ${base.type}`;
      let out: { block: CanonicalBlock; unrecognised: boolean };
      try {
        out = inspectBlock(raw);
        assertStorable(out.block);
        blocksToDoc([raw]);
      } catch (err) {
        throw new Error(`${context}: ${(err as Error).message}`);
      }
      expect(out.unrecognised, context).toBe(flags);
      expectTextKept(out.block.content, content, context);
      // Conditions 1 to 3, for every seed, whatever was injected.
      assertFixedPoint(raw, context);
    }
    expect(injected).toBeGreaterThan(1000);
  });
});
