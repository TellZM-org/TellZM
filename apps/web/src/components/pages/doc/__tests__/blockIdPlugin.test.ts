/**
 * T020 — block ids in the browser editor (research.md R-D1).
 *
 * The web id plugin must give every top-level node an id by the same rule as
 * the package's `repairTopLevelIds` (the server's repair of the live document),
 * in the same transaction as the edit, and must leave a transaction that came
 * from a remote Yjs update alone.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Editor, Extension } from "@tiptap/core";
import type { Extensions } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Node as PMNode } from "@tiptap/pm/model";
import { ySyncPluginKey } from "y-prosemirror";
import * as Y from "yjs";
import {
  OPAQUE_BLOCK_TYPE,
  Y_FRAGMENT,
  docToBlocks,
  docToYDoc,
  pageDocExtensions,
  repairTopLevelIds,
  topLevelBlockIds,
} from "@axon/page-doc";
import type { DocNode, PageDocJSON } from "@axon/page-doc";
import { history, undo, undoDepth } from "@tiptap/pm/history";
import { blockIdPlugin } from "../blockIdPlugin";

const NEW_ID = /^b_[0-9a-f]{24}$/;

const editors: Editor[] = [];

// jsdom has no ClipboardEvent; ProseMirror's pasteHTML makes one when it is given none.
beforeAll(() => {
  if (typeof globalThis.ClipboardEvent === "undefined") {
    class TestClipboardEvent extends Event {
      readonly clipboardData = null;
    }
    Object.defineProperty(globalThis, "ClipboardEvent", { value: TestClipboardEvent, configurable: true });
  }
});

afterEach(() => {
  while (editors.length > 0) editors.pop()?.destroy();
  document.body.innerHTML = "";
});

function paragraph(id: string | null, text?: string, attrs: Record<string, unknown> = {}): DocNode {
  const node: DocNode = { type: "paragraph", attrs: { blockId: id, ...attrs } };
  if (text !== undefined) node.content = [{ type: "text", text }];
  return node;
}

function island(id: string | null, blockType: string, content: unknown, props: unknown): DocNode {
  return { type: "island", attrs: { blockId: id, blockType, content, props } };
}

function doc(...content: DocNode[]): PageDocJSON {
  return { type: "doc", content };
}

/** A deterministic id source: the given ids first, then n1, n2, ... */
function sequence(first: string[] = []): () => string {
  const queue = [...first];
  let n = 0;
  return () => queue.shift() ?? `n${++n}`;
}

function makeEditor(content: PageDocJSON, extensions: Extensions = [blockIdPlugin]): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({ element, extensions: [...pageDocExtensions(), ...extensions], content });
  editors.push(editor);
  return editor;
}

