/**
 * T033 and T034 — the block menu, the block handle and pasted Markdown in the
 * page editor, from the keyboard.
 *
 * - "/" in an empty top-level paragraph opens a listbox of the block types;
 *   the arrow keys and Enter choose one, Escape closes it and keeps the "/".
 *   Replacing the paragraph keeps its id and its direction.
 * - The handle beside a block moves it with ArrowUp/ArrowDown, says so in a
 *   live message, and the block keeps its id; in a right-to-left block the
 *   gutter and the menu sit on the right.
 * - Pasted plain text (or HTML that is plain text in disguise) is read as
 *   Markdown; real HTML is not; a link the page may not hold loses its target;
 *   nothing pasted becomes an island.
 * - A drag of the editor's own block keeps its id with every paste plugin on.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import type { Slice } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/core";
import type { SaveDocumentInput } from "@axon/shared-types";
import type { PluginKey } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { endHandleDrag, startHandleDrag } from "../blockDrop";
import { blockIdPluginKey } from "../blockIdPlugin";
import { fileUploadKey } from "../fileUpload";
import { markdownPasteKey } from "../markdownPaste";
import { cursorAtStartOf, editorIn, nextTestUser, paste, pressKey, renderEditor, row, stubFetch, typeText, waitForEditor } from "./editorHarness";
import { stubLayout } from "./harness";

vi.mock("../../../../lib/socket", () => ({ getSocket: () => null }));
vi.mock("../../../../lib/navigate", () => ({ reloadPage: vi.fn(), assignLocation: vi.fn() }));
vi.mock("../../../../lib/upload", () => ({ uploadWorkspaceFile: vi.fn() }));

beforeAll(() => {
  stubLayout();
  if (typeof globalThis.ClipboardEvent === "undefined") {
    class TestClipboardEvent extends Event {
      readonly clipboardData = null;
    }
    Object.defineProperty(globalThis, "ClipboardEvent", { value: TestClipboardEvent, configurable: true });
  }
});

let net: ReturnType<typeof stubFetch>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  notifyManager.setScheduler((cb) => cb());
  net = stubFetch();
});

afterEach(async () => {
  cleanup();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  nextTestUser();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function open(blocks: Parameters<typeof renderEditor>[0]) {
  const rendered = renderEditor(blocks);
  const editor = await waitForEditor(rendered.container);
  await advance();
  return { ...rendered, editor };
}

function lastPut(): SaveDocumentInput {
  const puts = net.puts();
  const put = puts[puts.length - 1];
  if (put === undefined) throw new Error("no PUT");
  return put.body as SaveDocumentInput;
}

function topTypes(editor: Editor): string[] {
  const types: string[] = [];
  editor.state.doc.forEach((node) => types.push(node.type.name));
  return types;
}

function topIds(editor: Editor): unknown[] {
  const ids: unknown[] = [];
  editor.state.doc.forEach((node) => ids.push(node.attrs.blockId));
  return ids;
}

function combobox(): HTMLInputElement {
  const input = screen.getByRole("combobox", { name: "Insert a block" });
  if (!(input instanceof HTMLInputElement)) throw new Error("the filter is not an input");
  return input;
}

function activeOption(): string | null {
  const id = combobox().getAttribute("aria-activedescendant");
  return id === null ? null : document.getElementById(id)?.getAttribute("aria-label") ?? null;
}

describe("slash menu (T033)", () => {
  const withEmpty = () => [row("p1", "paragraph", { text: "Hello" }, 0), row("e1", "paragraph", "", 1)];

  it("opens on / in an empty paragraph as a listbox the keyboard drives, and replaces the paragraph keeping its id", async () => {
    const { editor } = await open(withEmpty());
    cursorAtStartOf(editor, "e1");
    typeText(editor, "/");
    await advance();
    expect(screen.getByRole("listbox", { name: "Blocks" })).toBeInTheDocument();
    expect(document.activeElement).toBe(combobox());
    expect(editor.state.doc.textContent).toBe("Hello");
    expect(screen.getAllByRole("option").length).toBeGreaterThanOrEqual(31);

    fireEvent.change(combobox(), { target: { value: "head" } });
    expect(activeOption()).toBe("Heading");
    fireEvent.keyDown(combobox(), { key: "ArrowDown" });
    fireEvent.keyDown(combobox(), { key: "ArrowUp" });
    expect(activeOption()).toBe("Heading");
    fireEvent.keyDown(combobox(), { key: "Enter" });
    await advance();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(topTypes(editor)).toEqual(["paragraph", "heading"]);
    expect(topIds(editor)).toEqual(["p1", "e1"]);
    await advance(2_000);
    expect(lastPut().blocks.map((b) => ("type" in b ? `${b.id}:${b.type}` : b.id))).toEqual(["p1:paragraph", "e1:heading"]);
  });

  it("closes on Escape and keeps the / as text", async () => {
    const { editor } = await open(withEmpty());
    cursorAtStartOf(editor, "e1");
    typeText(editor, "/");
    await advance();
    fireEvent.keyDown(combobox(), { key: "Escape" });
    await advance();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.state.doc.child(1).textContent).toBe("/");
  });

  it("does not open for / typed in a paragraph that has text", async () => {
    const { editor } = await open(withEmpty());
    cursorAtStartOf(editor, "p1");
    typeText(editor, "/");
    await advance();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.state.doc.child(0).textContent).toBe("/Hello");
  });

  it("the + control inserts the chosen block after the block, with a new id", async () => {
    const { editor } = await open(withEmpty());
    cursorAtStartOf(editor, "p1");
    editor.view.focus();
    // The gutter follows the selection's block.
    editor.commands.setTextSelection(2);
    await advance();
    fireEvent.click(screen.getByRole("button", { name: "Add a block below" }));
    await advance();
    fireEvent.change(combobox(), { target: { value: "divider" } });
    fireEvent.keyDown(combobox(), { key: "Enter" });
    await advance();
    expect(topTypes(editor)).toEqual(["paragraph", "horizontalRule", "paragraph"]);
    const ids = topIds(editor);
    expect(ids[0]).toBe("p1");
    expect(ids[1]).toMatch(/^b_[0-9a-f]{24}$/);
    expect(ids[2]).toBe("e1");
  });

  it("sits on the right of a right-to-left block, and the block keeps its direction", async () => {
    const { editor, container } = await open([row("r0", "paragraph", { text: "مرحبا" }, 0, { direction: "rtl" }), row("r1", "paragraph", "", 1, { direction: "rtl" })]);
    cursorAtStartOf(editor, "r1");
    editor.view.focus();
    typeText(editor, "/");
    await advance();
    expect(container.querySelector("[data-slash-menu]")?.getAttribute("data-side")).toBe("right");
    fireEvent.change(combobox(), { target: { value: "quote" } });
    fireEvent.keyDown(combobox(), { key: "Enter" });
    await advance();
    expect(editor.state.doc.child(1).type.name).toBe("blockquote");
    expect(editor.state.doc.child(1).attrs.dir).toBe("rtl");
    expect(container.querySelector("[data-block-gutter]")?.getAttribute("data-side")).toBe("right");
  });
});

describe("block handle (T033)", () => {
  const three = () => [row("a", "paragraph", { text: "one" }, 0), row("b", "paragraph", { text: "two" }, 1), row("c", "paragraph", { text: "three" }, 2)];

  it("moves the block with the arrow keys, announces it, and the block keeps its id", async () => {
    const { editor, container } = await open(three());
    editor.view.focus();
    editor.commands.setTextSelection(7); // inside "two"
    await advance();
    const handle = screen.getByRole("button", { name: "Move block" });
    expect(handle).toHaveAttribute("data-drag-handle");
    handle.focus();
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    await advance();
    expect(topIds(editor)).toEqual(["a", "c", "b"]);
    expect(container.querySelector("[aria-live='polite']:not([role])")?.textContent).toBe("Moved block to position 3 of 3.");
    // The handle stays with the moved block.
    fireEvent.keyDown(screen.getByRole("button", { name: "Move block" }), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Move block" }), { key: "ArrowUp" });
    await advance();
    expect(topIds(editor)).toEqual(["b", "a", "c"]);
    expect(container.querySelector("[aria-live='polite']:not([role])")?.textContent).toBe("Moved block to position 1 of 3.");
    await advance(2_000);
    expect(lastPut().blocks.map((b) => b.id)).toEqual(["b", "a", "c"]);
  });

  it("Mod-Shift-ArrowUp moves the block the cursor is in", async () => {
    const { editor } = await open(three());
    editor.commands.setTextSelection(13); // inside "three"
    pressKey(editor, "ArrowUp", { ctrlKey: true, shiftKey: true });
    expect(topIds(editor)).toEqual(["a", "c", "b"]);
  });
});

describe("pasted Markdown (T034)", () => {
  const one = () => [row("p1", "paragraph", "", 0)];

  it("turns pasted plain text into headings, lists, quotes, code and formatted text", async () => {
    const { editor } = await open(one());
    cursorAtStartOf(editor, "p1");
    paste(editor, {
      text: ["# Title", "", "- one", "- two", "  - nested", "", "1. first", "", "- [x] done", "", "> quoted", "", "```ts", "const a = 1;", "```", "", "---", "", "**bold** and [site](https://example.com)"].join("\n"),
    });
    await advance();
    expect(topTypes(editor)).toEqual(["heading", "bulletList", "orderedList", "taskList", "blockquote", "codeBlock", "horizontalRule", "paragraph"]);
    const json = JSON.stringify(editor.getJSON());
    expect(editor.state.doc.child(0).attrs.level).toBe(1);
    expect(editor.state.doc.child(1).child(1).childCount).toBe(2);
    expect(editor.state.doc.child(3).child(0).attrs.checked).toBe(true);
    expect(editor.state.doc.child(5).attrs.language).toBe("ts");
    expect(json).toContain('"type":"bold"');
    expect(json).toContain('"href":"https://example.com"');
    // Every pasted block has an id of its own.
    for (const id of topIds(editor)) expect(id).toMatch(/^(p1|b_[0-9a-f]{24})$/);
  });

  it("keeps the text of a link the page may not hold, never as a link", async () => {
    const { editor } = await open(one());
    cursorAtStartOf(editor, "p1");
    paste(editor, { text: "see [here](javascript:alert(1)) and [there](https://example.com)" });
    await advance();
    // The package's reader keeps link syntax with a refused target as literal text.
    expect(editor.state.doc.textContent).toBe("see [here](javascript:alert(1)) and there");
    const hrefs: unknown[] = [];
    editor.state.doc.descendants((node) => {
      for (const mark of node.marks) if (mark.type.name === "link") hrefs.push(mark.attrs.href);
    });
    expect(hrefs).toEqual(["https://example.com"]);
  });

  it("never makes an island from pasted text", async () => {
    const { editor } = await open(one());
    cursorAtStartOf(editor, "p1");
    paste(editor, { text: '<div data-island="" data-block-type="embed"></div>\n\n# Next' });
    await advance();
    let islands = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === "island") islands += 1;
    });
    expect(islands).toBe(0);
    expect(editor.state.doc.textContent).toContain('<div data-island="" data-block-type="embed"></div>');
  });

  it("reads HTML that is only the plain text in disguise as Markdown", async () => {
    const { editor } = await open(one());
    cursorAtStartOf(editor, "p1");
    paste(editor, { text: "## From code", html: '<meta charset="utf-8"><div style="color: #ccc"><span>## From code</span></div>' });
    await advance();
    expect(topTypes(editor)).toEqual(["heading"]);
    expect(editor.state.doc.child(0).attrs.level).toBe(2);
  });

  it.each([
    ["font-weight: 700", "bold"],
    ["font-weight:bold", "bold"],
    ["font-style: italic", "italic"],
    ["text-decoration: line-through", "strike"],
    // The page has no underline mark: the text stays as it is, not read as Markdown.
    ["text-decoration: underline", null],
  ])("leaves HTML whose style carries formatting (%s) to the HTML parser", async (style, mark) => {
    const { editor } = await open(one());
    cursorAtStartOf(editor, "p1");
    paste(editor, { text: "## Styled", html: `<meta charset="utf-8"><div><span style="${style}">## Styled</span></div>` });
    await advance();
    expect(topTypes(editor)).toEqual(["paragraph"]);
    expect(editor.state.doc.child(0).textContent).toBe("## Styled");
    if (mark !== null) expect(JSON.stringify(editor.getJSON())).toContain(`"type":"${mark}"`);
  });

  it("leaves real HTML to the HTML parser", async () => {
    const { editor } = await open(one());
    cursorAtStartOf(editor, "p1");
    paste(editor, { text: "# not a heading", html: "<p><em># not a heading</em></p>" });
    await advance();
    expect(topTypes(editor)).toEqual(["paragraph"]);
    expect(JSON.stringify(editor.getJSON())).toContain('"type":"italic"');
  });
});

describe("drag with every paste plugin on (T033, T034)", () => {
  it("runs the id plugin's paste filter before the editor's own paste, drop and Markdown plugins", async () => {
    const { editor } = await open([row("a", "paragraph", { text: "one" }, 0)]);
    const plugins = editor.state.plugins;
    const indexOf = (key: PluginKey) => plugins.findIndex((plugin) => plugin.spec.key === key);
    const idPlugin = indexOf(blockIdPluginKey);
    expect(idPlugin).toBeGreaterThanOrEqual(0);
    // No other plugin transforms pasted slices.
    expect(plugins.filter((plugin) => plugin.props.transformPasted !== undefined).map((plugin) => plugin.spec.key)).toEqual([blockIdPluginKey]);
    for (const key of [markdownPasteKey, fileUploadKey]) expect(indexOf(key)).toBeGreaterThan(idPlugin);
  });

  it("keeps the ids of the editor's own dragged block", async () => {
    const { editor } = await open([row("a", "paragraph", { text: "one" }, 0), row("b", "paragraph", { text: "two" }, 1)]);
    const { view } = editor;
    const first = view.state.doc.child(0);
    const slice: Slice = view.state.doc.slice(0, first.nodeSize);
    // ProseMirror's drop of its own drag: the slice through every transformPasted while `view.dragging` holds it.
    view.dragging = { slice, move: true };
    let dropped = slice;
    view.someProp("transformPasted", (f) => {
      dropped = f(dropped, view, false);
    });
    const tr = view.state.tr.delete(0, first.nodeSize);
    tr.insert(tr.doc.content.size, dropped.content).setMeta("uiEvent", "drop");
    view.dispatch(tr);
    view.dragging = null;
    expect(topIds(editor)).toEqual(["b", "a"]);
  });
});

describe("where a drag lands (fix round 1, I2)", () => {
  /** Where the pointer is: the editor has no layout here, so the position under it is given. */
  function pointAt(view: EditorView, pos: number): void {
    vi.spyOn(view, "posAtCoords").mockReturnValue({ pos, inside: -1, affinity: 1 });
  }

  function dragEvent(view: EditorView, type: "drop" | "dragover"): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { getData: () => "", types: [], files: [], dropEffect: "move" } });
    Object.defineProperty(event, "clientX", { value: 10 });
    Object.defineProperty(event, "clientY", { value: 10 });
    view.dom.dispatchEvent(event);
    return event;
  }

  function posOf(editor: Editor, id: string): number {
    let found = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.attrs.blockId === id) found = offset;
    });
    return found;
  }

  const page = () => [
    row("a", "paragraph", { text: "one" }, 0),
    row("c1", "callout", "note", 1),
    row("b", "paragraph", { text: "two" }, 2),
  ];

  it("has no drop cursor of StarterKit's: the line is the editor's own", async () => {
    const { editor } = await open(page());
    expect(editor.state.plugins.some((plugin) => (plugin.spec as { key?: { key?: string } }).key?.key?.startsWith("dropCursor") === true)).toBe(false);
    expect(editor.extensionManager.extensions.some((extension) => extension.name === "dropCursor")).toBe(false);
  });

  it("a block dragged by its handle onto a callout's text lands between top-level blocks, keeps its id, and is one undo step", async () => {
    const { editor } = await open(page());
    const { view } = editor;
    const first = view.state.doc.child(0);
    startHandleDrag(view, 0);
    view.dragging = { slice: view.state.doc.slice(0, first.nodeSize), move: true };
    // Inside the callout's paragraph.
    pointAt(view, posOf(editor, "c1") + 3);
    const event = dragEvent(view, "drop");
    expect(event.defaultPrevented).toBe(true);
    expect(topIds(editor)).toEqual(["c1", "a", "b"]);
    expect(topTypes(editor)).toEqual(["callout", "paragraph", "paragraph"]);
    expect(view.state.doc.child(0).childCount).toBe(1);
    expect(view.state.doc.child(1).textContent).toBe("one");
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(topIds(editor)).toEqual(["a", "c1", "b"]);
  });

  it("shows the line where the handle drop lands, at the top level, and takes it away on drop", async () => {
    const { editor } = await open(page());
    const { view } = editor;
    startHandleDrag(view, 0);
    view.dragging = { slice: view.state.doc.slice(0, view.state.doc.child(0).nodeSize), move: true };
    pointAt(view, posOf(editor, "c1") + 3);
    dragEvent(view, "dragover");
    const line = view.dom.querySelector(".page-doc-drop-indicator");
    expect(line).not.toBeNull();
    // Between the callout and the block after it, not inside the callout.
    expect(line!.parentElement).toBe(view.dom);
    expect(line!.previousElementSibling?.textContent).toContain("note");
    expect(line!.nextElementSibling?.textContent).toBe("two");
    dragEvent(view, "drop");
    expect(view.dom.querySelector(".page-doc-drop-indicator")).toBeNull();
  });

  it("a dragged slice that holds an island lands at the top level, with the island as it was", async () => {
    const { editor } = await open([
      row("em", "embed", {}, 0, { props: { sourceType: "base_table", sourceId: "t1" } }),
      ...page().map((r, i) => ({ ...r, position: i + 1 })),
    ]);
    const { view } = editor;
    const island = view.state.doc.child(0);
    const before = JSON.stringify(island.attrs);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
    view.dragging = { slice: view.state.selection.content(), move: true };
    pointAt(view, posOf(editor, "c1") + 3);
    dragEvent(view, "drop");
    expect(topIds(editor)).toEqual(["a", "c1", "em", "b"]);
    let nested = 0;
    view.state.doc.child(1).descendants((node) => {
      if (node.type.name === "island") nested += 1;
    });
    expect(nested).toBe(0);
    expect(JSON.stringify(view.state.doc.child(2).attrs)).toBe(before);
  });

  it("an ordinary text drag lands where the pointer is, as before", async () => {
    const { editor } = await open(page());
    const { view } = editor;
    // "on" of "one".
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 3)));
    view.dragging = { slice: view.state.selection.content(), move: true };
    // Inside the callout's paragraph, after "n".
    pointAt(view, posOf(editor, "c1") + 3);
    dragEvent(view, "drop");
    expect(topIds(editor)).toEqual(["a", "c1", "b"]);
    expect(view.state.doc.child(0).textContent).toBe("e");
    expect(view.state.doc.child(1).textContent).toBe("nonote");
  });

  it("a handle drag that ends without a drop leaves nothing behind", async () => {
    const { editor } = await open(page());
    const { view } = editor;
    startHandleDrag(view, 0);
    pointAt(view, posOf(editor, "c1") + 3);
    dragEvent(view, "dragover");
    expect(view.dom.querySelector(".page-doc-drop-indicator")).not.toBeNull();
    endHandleDrag(view);
    expect(view.dom.querySelector(".page-doc-drop-indicator")).toBeNull();
    expect(topIds(editor)).toEqual(["a", "c1", "b"]);
  });
});
