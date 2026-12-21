import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from "y-prosemirror";
import { wrapIn } from "@tiptap/pm/commands";
import { wrapInList } from "@tiptap/pm/schema-list";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { isCanonical, normalizeBlock } from "../normalize.js";
import {
  BlockAttributes,
  CalloutNode,
  ColumnListNode,
  ColumnNode,
  EquationNode,
  ImageNode,
  IslandNode,
  ToggleBodyNode,
  ToggleNode,
  ToggleSummaryNode,
  pageDocExtensions,
  pageDocSchema,
} from "../schema.js";
import { blockToNode, blocksToDoc, docToBlocks, nodeToBlock } from "../convert.js";
import type { CanonicalBlock, DocNode, PageDocJSON, StoredBlock } from "../types.js";
import {
  allFixtures,
  buildAllShapesPage,
  buildAllShapesPageExpected,
  buildMixedPage,
  buildMixedPageExpected,
  productionFixtures,
} from "./fixtures.js";
import { expectInProportion } from "./timing.js";

const para = (text: string, attrs?: Record<string, unknown>): DocNode => ({
  type: "paragraph",
  ...(attrs ? { attrs } : {}),
  content: [{ type: "text", text }],
});

function block(id: string, type: string, content: unknown, props: Record<string, unknown> = {}, direction: CanonicalBlock["direction"] = "auto"): CanonicalBlock {
  return { id, type, content, props, direction };
}

function docOf(...nodes: DocNode[]): PageDocJSON {
  return { type: "doc", content: nodes };
}

describe("exported extensions", () => {
  it("exports every custom node by name, as extensions the web editor can extend", () => {
    const named = {
      CalloutNode,
      ToggleNode,
      ToggleSummaryNode,
      ToggleBodyNode,
      ColumnListNode,
      ColumnNode,
      EquationNode,
      ImageNode,
      IslandNode,
    };
    const names = Object.entries(named).map(([key, ext]) => [key, ext.name]);
    expect(names).toEqual([
      ["CalloutNode", "callout"],
      ["ToggleNode", "toggle"],
      ["ToggleSummaryNode", "toggleSummary"],
      ["ToggleBodyNode", "toggleBody"],
      ["ColumnListNode", "columnList"],
      ["ColumnNode", "column"],
      ["EquationNode", "equation"],
      ["ImageNode", "image"],
      ["IslandNode", "island"],
    ]);
    expect(typeof BlockAttributes.name).toBe("string");
    // `.extend` is how Task 12 adds node views.
    expect(typeof CalloutNode.extend).toBe("function");
  });

  it("does not include History (the web editor adds history or collaboration itself)", () => {
    const names = pageDocExtensions().map((e) => e.name);
    expect(names).not.toContain("history");
    expect(names).toContain("starterKit");
    // Nothing in the schema comes from History either.
    expect(Object.keys(pageDocSchema.nodes)).not.toContain("history");
  });

  it("runs without a DOM", () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    expect(pageDocSchema.topNodeType.name).toBe("doc");
  });

  it("defines the node and mark names the converters and the web editor rely on", () => {
    const nodes = Object.keys(pageDocSchema.nodes);
    for (const name of [
      "doc",
      "paragraph",
      "heading",
      "bulletList",
      "orderedList",
      "taskList",
      "listItem",
      "taskItem",
      "blockquote",
      "callout",
      "codeBlock",
      "horizontalRule",
      "toggle",
      "toggleSummary",
      "toggleBody",
      "columnList",
      "column",
      "table",
      "tableRow",
      "tableCell",
      "tableHeader",
      "image",
      "equation",
      "island",
      "mention",
      "hardBreak",
      "text",
    ]) {
      expect(nodes, name).toContain(name);
    }
    const marks = Object.keys(pageDocSchema.marks);
    for (const name of ["link", "bold", "italic", "code"]) expect(marks, name).toContain(name);
  });

  it("keeps the content expressions Task 2 relies on", () => {
    const spec = (name: string) => pageDocSchema.nodes[name]?.spec.content;
    expect(spec("doc")).toBe("block+");
    expect(spec("toggle")).toBe("toggleSummary toggleBody");
    expect(spec("toggleSummary")).toBe("inline*");
    expect(spec("toggleBody")).toBe("block*");
    expect(spec("columnList")).toBe("column+");
    expect(spec("column")).toBe("block*");
    expect(spec("callout")).toBe("block+");
  });

  it("limits headings to levels 1 to 4", () => {
    const tags = (pageDocSchema.nodes.heading?.spec.parseDOM ?? []).map((rule) => rule.tag);
    expect(tags).toEqual(["h1", "h2", "h3", "h4"]);
  });

  it("carries the attributes the brief names on the custom nodes", () => {
    const attrs = (name: string) => Object.keys(pageDocSchema.nodes[name]?.spec.attrs ?? {}).sort();
    expect(attrs("callout")).toEqual(expect.arrayContaining(["icon", "color", "blockId", "dir", "props"]));
    expect(attrs("equation")).toEqual(expect.arrayContaining(["expression", "blockId", "dir"]));
    expect(attrs("image")).toEqual(expect.arrayContaining(["url", "alt", "width", "blockId", "dir"]));
    expect(attrs("island")).toEqual(expect.arrayContaining(["blockType", "content", "props", "blockId", "dir"]));
    expect(attrs("paragraph")).toEqual(expect.arrayContaining(["blockId", "dir"]));
    expect(attrs("mention")).toEqual(expect.arrayContaining(["kind", "id", "label"]));
  });
});