/** Tiptap emits `create` (and so runs `onCreate`) on the next macrotask. */
async function created(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function idOf(node: PMNode): string | null {
  const id: unknown = node.attrs.blockId;
  return typeof id === "string" && id !== "" ? id : null;
}

function topIds(editor: Editor): (string | null)[] {
  const ids: (string | null)[] = [];
  editor.state.doc.forEach((node) => ids.push(idOf(node)));
  return ids;
}

function topTexts(editor: Editor): string[] {
  const texts: string[] = [];
  editor.state.doc.forEach((node) => texts.push(node.textContent));
  return texts;
}

function pressKey(editor: Editor, key: string): void {
  editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

/** What a copy of the top-level nodes `from..to` (indexes) puts on the clipboard, as PM writes it. */
/** The document as the save sends it. */
function storedForm(editor: Editor): PageDocJSON {
  return { type: "doc", content: editor.state.doc.toJSON().content };
}

/** The `blockType` of every island in the document, at any depth, in document order. */
function islandTypes(current: PMNode): string[] {
  const types: string[] = [];
  current.descendants((node) => {
    if (node.type.name === "island") types.push(String(node.attrs.blockType));
  });
  return types;
}

function copiedHtml(editor: Editor, from: number, to: number): string {
  const nodes: PMNode[] = [];
  editor.state.doc.forEach((node, _offset, index) => {
    if (index >= from && index <= to) nodes.push(node);
  });
  const { dom } = editor.view.serializeForClipboard(new Slice(Fragment.fromArray(nodes), 0, 0));
  return dom.innerHTML;
}

describe("blockIdPlugin", () => {
  it("gives pasted copies of two blocks new ids and leaves the originals' ids", async () => {
    const editor = makeEditor(doc(paragraph("a", "one"), paragraph("b", "two"), paragraph("c", "three")));
    await created();
    const html = copiedHtml(editor, 1, 2);
    expect(html).toContain('data-block-id="b"');

    // Paste at the very start, above the originals: a first-in-order rule alone would hand the
    // pasted copies the originals' ids.
    editor.commands.setTextSelection(1);
    editor.view.pasteHTML(html);

    const ids = topIds(editor);
    const texts = topTexts(editor);
    expect(texts.filter((t) => t === "two")).toHaveLength(2);
    expect(texts.filter((t) => t === "three")).toHaveLength(2);
    // The originals keep their ids and their place relative to each other.
    expect(ids.filter((id) => id === "a")).toHaveLength(1);
    expect(ids.filter((id) => id === "b")).toHaveLength(1);
    expect(ids.filter((id) => id === "c")).toHaveLength(1);
    expect(texts[ids.indexOf("b")]).toBe("two");
    expect(texts[ids.indexOf("c")]).toBe("three");
    // Every other top-level node got a new id; no id appears twice.
    const fresh = ids.filter((id) => id !== "a" && id !== "b" && id !== "c");
    expect(fresh.length).toBeGreaterThanOrEqual(2);
    for (const id of fresh) expect(id).toMatch(NEW_ID);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives blocks pasted from another page new ids even when their ids are unique here", async () => {
    // The other page's editor copies two of its blocks.
    const other = makeEditor(doc(paragraph("other-1", "from"), paragraph("other-2", "elsewhere")));
    await created();
    const html = copiedHtml(other, 0, 1);
    expect(html).toContain('data-block-id="other-1"');

    const editor = makeEditor(doc(paragraph("a", "one")));
    await created();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.pasteHTML(html);

    const ids = topIds(editor);
    expect(ids).toContain("a");
    expect(ids).not.toContain("other-1");
    expect(ids).not.toContain("other-2");
    expect(topTexts(editor)).toEqual(expect.arrayContaining(["from", "elsewhere"]));
    for (const id of ids.filter((id) => id !== "a")) expect(id).toMatch(NEW_ID);
  });

  it("gives a cut and pasted block a new id: a paste cannot be told from a paste of another page's copy", async () => {
    const editor = makeEditor(doc(paragraph("a", "one"), paragraph("b", "two")));
    await created();
    const html = copiedHtml(editor, 1, 1);
    // Cut: the block leaves the document, so its id is free again.
    editor.view.dispatch(editor.state.tr.delete(editor.state.doc.child(0).nodeSize, editor.state.doc.content.size).setMeta("uiEvent", "cut"));
    editor.commands.setTextSelection(1);
    editor.view.pasteHTML(html);

    const ids = topIds(editor);
    expect(topTexts(editor)).toContain("two");
    expect(ids).not.toContain("b");
    expect(ids).toContain("a");
    for (const id of ids.filter((id) => id !== "a")) expect(id).toMatch(NEW_ID);
  });

  it("keeps the ids of blocks dragged inside the editor, and a drag always moves", async () => {
    const editor = makeEditor(doc(paragraph("a", "one"), paragraph("b", "two"), paragraph("c", "three")));
    await created();
    const { view } = editor;
    const moved = editor.state.doc.child(2);
    const slice = new Slice(Fragment.from(moved), 0, 0);
    // What ProseMirror does on a drop of its own drag: the slice through transformPasted while
    // `view.dragging` holds it, then one transaction that deletes the source and inserts the slice.
    view.dragging = { slice, move: true };
    let dropped = slice;
    view.someProp("transformPasted", (f) => {
      dropped = f(dropped, view, false);
    });
    let copies: boolean | undefined;
    view.someProp("dragCopies", (f) => {
      copies = f(new MouseEvent("drop", { altKey: true, ctrlKey: true }) as DragEvent);
    });
    const start = editor.state.doc.content.size - moved.nodeSize;
    const tr = editor.state.tr.delete(start, editor.state.doc.content.size).insert(0, dropped.content).setMeta("uiEvent", "drop");
    view.dispatch(tr);
    view.dragging = null;

    expect(copies).toBe(false);
    expect(topTexts(editor)).toEqual(["three", "one", "two"]);
    expect(topIds(editor)).toEqual(["c", "a", "b"]);
  });

  it("gives blocks dropped from outside the editor new ids", async () => {
    const editor = makeEditor(doc(paragraph("a", "one")));
    await created();
    const outside = editor.schema.nodes.paragraph!.create({ blockId: "from-elsewhere" }, editor.schema.text("dropped"));
    let slice = new Slice(Fragment.from(outside), 0, 0);
    expect(editor.view.dragging).toBeNull();
    editor.view.someProp("transformPasted", (f) => {
      slice = f(slice, editor.view, false);
    });
    editor.view.dispatch(editor.state.tr.insert(0, slice.content).setMeta("uiEvent", "drop"));

    const [dropped, original] = topIds(editor);
    expect(dropped).toMatch(NEW_ID);
    expect(original).toBe("a");
  });

  it("strips ids from a pasted slice that carries them, so the originals keep theirs", async () => {
    const editor = makeEditor(doc(paragraph("a", "one"), paragraph("b", "two"), paragraph("c", "three")));
    await created();
    const nodes = [editor.state.doc.child(1), editor.state.doc.child(2)];
    let slice = new Slice(Fragment.fromArray(nodes), 0, 0);
    editor.view.someProp("transformPasted", (f) => {
      slice = f(slice, editor.view, false);
    });
    const tr = editor.state.tr.insert(0, slice.content).setMeta("paste", true).setMeta("uiEvent", "paste");
    editor.view.dispatch(tr);

    const ids = topIds(editor);
    expect(topTexts(editor)).toEqual(["two", "three", "one", "two", "three"]);
    expect(ids.slice(2)).toEqual(["a", "b", "c"]);
    expect(ids[0]).toMatch(NEW_ID);
    expect(ids[1]).toMatch(NEW_ID);
  });

  it("gives a pasted or duplicated island a new id and keeps its content and props", async () => {
    const content = { columns: [{ blocks: [] }] };
    const props = { sourceType: "base_table", sourceId: "t1", viewConfig: { layout: "table" } };
    const editor = makeEditor(doc(paragraph("a", "one"), island("isl", "embed", content, props)));
    await created();

    // Paste a copy of the island from the clipboard.
    const html = copiedHtml(editor, 1, 1);
    editor.commands.setTextSelection(1);
    editor.view.pasteHTML(html);
    // Duplicate it: a copy inserted right after the original.
    const original = editor.state.doc.lastChild as PMNode;
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, original.copy(original.content)));

    const islands: PMNode[] = [];
    editor.state.doc.forEach((node) => {
      if (node.type.name === "island") islands.push(node);
    });
    expect(islands).toHaveLength(3);
    const ids = islands.map(idOf);
    expect(ids.filter((id) => id === "isl")).toHaveLength(1);
    expect(new Set(ids).size).toBe(3);
    for (const node of islands) {
      expect(node.attrs.blockType).toBe("embed");
      expect(node.attrs.content).toEqual(content);
      expect(node.attrs.props).toEqual(props);
    }
    // The original is the one still holding the id, and it has not moved past its duplicate.
    const order = topIds(editor);
    expect(order.indexOf("isl")).toBeLessThan(order.length - 1);
  });

  it("keeps the id on the first half when Enter splits a paragraph and gives the second half a new one", async () => {
    const editor = makeEditor(doc(paragraph("a", "Hello world")));
    await created();
    editor.commands.setTextSelection(1 + "Hello".length);
    pressKey(editor, "Enter");

    expect(topTexts(editor)).toEqual(["Hello", " world"]);
    const [first, second] = topIds(editor);
    expect(first).toBe("a");
    expect(second).toMatch(NEW_ID);
  });

  it("keeps the previous block's id when Backspace at the start of a paragraph joins it", async () => {
    const editor = makeEditor(doc(paragraph("a", "One"), paragraph("b", "Two")));
    await created();
    // Start of the second paragraph: after the first paragraph (5) and its own opening token.
    editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
    pressKey(editor, "Backspace");

    expect(topTexts(editor)).toEqual(["OneTwo"]);
    expect(topIds(editor)).toEqual(["a"]);
  });

  it("drops pasted islands no writer accepts (no type, or a copied opaque row) at the top level", async () => {
    const editor = makeEditor(doc(paragraph("a", "one")));
    await created();
    const html =
      '<p>kept</p>' +
      '<div data-island=""></div>' +
      '<div data-island="" data-block-type="page-live:opaque" data-block-id="row-of-this-page"></div>' +
      '<div data-island="" data-block-type="button" data-props="{&quot;label&quot;:&quot;Go&quot;}"></div>';
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.pasteHTML(html);

    expect(islandTypes(editor.state.doc)).toEqual(["button"]);
    expect(editor.state.doc.textContent).toContain("kept");
    expect(() => docToBlocks(storedForm(editor))).not.toThrow();
  });

  it("drops pasted islands no writer accepts inside a column and a toggle, leaving valid blocks", async () => {
    const source = makeEditor(
      doc(
        {
          type: "columnList",
          attrs: { blockId: "cl", props: { ratio: "1:1" } },
          content: [
            { type: "column", content: [island(null, "", null, null)] },
            { type: "column", content: [island(null, OPAQUE_BLOCK_TYPE, null, null), paragraph(null, "beside")] },
          ],
        },
        {
          type: "toggle",
          attrs: { blockId: "tg" },
          content: [{ type: "toggleSummary", content: [{ type: "text", text: "More" }] }, { type: "toggleBody", content: [island(null, "", null, null)] }],
        },
      ),
      [],
    );
    const html = copiedHtml(source, 0, 1);
    const editor = makeEditor(doc(paragraph("a", "one")));
    await created();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.pasteHTML(html);

    expect(islandTypes(editor.state.doc)).toEqual([]);
    const names: string[] = [];
    editor.state.doc.forEach((node) => names.push(node.type.name));
    expect(names).toContain("columnList");
    expect(names).toContain("toggle");
    expect(editor.state.doc.textContent).toContain("beside");
    expect(() => editor.state.doc.check()).not.toThrow();
    expect(() => docToBlocks(storedForm(editor))).not.toThrow();
  });

  it("gives a column or toggle body that lost every pasted block one empty paragraph (M11)", async () => {
    const source = makeEditor(
      doc(
        {
          type: "columnList",
          attrs: { blockId: "cl", props: { ratio: "1:1" } },
          content: [
            { type: "column", content: [island(null, "", null, null)] },
            { type: "column", content: [paragraph(null, "beside")] },
          ],
        },
        {
          type: "toggle",
          attrs: { blockId: "tg" },
          content: [{ type: "toggleSummary", content: [{ type: "text", text: "More" }] }, { type: "toggleBody", content: [island(null, OPAQUE_BLOCK_TYPE, null, null)] }],
        },
      ),
      [],
    );
    const html = copiedHtml(source, 0, 1);
    const editor = makeEditor(doc(paragraph("a", "one")));
    await created();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.pasteHTML(html);

    const emptied: { name: string; children: string[] }[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === "column" || node.type.name === "toggleBody") {
        const children: string[] = [];
        node.forEach((child) => children.push(`${child.type.name}:${child.textContent}`));
        emptied.push({ name: node.type.name, children });
      }
    });
    expect(emptied).toEqual([
      { name: "column", children: ["paragraph:"] },
      { name: "column", children: ["paragraph:beside"] },
      { name: "toggleBody", children: ["paragraph:"] },
    ]);
    expect(() => editor.state.doc.check()).not.toThrow();
    expect(() => docToBlocks(storedForm(editor))).not.toThrow();
  });

  it("changes nothing, not even the selected text, when a paste holds nothing usable (M12)", async () => {
    const editor = makeEditor(doc(paragraph("a", "keep this text")));
    await created();
    const before = editor.state.doc;
    // Select "this".
    editor.commands.setTextSelection({ from: 6, to: 10 });
    expect(editor.state.doc.textBetween(6, 10)).toBe("this");
    editor.view.pasteHTML(
      '<div data-island=""></div><div data-island="" data-block-type="page-live:opaque" data-block-id="row-of-this-page"></div>',
    );

    expect(editor.state.doc.eq(before)).toBe(true);
    expect(editor.state.selection.from).toBe(6);
    expect(editor.state.selection.to).toBe(10);

    // A paste with something usable in it still replaces the selection.
    editor.view.pasteHTML("<p>that</p>");
    expect(editor.state.doc.textContent).toBe("keep that text");
  });

  it("keeps the ids given when the page is loaded out of the undo history", async () => {
    const History = Extension.create({ name: "testHistory", addProseMirrorPlugins: () => [history()] });
    const editor = makeEditor(doc(paragraph("a", "one"), paragraph(null, "two")), [blockIdPlugin, History]);
    await created();
    expect(topIds(editor)[1]).toMatch(NEW_ID);
    expect(undoDepth(editor.state)).toBe(0);
    expect(undo(editor.state, editor.view.dispatch)).toBe(false);
    expect(topIds(editor)[1]).toMatch(NEW_ID);
  });

  it("gives a top-level node without an id a new one, on load and after an edit", async () => {
    const editor = makeEditor(doc(paragraph("a", "one"), paragraph(null, "two")));
    await created();
    const [, loaded] = topIds(editor);
    expect(loaded).toMatch(NEW_ID);

    const inserted = editor.schema.nodes.paragraph!.create({ blockId: null }, editor.schema.text("three"));
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, inserted));
    const ids = topIds(editor);
    expect(ids).toHaveLength(3);
    expect(ids[2]).toMatch(NEW_ID);
    expect(new Set(ids).size).toBe(3);
  });

  it("leaves the empty-page placeholder without an id until something is typed into it", async () => {
    const editor = makeEditor(doc(paragraph(null)));
    await created();
    expect(topIds(editor)).toEqual([null]);

    // A change that leaves the placeholder exactly as it is: still no id.
    editor.view.dispatch(editor.state.tr.insertText("", 1));
    expect(topIds(editor)).toEqual([null]);

    editor.commands.setTextSelection(1);
    editor.commands.insertContent("x");
    const [id] = topIds(editor);
    expect(id).toMatch(NEW_ID);
  });

  it("lets the first node in document order keep an id two nodes share", async () => {
    const editor = makeEditor(doc(paragraph("a", "first"), paragraph("b", "middle"), paragraph("a", "second")));
    await created();
    const ids = topIds(editor);
    expect(ids[0]).toBe("a");
    expect(ids[1]).toBe("b");
    expect(ids[2]).toMatch(NEW_ID);
  });

  it("leaves a transaction marked as coming from Yjs untouched", async () => {
    const editor = makeEditor(doc(paragraph("a", "one")));
    await created();
    const inserted = editor.schema.nodes.paragraph!.create({ blockId: null }, editor.schema.text("remote"));
    const tr = editor.state.tr.insert(editor.state.doc.content.size, inserted).setMeta(ySyncPluginKey, { isChangeOrigin: true });
    editor.view.dispatch(tr);
    expect(topIds(editor)).toEqual(["a", null]);

    // The same change made locally gets an id.
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, inserted));
    const ids = topIds(editor);
    expect(ids[2]).toMatch(NEW_ID);
  });

  it("does not rewrite a remote Yjs update that reaches a collaborative editor", async () => {
    const shared = docToYDoc(doc(paragraph("a", "one")));
    const editor = makeEditor(doc(paragraph(null)), [
      Collaboration.configure({ document: shared, field: Y_FRAGMENT }),
      blockIdPlugin,
    ]);
    await created();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(topIds(editor)).toEqual(["a"]);

    // Another client adds a paragraph without an id (a race the server repairs).
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(shared));
    const element = new Y.XmlElement("paragraph");
    element.insert(0, [new Y.XmlText("remote")]);
    other.getXmlFragment(Y_FRAGMENT).insert(1, [element]);
    Y.applyUpdate(shared, Y.encodeStateAsUpdate(other, Y.encodeStateVector(shared)), "remote");

    expect(topTexts(editor)).toEqual(["one", "remote"]);
    expect(topIds(editor)).toEqual(["a", null]);
    expect(topLevelBlockIds(shared)).toEqual(["a", null]);
  });

  describe("follows the package's repairTopLevelIds on the same documents", () => {
    const cases: { name: string; doc: PageDocJSON; ids?: string[] }[] = [
      { name: "every id present and distinct", doc: doc(paragraph("a", "1"), paragraph("b", "2")) },
      { name: "one id missing in the middle", doc: doc(paragraph("a", "1"), paragraph(null, "2"), paragraph("b", "3")) },
      {
        name: "two ids each used twice",
        doc: doc(paragraph("a", "1"), paragraph("b", "2"), paragraph("a", "3"), paragraph("c"), paragraph("b", "5")),
      },
      { name: "the exact empty-page placeholder", doc: doc(paragraph(null)) },
      { name: "an empty paragraph that carries props", doc: doc(paragraph(null, undefined, { props: { variant: "x" } })) },
      { name: "an empty paragraph with a direction", doc: doc(paragraph(null, undefined, { dir: "rtl" })) },
      { name: "one paragraph with text and no id", doc: doc(paragraph(null, "text")) },
      { name: "one empty heading without an id", doc: doc({ type: "heading", attrs: { blockId: null, level: 2 } }) },
      { name: "empty-string ids", doc: doc(paragraph("", "x"), paragraph("", "y")) },
      { name: "two empty paragraphs without ids", doc: doc(paragraph(null), paragraph(null)) },
      {
        name: "islands sharing an id beside a node without one",
        doc: doc(island("i", "embed", null, {}), island("i", "button", null, { label: "Go" }), paragraph(null, "z")),
      },
      {
        name: "missing and repeated ids mixed",
        doc: doc(paragraph("a", "1"), paragraph(null, "2"), paragraph("a", "3"), paragraph(null, "4")),
      },
      {
        name: "an id source that first returns ids already on the page",
        doc: doc(paragraph("a", "1"), paragraph(null, "2"), paragraph("a", "3")),
        ids: ["a", "", "x1"],
      },
    ];

    function packageResult(content: PageDocJSON, ids?: string[]): (string | null)[] {
      const ydoc = docToYDoc(content);
      repairTopLevelIds(ydoc, sequence(ids), "test");
      return topLevelBlockIds(ydoc);
    }

    for (const { name, doc: content, ids } of cases) {
      it(`${name}: when the page is loaded`, async () => {
        const editor = makeEditor(content, [blockIdPlugin.configure({ newId: sequence(ids) })]);
        await created();
        expect(topIds(editor)).toEqual(packageResult(content, ids));
      });

      it(`${name}: when an edit produces it`, async () => {
        const editor = makeEditor(doc(paragraph("seed", "seed")), [blockIdPlugin.configure({ newId: sequence(ids) })]);
        await created();
        const replacement = editor.schema.nodeFromJSON(content);
        editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, replacement.content));
        expect(topIds(editor)).toEqual(packageResult(content, ids));
      });
    }
  });
});