describe("blockToNode and nodeToBlock", () => {
  for (const f of allFixtures) {
    it(`round-trips the canonical block: ${f.name || f.expected.type}`, () => {
      const node = blockToNode(f.expected);
      expect(node.attrs?.blockId).toBe(f.expected.id);
      expect(node.attrs?.dir).toBe(f.expected.direction);
      expect(nodeToBlock(node)).toStrictEqual(f.expected);
    });

    it(`round-trips through the schema and a Yjs document: ${f.name || f.expected.type}`, () => {
      const node = blockToNode(f.expected);
      const pm = pageDocSchema.nodeFromJSON(node);
      pm.check();
      expect(nodeToBlock(pm.toJSON() as DocNode)).toStrictEqual(f.expected);

      const doc = docOf(node);
      const ydoc = prosemirrorJSONToYDoc(pageDocSchema, doc);
      const back = yDocToProsemirrorJSON(ydoc) as PageDocJSON;
      expect(docToBlocks(back)).toStrictEqual([f.expected]);
    });
  }

  it("does not alias the block: editing the node never edits the stored block", () => {
    const original = block("p", "paragraph", para("hello"));
    const frozen = JSON.parse(JSON.stringify(original));
    const node = blockToNode(original);
    (node.content as DocNode[])[0] = { type: "text", text: "changed" };
    expect(original).toStrictEqual(frozen);
  });

  it("keeps island content and props deep-equal and untouched, whatever their shape", () => {
    const content = { z: [3, 2, 1], a: { nested: [null, "x", { deep: true }] }, n: null, t: "", f: 0 };
    const props = { b: 1, a: 2, list: [], obj: {}, nul: null };
    const b = block("isl", "embed", content, props, "rtl");
    const node = blockToNode(b);
    expect(node.type).toBe("island");
    expect(node.attrs).toMatchObject({ blockId: "isl", dir: "rtl", blockType: "embed" });
    const back = nodeToBlock(node);
    expect(back.content).toStrictEqual(content);
    expect(back.props).toStrictEqual(props);
    expect(back).toStrictEqual(b);
  });

  it("puts props back as node attributes and strips them out again", () => {
    const heading = blockToNode(block("h", "heading", { type: "heading", content: [{ type: "text", text: "T" }] }, { level: 3 }));
    expect(heading.attrs).toMatchObject({ level: 3, blockId: "h", dir: "auto" });
    expect(heading.attrs).not.toHaveProperty("props");
    expect(nodeToBlock(heading)).toStrictEqual(block("h", "heading", { type: "heading", content: [{ type: "text", text: "T" }] }, { level: 3 }));

    const code = blockToNode(block("c", "codeBlock", { type: "codeBlock", content: [{ type: "text", text: "x" }] }, { language: "ts" }));
    expect(code.attrs).toMatchObject({ language: "ts" });

    const img = blockToNode(block("i", "image", { type: "image" }, { url: "https://x.test/a.png", alt: "A", width: null }));
    expect(img.attrs).toMatchObject({ url: "https://x.test/a.png", alt: "A", width: null, blockId: "i" });
  });

  it("carries props that are not attributes of the node (callout variant, column ratio) through the node", () => {
    const callout = block(
      "co",
      "callout",
      { type: "callout", content: [para("note")] },
      { variant: "info", icon: "i", color: "red", extra: { a: [1] } },
    );
    const node = blockToNode(callout);
    expect(node.attrs).toMatchObject({ icon: "i", color: "red", props: { variant: "info", extra: { a: [1] } } });
    expect(nodeToBlock(node)).toStrictEqual(callout);

    const cols = block(
      "cl",
      "columnList",
      { type: "columnList", content: [{ type: "column", content: [para("a")] }, { type: "column" }] },
      { columns: 2, ratio: "2:1" },
    );
    expect(nodeToBlock(blockToNode(cols))).toStrictEqual(cols);

    const plain = block("pp", "paragraph", para("t"), { stray: 1 });
    expect(nodeToBlock(blockToNode(plain))).toStrictEqual(plain);
  });

  it("lets nested nodes keep the exact shape Task 2 emits, with and without the schema defaults", () => {
    const b = block("t", "toggle", {
      type: "toggle",
      content: [
        { type: "toggleSummary", content: [{ type: "text", text: "S" }] },
        {
          type: "toggleBody",
          content: [
            para("nested"),
            { type: "island", attrs: { blockType: "embed", content: null, props: { sourceId: "x" } } },
            { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [para("c")] }] },
          ],
        },
      ],
    });
    expect(nodeToBlock(blockToNode(b))).toStrictEqual(b);
    const pm = pageDocSchema.nodeFromJSON(blockToNode(b));
    pm.check();
    expect(nodeToBlock(pm.toJSON() as DocNode)).toStrictEqual(b);
  });

  it("round-trips a toggle with no summary text and no body, and a column list with an empty column", () => {
    const toggle = block("t", "toggle", { type: "toggle", content: [{ type: "toggleSummary" }, { type: "toggleBody" }] });
    const cols = block("c", "columnList", { type: "columnList", content: [{ type: "column" }, { type: "column", content: [{ type: "paragraph" }] }] });
    for (const b of [toggle, cols]) {
      const pm = pageDocSchema.nodeFromJSON(blockToNode(b));
      pm.check();
      expect(nodeToBlock(pm.toJSON() as DocNode)).toStrictEqual(b);
    }
  });

  it("throws \"blockId missing\" for a node without one", () => {
    expect(() => nodeToBlock({ type: "paragraph", content: [{ type: "text", text: "x" }] })).toThrow("blockId missing");
    expect(() => nodeToBlock({ type: "paragraph", attrs: { blockId: null, dir: "auto" } })).toThrow("blockId missing");
    expect(() => nodeToBlock({ type: "paragraph", attrs: { blockId: "" } })).toThrow("blockId missing");
    expect(() => nodeToBlock({ type: "island", attrs: { blockType: "embed", content: null, props: {} } })).toThrow("blockId missing");
  });

  it("rejects what it cannot represent instead of guessing", () => {
    expect(() => nodeToBlock({ type: "text", text: "x", attrs: { blockId: "a" } })).toThrow(/top-level/);
    expect(() => nodeToBlock({ type: "column", attrs: { blockId: "a" } })).toThrow(/top-level/);
    expect(() => nodeToBlock({ type: "island", attrs: { blockId: "a", blockType: "", content: null, props: {} } })).toThrow(/blockType/);
    expect(() => blockToNode(block("a", "heading", { type: "paragraph" }, { level: 1 }))).toThrow(/heading/);
    expect(() => blockToNode(block("a", "heading", "text", { level: 1 }))).toThrow(/heading/);
  });

  it("reads an unknown dir as auto", () => {
    expect(nodeToBlock({ type: "paragraph", attrs: { blockId: "a", dir: "sideways" } }).direction).toBe("auto");
    expect(nodeToBlock({ type: "paragraph", attrs: { blockId: "a", dir: "rtl" } }).direction).toBe("rtl");
  });
});

describe("blocksToDoc and docToBlocks", () => {
  it("builds a schema-valid document for every fixture, in one document", () => {
    const rows = allFixtures.map((f, i) => ({ ...f.raw, id: `fx-${i}` }));
    const doc = blocksToDoc(rows);
    const pm = pageDocSchema.nodeFromJSON(doc);
    expect(() => pm.check()).not.toThrow();
    expect(doc.content).toHaveLength(rows.length);
  });

  it("keeps ids, order and canonical content for a 126-row production page", () => {
    const page = buildMixedPage(126);
    const expected = buildMixedPageExpected(126);
    const doc = blocksToDoc(page);
    pageDocSchema.nodeFromJSON(doc).check();
    const back = docToBlocks(doc);
    expect(back.map((b) => b.id)).toEqual(page.map((b) => b.id));
    expect(back.map((b) => b.type)).toEqual(expected.map((b) => b.type));
    expect(back).toStrictEqual(expected);
  });

  it("keeps every shape on a page, through the schema and Yjs", () => {
    const doc = blocksToDoc(buildAllShapesPage());
    const pm = pageDocSchema.nodeFromJSON(doc);
    pm.check();
    const ydoc = prosemirrorJSONToYDoc(pageDocSchema, pm.toJSON());
    const back = docToBlocks(yDocToProsemirrorJSON(ydoc) as PageDocJSON);
    expect(back).toStrictEqual(buildAllShapesPageExpected());
  });

  it("normalises stored rows (renames, legacy shapes) before converting", () => {
    const rows: StoredBlock[] = [
      { id: "a", type: "bulletList", content: { text: "one" }, props: {} },
      { id: "b", type: "paragraph", content: "**bold** text", props: null },
    ];
    expect(docToBlocks(blocksToDoc(rows))).toStrictEqual(rows.map(normalizeBlock));
    expect(docToBlocks(blocksToDoc(rows)).map((b) => b.type)).toEqual(["bulletListItem", "paragraph"]);
  });

  it("converts an empty page to one empty paragraph with a null blockId, and back to no rows", () => {
    const doc = blocksToDoc([]);
    expect(doc).toStrictEqual({
      type: "doc",
      content: [{ type: "paragraph", attrs: { blockId: null, dir: "auto" } }],
    });
    pageDocSchema.nodeFromJSON(doc).check();
    expect(docToBlocks(doc)).toStrictEqual([]);
    // Through the schema as well (defaults filled in).
    const pm = pageDocSchema.nodeFromJSON(doc);
    expect(docToBlocks(pm.toJSON() as PageDocJSON)).toStrictEqual([]);
  });

  it("does not treat anything but exactly that placeholder as an empty page", () => {
    // Text typed into the placeholder before it got an id is a real block without an id.
    expect(() => docToBlocks(docOf({ type: "paragraph", attrs: { blockId: null }, content: [{ type: "text", text: "x" }] }))).toThrow("blockId missing");
    // An empty paragraph with an id is a row.
    expect(docToBlocks(docOf({ type: "paragraph", attrs: { blockId: "keep", dir: "auto" } }))).toHaveLength(1);
    // The placeholder next to anything else is a node without an id.
    expect(() => docToBlocks(docOf({ type: "paragraph", attrs: { blockId: null } }, para("x", { blockId: "a" })))).toThrow("blockId missing");
    // A heading without an id is not the placeholder.
    expect(() => docToBlocks(docOf({ type: "heading", attrs: { level: 1, blockId: null } }))).toThrow("blockId missing");
  });

  it("is idempotent: converting the output again changes nothing", () => {
    const first = docToBlocks(blocksToDoc(buildMixedPage(126)));
    expect(docToBlocks(blocksToDoc(first))).toStrictEqual(first);
  });
});

describe("schema validity", () => {
  it("rejects documents the schema does not allow", () => {
    const bad = (json: unknown) => () => pageDocSchema.nodeFromJSON(json).check();
    // doc needs at least one block
    expect(bad({ type: "doc", content: [] })).toThrow();
    // a toggle needs a summary and a body
    expect(bad(docOf({ type: "toggle", content: [{ type: "toggleBody" }] }))).toThrow();
    // a column list needs columns
    expect(bad(docOf({ type: "columnList", content: [{ type: "paragraph" }] }))).toThrow();
    // islands and equations are atoms
    expect(bad(docOf({ type: "island", attrs: { blockType: "embed" }, content: [para("x")] }))).toThrow();
    // a column is not a top-level block
    expect(bad(docOf({ type: "column" }))).toThrow();
  });

  it("accepts a nested island inside a column without a block id", () => {
    const doc = docOf({
      type: "columnList",
      attrs: { blockId: "cl" },
      content: [
        { type: "column", content: [{ type: "island", attrs: { blockType: "embed", content: null, props: { sourceId: "x" } } }] },
        { type: "column" },
      ],
    });
    expect(() => pageDocSchema.nodeFromJSON(doc).check()).not.toThrow();
  });

  it("holds inline mentions with a kind, an id and a label", () => {
    const b = block("m", "paragraph", {
      type: "paragraph",
      content: [
        { type: "text", text: "Ping " },
        { type: "mention", attrs: { kind: "user", id: "u1", label: "Ann" } },
      ],
    });
    const pm = pageDocSchema.nodeFromJSON(blockToNode(b));
    pm.check();
    expect(nodeToBlock(pm.toJSON() as DocNode)).toStrictEqual(b);
  });
});

describe("hostile and unusual documents", () => {
  it("refuses a node the schema does not know instead of storing it", () => {
    expect(() => nodeToBlock({ type: "paragraph", attrs: { blockId: "a" }, content: [{ type: "weird" }] })).toThrow();
    expect(() => nodeToBlock({ type: "weird", attrs: { blockId: "a" } })).toThrow(/top-level/);
    expect(() => nodeToBlock({ type: "paragraph", attrs: { blockId: "a" }, content: [{ type: "text", text: "x", marks: [{ type: "weird" }] }] })).toThrow();
  });

  it("keeps a text's marks in the schema's order, whatever order they arrive in", () => {
    const marks = (...types: string[]) => types.map((type) => (type === "link" ? { type, attrs: { href: "https://example.test" } } : { type }));
    const node = (list: ReturnType<typeof marks>): DocNode => ({
      type: "paragraph",
      attrs: { blockId: "m" },
      content: [{ type: "text", text: "x", marks: list }],
    });
    const stored = (b: CanonicalBlock) => ((b.content as DocNode).content?.[0] as DocNode).marks?.map((m) => m.type);
    expect(stored(nodeToBlock(node(marks("italic", "bold", "link"))))).toEqual(["link", "bold", "italic"]);
    const pm = pageDocSchema.nodeFromJSON(blockToNode(nodeToBlock(node(marks("italic", "bold", "link")))));
    expect(() => pm.check()).not.toThrow();
  });

  it("drops link attributes other than href", () => {
    const node: DocNode = {
      type: "paragraph",
      attrs: { blockId: "m" },
      content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "https://example.test", target: "_self", rel: "x", class: "y" } }] }],
    };
    const text = ((nodeToBlock(node).content as DocNode).content?.[0] as DocNode).marks;
    expect(text).toStrictEqual([{ type: "link", attrs: { href: "https://example.test" } }]);
  });

  it("gives a mention its label as text and as HTML, with the attributes Tiptap's mention needs left out", () => {
    const mention = pageDocSchema.nodeFromJSON({ type: "mention", attrs: { kind: "page", id: "p1", label: "Plan" } });
    const spec = pageDocSchema.nodes.mention?.spec as { toText?: (args: { node: typeof mention }) => string; toDOM?: (node: typeof mention) => unknown };
    expect(spec.toText?.({ node: mention })).toBe("@Plan");
    expect(JSON.stringify(spec.toDOM?.(mention))).toContain('"data-id":"p1"');
    expect(Object.keys(mention.attrs).sort()).toEqual(["id", "kind", "label"]);
  });

  it("converts the largest production page in time in proportion to its blocks", () => {
    expect(docToBlocks(blocksToDoc(buildMixedPage(126)))).toHaveLength(126);
    expectInProportion("126 blocks", buildMixedPage, (page) => docToBlocks(blocksToDoc(page)), 126);
  });
});

describe("link safety", () => {
  const link = (href: unknown) => ({ type: "link", attrs: { href } });
  const withLink = (href: unknown): DocNode => ({
    type: "paragraph",
    content: [{ type: "text", text: "click", marks: [link(href)] }, { type: "text", text: " tail" }],
  });

  it("keeps every target Task 2's parser accepts", () => {
    for (const href of [
      "https://example.test/a?b=1",
      "http://example.test",
      "HTTPS://EXAMPLE.TEST",
      "mailto:a@example.test",
      "tel:+123",
      "/relative/path",
      "//protocol.relative.test/x",
      "./sibling",
      "../up",
      "#anchor",
    ]) {
      const b = block("l", "paragraph", withLink(href));
      expect(nodeToBlock(blockToNode(b)), href).toStrictEqual(b);
    }
  });

  it("removes a link mark whose target is not safe, in both directions, and keeps the text", () => {
    for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,x", "vbscript:x", "ftp://x", "", null, 5]) {
      const unsafe = block("l", "paragraph", withLink(href));
      // The two runs are left with the same marks (none), so they are stored as one run, as the live document keeps them (Task 10 fix round 4).
      const clean = block("l", "paragraph", { type: "paragraph", content: [{ type: "text", text: "click tail" }] });
      // stored → document
      const node = blockToNode(unsafe);
      expect(JSON.stringify(node), String(href)).not.toContain('"link"');
      // document → stored (what a hostile client could send through the live document)
      const hostile: DocNode = { ...withLink(href), attrs: { blockId: "l", dir: "auto" } };
      expect(nodeToBlock(hostile), String(href)).toStrictEqual(clean);
    }
  });

  it("removes unsafe links nested deep in a toggle, a list and a table, and from other marks' neighbours", () => {
    const hostile: DocNode = {
      type: "toggle",
      attrs: { blockId: "t" },
      content: [
        { type: "toggleSummary", content: [{ type: "text", text: "s", marks: [link("javascript:1"), { type: "bold" }] }] },
        {
          type: "toggleBody",
          content: [
            {
              type: "bulletList",
              content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "i", marks: [link("data:x")] }] }] }],
            },
          ],
        },
      ],
    };
    const out = nodeToBlock(hostile);
    expect(JSON.stringify(out.content)).not.toContain('"link"');
    expect(JSON.stringify(out.content)).toContain('"bold"');
    expect(JSON.stringify(out.content)).toContain('"i"');
  });

  it("cannot make the schema check fail on the href (Tiptap 2.27 passes no attribute validator), so conversion is the guard", () => {
    // Documented limitation: PM would need `validate` on the mark attribute; Tiptap cannot forward it.
    const pm = pageDocSchema.nodeFromJSON(docOf({ ...withLink("javascript:alert(1)"), attrs: { blockId: "x" } }));
    expect(() => pm.check()).not.toThrow();
    expect(docToBlocks(pm.toJSON() as PageDocJSON)[0]?.content).not.toHaveProperty("content.0.marks");
  });

  it("leaves island content alone even when it holds a javascript: string", () => {
    const b = block("i", "embed", { href: "javascript:alert(1)", marks: [{ type: "link", attrs: { href: "javascript:1" } }] }, { url: "javascript:2" });
    expect(nodeToBlock(blockToNode(b))).toStrictEqual(b);
  });

  it("renders unsafe targets as empty hrefs in the editor (isAllowedUri)", () => {
    const linkExt = pageDocExtensions().find((e) => e.name === "link");
    const isAllowedUri = (linkExt?.options as { isAllowedUri: (url: string, ctx: unknown) => boolean }).isAllowedUri;
    expect(isAllowedUri("javascript:alert(1)", {})).toBe(false);
    expect(isAllowedUri("https://example.test", {})).toBe(true);
    expect(isAllowedUri("#x", {})).toBe(true);
  });
});

describe("production fixtures carry their ids and order through a page", () => {
  it("round-trips one page holding every production fixture", () => {
    const rows = productionFixtures.map((f, i) => ({ ...f.raw, id: `pf-${i}` }));
    const expected = productionFixtures.map((f, i) => ({ ...f.expected, id: `pf-${i}` }));
    expect(docToBlocks(blocksToDoc(rows))).toStrictEqual(expected);
  });
});

describe("fix round 1", () => {
  /** A one-paragraph document wrapped by a real editing command; the wrapper gets the id the editor would give it. */
  function wrapped(command: "bulletList" | "blockquote" | "callout"): DocNode {
    const start = pageDocSchema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "p1", dir: "rtl", props: { variant: "x" } },
          content: [{ type: "text", text: "inside" }],
        },
      ],
    });
    let state = EditorState.create({ schema: pageDocSchema, doc: start });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
    const type = pageDocSchema.nodes[command];
    if (!type) throw new Error(`no ${command} node`);
    const run = command === "bulletList" ? wrapInList(type) : wrapIn(type);
    let next: EditorState | undefined;
    const applicable = run(state, (tr) => {
      next = state.apply(tr);
    });
    expect(applicable).toBe(true);
    const json = (next as EditorState).doc.toJSON() as PageDocJSON;
    const top = json.content[0] as DocNode;
    return { ...top, attrs: { ...top.attrs, blockId: "w1" } };
  }

  function editorAttrsBelowTop(node: DocNode, depth = 0, found: string[] = []): string[] {
    if (depth > 0 && node.type !== "island") {
      for (const key of ["blockId", "dir", "props"]) if (node.attrs && key in node.attrs) found.push(`${node.type}.${key}`);
    }
    for (const child of node.content ?? []) editorAttrsBelowTop(child, depth + 1, found);
    return found;
  }

  for (const [command, type] of [
    ["bulletList", "bulletListItem"],
    ["blockquote", "quote"],
    ["callout", "callout"],
  ] as const) {
    it(`strips blockId, dir and props from nodes below the top level: a paragraph wrapped in a ${command}`, () => {
      const node = wrapped(command);
      // The wrap really left the editor attributes on the inner paragraph.
      expect(editorAttrsBelowTop(node).length).toBeGreaterThan(0);
      const block = nodeToBlock(node);
      expect(block.type).toBe(type);
      expect(editorAttrsBelowTop(block.content as DocNode)).toEqual([]);
      expect(isCanonical(block)).toBe(true);
      // And what is stored builds a document again.
      pageDocSchema.nodeFromJSON(blockToNode(block)).check();
    });
  }

  it("strips them from stored content on the way into the document too", () => {
    const b = block("q", "quote", {
      type: "blockquote",
      content: [{ type: "paragraph", attrs: { blockId: "old", dir: "rtl", props: { a: 1 } }, content: [{ type: "text", text: "x" }] }],
    });
    expect(editorAttrsBelowTop(blockToNode(b))).toEqual([]);
  });

  it("leaves the attributes of a nested island alone", () => {
    const nested: DocNode = { type: "island", attrs: { blockType: "embed", content: { blockId: "keep" }, props: { dir: "rtl", props: 1 } } };
    const node: DocNode = { type: "toggle", attrs: { blockId: "t" }, content: [{ type: "toggleSummary" }, { type: "toggleBody", content: [nested] }] };
    const body = (nodeToBlock(node).content as DocNode).content?.[1] as DocNode;
    expect(body.content?.[0]?.attrs).toStrictEqual({ blockType: "embed", content: { blockId: "keep" }, props: { dir: "rtl", props: 1 } });
  });

  it("refuses an island whose blockType is not an island type", () => {
    const island = (blockType: unknown): DocNode => ({ type: "island", attrs: { blockId: "i", blockType, content: { a: 1 }, props: {} } });
    for (const blockType of ["heading", "paragraph", "callout", "columnList", "table", "toggle", "", undefined, null, 5]) {
      expect(() => nodeToBlock(island(blockType)), String(blockType)).toThrow(/blockType/);
    }
    // Every real island type and an unknown one are fine.
    for (const blockType of ["embed", "button", "whiteboard", "column", "mystery"]) {
      expect(nodeToBlock(island(blockType)).type).toBe(blockType);
    }
  });

  it("refuses a nested island whose blockType is not an island type", () => {
    const node = (blockType: unknown): DocNode => ({
      type: "toggle",
      attrs: { blockId: "t" },
      content: [{ type: "toggleSummary" }, { type: "toggleBody", content: [{ type: "island", attrs: { blockType, content: null, props: {} } }] }],
    });
    for (const blockType of ["paragraph", "heading", "", undefined]) {
      expect(() => nodeToBlock(node(blockType)), String(blockType)).toThrow(/blockType/);
    }
    expect(() => nodeToBlock(node("embed"))).not.toThrow();
  });

  it("docToBlocks validates the document against the schema and throws instead of storing it", () => {
    const emptyCallout = docOf({ type: "callout", attrs: { blockId: "c" } });
    expect(() => docToBlocks(emptyCallout)).toThrow();
    expect(() => docToBlocks(docOf({ type: "toggle", attrs: { blockId: "t" }, content: [{ type: "toggleBody" }] }))).toThrow();
    expect(() => docToBlocks({ type: "doc", content: [] })).toThrow();
    // The same documents without the defect convert.
    expect(docToBlocks(docOf({ type: "callout", attrs: { blockId: "c" }, content: [{ type: "paragraph" }] }))).toHaveLength(1);
  });

  it("round-trips a stored prop named __proto__", () => {
    const props = JSON.parse('{"__proto__":{"polluted":true},"variant":"info","icon":"i","color":"red"}') as Record<string, unknown>;
    const b = block("pr", "callout", { type: "callout", content: [para("x")] }, props);
    expect(Object.keys(b.props)).toContain("__proto__");
    const back = nodeToBlock(blockToNode(b));
    expect(Object.keys(back.props)).toContain("__proto__");
    expect(back).toStrictEqual(b);
    const viaSchema = nodeToBlock(pageDocSchema.nodeFromJSON(blockToNode(b)).toJSON() as DocNode);
    expect(Object.keys(viaSchema.props)).toContain("__proto__");
    expect(viaSchema).toStrictEqual(b);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Also inside the data of a nested island, which `rebuild` copies attribute by attribute.
    const data = JSON.parse('{"__proto__":{"x":1},"k":2}') as Record<string, unknown>;
    const toggle = block("t", "toggle", {
      type: "toggle",
      content: [{ type: "toggleSummary" }, { type: "toggleBody", content: [{ type: "island", attrs: { blockType: "embed", content: data, props: {} } }] }],
    });
    const stored = nodeToBlock(blockToNode(toggle)).content as DocNode;
    const island = stored.content?.[1]?.content?.[0] as DocNode;
    expect(Object.keys(island.attrs?.content as Record<string, unknown>)).toContain("__proto__");
    expect(nodeToBlock(blockToNode(toggle))).toStrictEqual(toggle);
  });
});

describe("a code block that names no language (T093)", () => {
  const node = (language: string | null) => ({
    type: "codeBlock",
    attrs: { blockId: "c1", dir: "auto", language },
    content: [{ type: "text", text: "x = 1" }],
  });

  it("is stored with the default language, which is what the normaliser reads it as", () => {
    const stored = nodeToBlock(node(null));
    expect(stored.props["language"]).toBe("plaintext");
    expect(normalizeBlock(stored)).toEqual(stored);
    expect(isCanonical(stored)).toBe(true);
  });

  it("a named language is stored as named", () => {
    expect(nodeToBlock(node("ts")).props["language"]).toBe("ts");
    expect(nodeToBlock(node("plaintext")).props["language"]).toBe("plaintext");
  });
});
