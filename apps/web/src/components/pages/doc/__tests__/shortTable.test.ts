/**
 * T097 fix round 4, N5 and N6: inside a table the page format leaves short,
 * nothing that reads the table as a grid runs. A cell is there a place for
 * text like any other block.
 *
 * Every test here runs on an editor view with the page editor's extensions,
 * and compares the text of every cell. Around each of them `TableMap.get` (the
 * one door to the grid, prosemirror-tables' own functions go through it too) is
 * watched: no call may be about a table left short. A last group compares the
 * editor with the bare table extension: tables that are not left short behave
 * exactly as with it, also next to one that is.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor, Extension } from "@tiptap/core";
import type { RawCommands } from "@tiptap/core";
import { EditorState, NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Fragment, Slice } from "@tiptap/pm/model";
import { CellSelection, TableMap, tableEditingKey } from "@tiptap/pm/tables";
import { missingPlaces, pageDocExtensions, repairTable, spanValue, staysShort } from "@axon/page-doc";
import type { DocNode } from "@axon/page-doc";
import { blockDrop } from "../blockDrop";
import { RestHistory } from "../docHistory";
import { markdownPaste } from "../markdownPaste";
import { tableActionBlocked, tableTargetAt, UNEVEN } from "../tableActions";
import { commandsOutsideShortTables, leftShort } from "../tableRepairLimit";
import { hasHeaderRow } from "../tableTransforms";
import { paste, pressKey, typeText } from "./editorHarness";
import { destroyMounted, doc, mountDoc, paragraph, stubLayout } from "./harness";

beforeAll(() => stubLayout());

let gridReads: string[] = [];

beforeEach(() => {
  gridReads = [];
  const get = TableMap.get.bind(TableMap);
  vi.spyOn(TableMap, "get").mockImplementation((table) => {
    if (isShort(table)) gridReads.push(new Error("the grid of a table left short was read").stack ?? "");
    return get(table);
  });
});

afterEach(() => {
  destroyMounted();
  vi.restoreAllMocks();
  expect(gridReads.slice(0, 1)).toEqual([]);
});

/** The places of a table without a cell, by the page format's own count: not through the code under test. */
function missing(table: PMNode): number {
  const rows: Array<Array<{ colspan: number; rowspan: number }>> = [];
  table.forEach((line) => {
    const cells: Array<{ colspan: number; rowspan: number }> = [];
    line.forEach((c) => cells.push({ colspan: spanValue(c.attrs.colspan), rowspan: spanValue(c.attrs.rowspan) }));
    rows.push(cells);
  });
  return missingPlaces(rows);
}

/** Left short, by the page format's own decision: not through the code under test. */
function isShort(table: PMNode): boolean {
  const rows: Array<Array<{ colspan: number; rowspan: number }>> = [];
  table.forEach((line) => {
    const cells: Array<{ colspan: number; rowspan: number }> = [];
    line.forEach((c) => cells.push({ colspan: spanValue(c.attrs.colspan), rowspan: spanValue(c.attrs.rowspan) }));
    rows.push(cells);
  });
  return staysShort(rows);
}

// ─── Documents ────────────────────────────────────────────────────────────────

const cell = (text: string, type = "tableCell", attrs?: Record<string, unknown>): DocNode => ({
  type,
  ...(attrs === undefined ? {} : { attrs }),
  content: [{ type: "paragraph", ...(text === "" ? {} : { content: [{ type: "text", text }] }) }],
});
const row = (...cells: DocNode[]): DocNode => ({ type: "tableRow", content: cells });
const tableOf = (id: string | null, ...rows: DocNode[]): DocNode => ({ type: "table", attrs: { blockId: id }, content: rows });

const COLUMNS = 70;
const ROWS = 60;

/** 70 header cells h1… above 60 rows of one cell v1…: 4,140 places without a cell, more than the format fills. */
function shortTable(id = "t1"): DocNode {
  return tableOf(id, row(...Array.from({ length: COLUMNS }, (_, i) => cell(`h${i + 1}`, "tableHeader"))), ...Array.from({ length: ROWS }, (_, i) => row(cell(`v${i + 1}`))));
}

const even = (id: string, name = "n"): DocNode => tableOf(id, row(cell(`${name}1`), cell(`${name}2`)), row(cell(`${name}3`), cell(`${name}4`)));
const uneven = (id: string): DocNode => tableOf(id, row(cell("u1"), cell("u2"), cell("u3")), row(cell("u4")));

function open(...blocks: DocNode[]): Editor {
  const { editor } = mountDoc(doc(...blocks), { extensions: [RestHistory, markdownPaste, blockDrop] });
  return editor;
}

const openShort = () => open(paragraph("p1", "Above"), shortTable(), paragraph("p2", "Below"));

/** The text of every cell in document order (a cell holding a table: without that table's cells). */
function texts(node: PMNode): string[] {
  const out: string[] = [];
  node.descendants((child) => {
    const role: unknown = child.type.spec.tableRole;
    if (role === "cell" || role === "header_cell") out.push(child.textBetween(0, child.content.size, "/"));
  });
  return out;
}

const rowLengths = (table: PMNode) => Array.from({ length: table.childCount }, (_, i) => table.child(i).childCount);

function tableAt(editor: Editor, id: string): { node: PMNode; pos: number } {
  let found: { node: PMNode; pos: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && node.attrs.blockId === id) found = { node, pos };
  });
  if (found === null) throw new Error(`no table ${id}`);
  return found;
}

/** Where the text `text` starts. */
function at(editor: Editor, text: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === text) found = pos;
  });
  if (found < 0) throw new Error(`no text ${text}`);
  return found;
}

/** The position before the cell holding `text` (a cell of one paragraph). */
const cellPos = (editor: Editor, text: string) => at(editor, text) - 2;
const cursor = (editor: Editor, text: string) => editor.commands.setTextSelection(at(editor, text) + text.length);
const select = (editor: Editor, selection: Selection) => editor.view.dispatch(editor.state.tr.setSelection(selection));
const cellsFrom = (editor: Editor, a: string, b: string) => CellSelection.create(editor.state.doc, cellPos(editor, a), cellPos(editor, b));

/** `before` with the cells named in `changes` replaced. */
const withCells = (before: string[], changes: Record<string, string>) => before.map((text) => changes[text] ?? text);

function expectTextCursor(editor: Editor): void {
  expect(editor.state.selection).toBeInstanceOf(TextSelection);
}

// ─── The mouse ────────────────────────────────────────────────────────────────

/** jsdom has no layout: an event's `clientX` is the document position its pointer is at. */
function layout(editor: Editor): void {
  editor.view.posAtCoords = ({ left }) => ({ pos: left, inside: left - 1, affinity: 1 });
  editor.view.endOfTextblock = () => true;
}

function mouse(editor: Editor, type: string, text: string, init: MouseEventInit = {}): MouseEvent {
  const pointer = at(editor, text);
  const { node } = editor.view.domAtPos(pointer);
  const target = node instanceof Element ? node : node.parentElement;
  if (target === null) throw new Error("no element");
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: pointer, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("the mouse in a table left short", () => {
  // jsdom makes no selection of its own from a drag: what a browser then selects, and what Delete does to it, is
  // the Chromium probe's (tmp/p6c/web/run.mjs) and, for the deletion, "a text selection across cells" below.
  it("a drag from h2 to v3 starts no selection of cells: no drag of the extension's, no cell marked, the cursor where it was", () => {
    const editor = openShort();
    layout(editor);
    const before = texts(editor.state.doc);
    cursor(editor, "h2");
    mouse(editor, "mousedown", "h2");
    mouse(editor, "mousemove", "v3");
    expect(tableEditingKey.getState(editor.state)).toBeNull();
    expect(editor.view.dom.querySelectorAll(".selectedCell")).toHaveLength(0);
    expectTextCursor(editor);
    mouse(editor, "mouseup", "v3");
    pressKey(editor, "Delete");
    expect(texts(editor.state.doc)).toEqual(before);
  });

  it("shift and a click in another cell: no cells selected, from inside and from outside", () => {
    const editor = openShort();
    layout(editor);
    for (const start of ["h2", "Above"]) {
      cursor(editor, start);
      mouse(editor, "mousedown", "v3", { shiftKey: true });
      mouse(editor, "mousemove", "v5", { shiftKey: true });
      expectTextCursor(editor);
      mouse(editor, "mouseup", "v5");
      expectTextCursor(editor);
    }
  });

  it("shift and a click outside the table, from a cell of it: no cells selected", () => {
    const editor = open(shortTable(), even("t2"));
    layout(editor);
    cursor(editor, "v3");
    mouse(editor, "mousedown", "n1", { shiftKey: true });
    mouse(editor, "mouseup", "n1");
    expectTextCursor(editor);
  });

  it("a drag in another table selects its cells as ever, also when the cursor was in the short one", () => {
    const editor = open(shortTable(), even("t2"));
    layout(editor);
    cursor(editor, "v3");
    mouse(editor, "mousedown", "n1");
    mouse(editor, "mousemove", "n4");
    expect(editor.state.selection).toBeInstanceOf(CellSelection);
    expect(editor.view.dom.querySelectorAll(".selectedCell")).toHaveLength(4);
    mouse(editor, "mouseup", "n4");
    // And shift with a click from a cell of it into the short table: the extension's answer, a selection in its own table.
    cursor(editor, "n1");
    mouse(editor, "mousedown", "v3", { shiftKey: true });
    mouse(editor, "mouseup", "v3");
    expect(editor.state.selection.$anchor.node(1).attrs.blockId).toBe("t2");
  });

  it("a third click is left to the editor, which selects the text of the cell", () => {
    const editor = openShort();
    cursor(editor, "h2");
    const pos = at(editor, "v3");
    const taken = editor.view.someProp("handleTripleClick", (handle) => handle(editor.view, pos, new MouseEvent("mousedown")));
    expect(taken).not.toBe(true);
    expectTextCursor(editor);
  });

  it("cells dropped into a cell change nothing; text dropped is not the table's business", () => {
    const editor = open(shortTable(), even("t2"));
    layout(editor);
    const before = editor.state.doc;
    const cells = editor.state.doc.slice(tableAt(editor, "t2").pos + 1, tableAt(editor, "t2").pos + 1 + tableAt(editor, "t2").node.firstChild!.nodeSize);
    const drop = (slice: Slice, text: string) => editor.view.someProp("handleDrop", (handle) => handle(editor.view, new MouseEvent("drop", { clientX: at(editor, text) }) as DragEvent, slice, true));
    expect(drop(cells, "v5")).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(drop(editor.state.doc.slice(at(editor, "n1"), at(editor, "n1") + 2), "v5")).not.toBe(true);
    expect(drop(cells, "n1")).not.toBe(true);
  });
});

// ─── The keyboard ─────────────────────────────────────────────────────────────

describe("the keyboard in a table left short", () => {
  it("arrows at the edge of a cell, with and without shift: no cells selected, nothing changed", () => {
    const editor = openShort();
    layout(editor);
    const before = editor.state.doc;
    for (const text of ["h1", "h2", "h70", "v1", "v5", "v60"]) {
      for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
        for (const shiftKey of [false, true]) {
          cursor(editor, text);
          pressKey(editor, key, { shiftKey });
          expectTextCursor(editor);
        }
      }
    }
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("Tab and Shift+Tab go to the next cell and the one before in the order of the text", () => {
    const editor = openShort();
    const before = editor.state.doc;
    const here = () => editor.state.selection.$head.parent.textContent;
    cursor(editor, "h70");
    expect(pressKey(editor, "Tab")).toBe(true);
    expect(here()).toBe("v1");
    expect(pressKey(editor, "Tab")).toBe(true);
    expect(here()).toBe("v2");
    expect(pressKey(editor, "Tab", { shiftKey: true })).toBe(true);
    expect(pressKey(editor, "Tab", { shiftKey: true })).toBe(true);
    expect(here()).toBe("h70");
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("Tab in the last cell and Shift+Tab in the first add nothing and leave the key to the browser, so the focus can go on", () => {
    const editor = openShort();
    const before = editor.state.doc;
    cursor(editor, "v60");
    expect(pressKey(editor, "Tab")).toBe(false);
    cursor(editor, "h1");
    expect(pressKey(editor, "Tab", { shiftKey: true })).toBe(false);
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("typing, marks, Enter, Backspace and Delete change the cell of the cursor and no other", () => {
    const editor = openShort();
    const before = texts(editor.state.doc);
    const lengths = rowLengths(tableAt(editor, "t1").node);
    cursor(editor, "v5");
    typeText(editor, "ab");
    pressKey(editor, "Enter");
    typeText(editor, "c");
    expect(texts(editor.state.doc)).toEqual(withCells(before, { v5: "v5ab/c" }));
    pressKey(editor, "Backspace", { keyCode: 8 } as KeyboardEventInit);
    editor.commands.setTextSelection({ from: at(editor, "v5ab"), to: at(editor, "v5ab") + 2 });
    editor.commands.toggleBold();
    editor.commands.deleteSelection();
    expect(texts(editor.state.doc)[COLUMNS + 4]).toMatch(/^ab\//);
    expect(texts(editor.state.doc).filter((_, i) => i !== COLUMNS + 4)).toEqual(before.filter((_, i) => i !== COLUMNS + 4));
    // At the start of a cell there is nothing to join.
    cursor(editor, "v9");
    editor.commands.setTextSelection(at(editor, "v9"));
    pressKey(editor, "Backspace");
    cursor(editor, "v10");
    pressKey(editor, "Delete");
    expect(rowLengths(tableAt(editor, "t1").node)).toEqual(lengths);
    expect(texts(editor.state.doc).slice(COLUMNS + 8, COLUMNS + 11)).toEqual(["v9", "v10", "v11"]);
  });

  it("a text selection across cells stays as it was made", () => {
    const editor = openShort();
    const from = at(editor, "v3") + 1;
    const to = at(editor, "v6") + 1;
    select(editor, TextSelection.create(editor.state.doc, from, to));
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([from, to]);
    // The end at the start of a cell's text, where the extension collapses a selection of its own tables.
    select(editor, TextSelection.create(editor.state.doc, from, to - 1));
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([from, to - 1]);
  });
});

// ─── Removing or replacing a selection that crosses cells (fix round 5, B) ────

/** A clipboard event that records what is put on it. */
function clipboard(type: string): { event: Event; data: Record<string, string> } {
  const data: Record<string, string> = {};
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { clearData: () => undefined, setData: (kind: string, value: string) => void (data[kind] = value), getData: (kind: string) => data[kind] ?? "" } });
  return { event, data };
}

/** Every way a selection is removed or replaced, with the text it leaves at the cursor. */
const WAYS: Array<{ name: string; leaves: string; act: (editor: Editor) => void }> = [
  { name: "Delete", leaves: "", act: (editor) => void pressKey(editor, "Delete") },
  { name: "Backspace", leaves: "", act: (editor) => void pressKey(editor, "Backspace") },
  { name: "Mod+Backspace", leaves: "", act: (editor) => void pressKey(editor, "Backspace", { ctrlKey: true }) },
  { name: "Enter", leaves: "", act: (editor) => void pressKey(editor, "Enter") },
  { name: "Shift+Enter", leaves: "", act: (editor) => void pressKey(editor, "Enter", { shiftKey: true }) },
  { name: "typing over", leaves: "x", act: (editor) => typeText(editor, "x") },
  { name: "cut", leaves: "", act: (editor) => void editor.view.dom.dispatchEvent(clipboard("cut").event) },
  { name: "text pasted over", leaves: "plain", act: (editor) => paste(editor, { text: "plain" }) },
  { name: "Markdown pasted over", leaves: "plain", act: (editor) => paste(editor, { text: "**plain**" }) },
  { name: "cells pasted over", leaves: "abcd", act: (editor) => paste(editor, { html: TWO_BY_TWO }) },
  { name: "the start of a composition (an input method, a phone's keyboard)", leaves: "", act: (editor) => void editor.view.dom.dispatchEvent(new Event("compositionstart", { bubbles: true })) },
];

describe("removing or replacing a selection that crosses cells of a table left short", () => {
  /** Selects from inside `a` to inside `b` (after the first character of each), acts, and says what is expected. */
  function across(editor: Editor, a: string, b: string, way: (typeof WAYS)[number]) {
    const before = editor.state.doc;
    const cells = texts(before);
    const lengths = rowLengths(tableAt(editor, "t1").node);
    const from = at(editor, a) + 1;
    const to = at(editor, b) + 1;
    select(editor, TextSelection.create(before, from, to));
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([from, to]);
    way.act(editor);
    editor.state.doc.check();
    const first = cells.indexOf(a);
    const last = cells.indexOf(b);
    const expected = cells.map((text, i) => (i < first || i > last ? text : i === first ? text.slice(0, 1) + way.leaves : i === last ? text.slice(1) : ""));
    return { before, lengths, expected };
  }

  for (const way of WAYS) {
    it(`${way.name}, from v3 to v6: the selected text goes, every cell and every row stays, one undo gives all back`, () => {
      const editor = openShort();
      const { before, lengths, expected } = across(editor, "v3", "v6", way);
      const table = tableAt(editor, "t1").node;
      expect(rowLengths(table)).toEqual(lengths);
      expect(texts(editor.state.doc).map((text) => text.replace(/\//g, ""))).toEqual(expected);
      expect(editor.state.doc.firstChild!.textContent).toBe("Above");
      expect(editor.state.doc.lastChild!.textContent).toBe("Below");
      expectTextCursor(editor);
      expect(editor.state.selection.empty).toBe(true);
      editor.commands.undo();
      expect(editor.state.doc.eq(before)).toBe(true);
    });

    // What the drag of the finding selects in a browser: from the header row into the third row. Before this round 71 cells went.
    it(`${way.name}, from h2 to v3: 71 cells are emptied and none is removed`, () => {
      const editor = openShort();
      const { before, lengths, expected } = across(editor, "h2", "v3", way);
      expect(rowLengths(tableAt(editor, "t1").node)).toEqual(lengths);
      expect(texts(editor.state.doc).map((text) => text.replace(/\//g, ""))).toEqual(expected);
      expect(leftShort(tableAt(editor, "t1").node)).toBe(true);
      editor.commands.undo();
      expect(editor.state.doc.eq(before)).toBe(true);
    });
  }

  it("a Mac's other spellings of Backspace and Delete (Ctrl+H, Ctrl+D, Alt+D) are the same; elsewhere they are other keys", () => {
    const platform = (name: string) => Object.defineProperty(window.navigator, "platform", { value: name, configurable: true });
    const was = window.navigator.platform;
    const keys: KeyboardEventInit[] = [
      { key: "h", code: "KeyH", keyCode: 72, ctrlKey: true },
      { key: "d", code: "KeyD", keyCode: 68, ctrlKey: true },
      { key: "∂", code: "KeyD", keyCode: 68, altKey: true },
    ];
    try {
      for (const init of keys) {
        // The editor reads the platform when it is made: each is made on its own.
        for (const [name, isMac] of [["Linux x86_64", false], ["MacIntel", true]] as const) {
          platform(name);
          const editor = openShort();
          const before = editor.state.doc;
          const lengths = rowLengths(tableAt(editor, "t1").node);
          const selection = () => select(editor, TextSelection.create(editor.state.doc, at(editor, "v3") + 1, at(editor, "v6") + 1));
          selection();
          expect(pressKey(editor, init.key!, init), `${name} ${JSON.stringify(init)}`).toBe(isMac);
          expect(rowLengths(tableAt(editor, "t1").node)).toEqual(lengths);
          expect(texts(editor.state.doc)).toEqual(isMac ? withCells(texts(before), { v3: "v", v4: "", v5: "", v6: "6" }) : texts(before));
          // With Cmd it is another key.
          editor.commands.undo();
          selection();
          expect(pressKey(editor, init.key!, { ...init, metaKey: true })).toBe(false);
          expect(editor.state.doc.eq(before)).toBe(true);
          destroyMounted();
        }
      }
    } finally {
      platform(was);
    }
  });

  it("cut puts the selection on the clipboard as a copy does", () => {
    const editor = openShort();
    select(editor, TextSelection.create(editor.state.doc, at(editor, "v3") + 1, at(editor, "v6") + 1));
    const copied = clipboard("copy");
    editor.view.dom.dispatchEvent(copied.event);
    const cut = clipboard("cut");
    editor.view.dom.dispatchEvent(cut.event);
    expect(cut.event.defaultPrevented).toBe(true);
    expect(cut.data["text/plain"]).toBe(copied.data["text/plain"]);
    expect(cut.data["text/html"]).toBe(copied.data["text/html"]);
    expect(cut.data["text/plain"]).toContain("v4");
  });

  it("the dragged selection dropped elsewhere: it arrives there, and where it came from only its text goes", () => {
    const editor = openShort();
    layout(editor);
    const before = editor.state.doc;
    const cells = texts(before);
    const lengths = rowLengths(tableAt(editor, "t1").node);
    const from = at(editor, "v3") + 1;
    const to = at(editor, "v6") + 1;
    select(editor, TextSelection.create(before, from, to));
    const slice = editor.state.selection.content();
    const target = at(editor, "Below") + 5;
    const handled = editor.view.someProp("handleDrop", (handle) => handle(editor.view, new MouseEvent("drop", { clientX: target }) as DragEvent, slice, true));
    expect(handled).toBe(true);
    editor.state.doc.check();
    const table = tableAt(editor, "t1").node;
    expect(rowLengths(table)).toEqual(lengths);
    expect(texts(table)).toEqual(withCells(cells, { v3: "v", v4: "", v5: "", v6: "6" }));
    // What was dragged is below the table now.
    expect(editor.state.doc.textBetween(tableAt(editor, "t1").pos + table.nodeSize, editor.state.doc.content.size, "")).toContain("3v4v5v");
    editor.commands.undo();
    expect(editor.state.doc.eq(before)).toBe(true);
    // A copy (the modifier held: not moved) is the editor's own business, and so is a drop of what crosses no cell.
    select(editor, TextSelection.create(editor.state.doc, from, to));
    expect(editor.view.someProp("handleDrop", (handle) => handle(editor.view, new MouseEvent("drop", { clientX: target }) as DragEvent, slice, false))).not.toBe(true);
    select(editor, TextSelection.create(editor.state.doc, at(editor, "Above"), at(editor, "Above") + 2));
    expect(editor.view.someProp("handleDrop", (handle) => handle(editor.view, new MouseEvent("drop", { clientX: target }) as DragEvent, editor.state.selection.content(), true))).not.toBe(true);
  });

  it("from the paragraph above into the table, and from the table into the paragraph below: the text outside goes as ever, no cell does", () => {
    const editor = openShort();
    const before = editor.state.doc;
    const cells = texts(before);
    const lengths = rowLengths(tableAt(editor, "t1").node);
    select(editor, TextSelection.create(before, at(editor, "Above") + 2, at(editor, "h3") + 1));
    pressKey(editor, "Delete");
    editor.state.doc.check();
    expect(editor.state.doc.firstChild!.textContent).toBe("Ab");
    expect(rowLengths(tableAt(editor, "t1").node)).toEqual(lengths);
    expect(texts(editor.state.doc)).toEqual(withCells(cells, { h1: "", h2: "", h3: "3" }));
    expect(editor.state.selection.from).toBe(at(editor, "Ab") + 2);
    editor.commands.undo();
    expect(editor.state.doc.eq(before)).toBe(true);
    select(editor, TextSelection.create(editor.state.doc, at(editor, "v59") + 1, at(editor, "Below") + 2));
    typeText(editor, "x");
    editor.state.doc.check();
    expect(rowLengths(tableAt(editor, "t1").node)).toEqual(lengths);
    expect(texts(editor.state.doc)).toEqual(withCells(cells, { v59: "vx", v60: "" }));
    expect(editor.state.doc.lastChild!.textContent).toBe("low");
    expect(editor.state.doc.childCount).toBe(3);
    editor.commands.undo();
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("a selection that covers the whole table and more removes the table as a whole", () => {
    const editor = openShort();
    select(editor, TextSelection.create(editor.state.doc, at(editor, "Above") + 2, at(editor, "Below") + 2));
    pressKey(editor, "Delete");
    editor.state.doc.check();
    expect(editor.state.doc.textContent).toBe("Ablow");
    let tables = 0;
    editor.state.doc.descendants((node) => void (tables += node.type.name === "table" ? 1 : 0));
    expect(tables).toBe(0);
  });

  it("a selection inside one cell, and one across cells of a table that is not short, are not this rule's", () => {
    const editor = open(shortTable(), even("t2"));
    const before = texts(editor.state.doc);
    select(editor, TextSelection.create(editor.state.doc, at(editor, "v5"), at(editor, "v5") + 1));
    typeText(editor, "x");
    expect(texts(editor.state.doc)).toEqual(withCells(before, { v5: "x5" }));
    // Across the cells of a table with every place filled: the editor's own delete, and the extension evens what is left, as before.
    const doc = editor.state.doc;
    const from = at(editor, "n1") + 1;
    const to = at(editor, "n4") + 1;
    select(editor, TextSelection.create(doc, from, to));
    pressKey(editor, "Delete");
    editor.state.doc.check();
    expect(editor.state.doc.textContent).toBe(doc.textBetween(0, from, "") + doc.textBetween(to, doc.content.size, ""));
    expect(new Set(rowLengths(tableAt(editor, "t2").node)).size).toBe(1);
    expect(cellCount(tableAt(editor, "t2").node)).toBeLessThan(4);
  });

  it("across the cells of a short table that is in a cell of another table: the inner cells stay, and so do the outer", () => {
    const inner = shortTable("t1");
    const outer = tableOf("t0", row(cell("o1"), { type: "tableCell", content: [inner] }), row(cell("o3"), cell("o4")));
    const editor = open(outer);
    const before = editor.state.doc;
    const cells = texts(before);
    const lengths = rowLengths(tableAt(editor, "t1").node);
    const innerBefore = texts(tableAt(editor, "t1").node);
    select(editor, TextSelection.create(before, at(editor, "h69") + 1, at(editor, "v2") + 1));
    pressKey(editor, "Backspace");
    editor.state.doc.check();
    expect(rowLengths(tableAt(editor, "t1").node)).toEqual(lengths);
    expect(rowLengths(tableAt(editor, "t0").node)).toEqual([2, 2]);
    const outerFirst = cells.indexOf("o1");
    const now = texts(editor.state.doc);
    expect(now[outerFirst]).toBe("o1");
    expect(texts(tableAt(editor, "t1").node)).toEqual(withCells(innerBefore, { h69: "h", h70: "", v1: "", v2: "2" }));
    editor.commands.undo();
    expect(editor.state.doc.eq(before)).toBe(true);
  });
});

// ─── Paste ────────────────────────────────────────────────────────────────────

const TWO_BY_TWO = "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>";

describe("paste into a table left short", () => {
  for (const target of ["h1", "h2", "h70", "v1", "v5", "v59", "v60"]) {
    it(`2×2 cells into ${target}: their text goes into that cell, every other cell stays`, () => {
      const editor = openShort();
      const before = texts(editor.state.doc);
      const lengths = rowLengths(tableAt(editor, "t1").node);
      cursor(editor, target);
      paste(editor, { html: TWO_BY_TWO });
      expect(texts(editor.state.doc)).toEqual(withCells(before, { [target]: `${target}a/b/c/d` }));
      expect(rowLengths(tableAt(editor, "t1").node)).toEqual(lengths);
      expect(editor.state.selection.$head.parent.textContent).toBe("d");
      editor.state.doc.check();
      editor.commands.undo();
      expect(texts(editor.state.doc)).toEqual(before);
    });
  }

  it("empty cells bring nothing: the page stays as it is", () => {
    const editor = openShort();
    const before = editor.state.doc;
    cursor(editor, "v5");
    paste(editor, { html: "<table><tr><td></td><td></td></tr></table>" });
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("part of a table (cells copied across rows of the same table), a list in a cell, and plain text", () => {
    const editor = openShort();
    const before = texts(editor.state.doc);
    const part = editor.state.doc.slice(at(editor, "v1") + 1, at(editor, "v3") + 2);
    const { dom } = editor.view.serializeForClipboard(part);
    cursor(editor, "v5");
    paste(editor, { html: dom.innerHTML });
    expect(texts(editor.state.doc)).toEqual(withCells(before, { v5: "v51/v2/v3" }));
    cursor(editor, "h3");
    paste(editor, { html: "<table><tr><td><ul><li>one</li><li>two</li></ul></td></tr></table>" });
    expect(texts(editor.state.doc)).toEqual(withCells(before, { v5: "v51/v2/v3", h3: "h3/one/two" }));
    cursor(editor, "v8");
    paste(editor, { text: "plain" });
    expect(texts(editor.state.doc)).toEqual(withCells(before, { v5: "v51/v2/v3", h3: "h3/one/two", v8: "v8plain" }));
    editor.state.doc.check();
  });
});

// ─── Selections of cells, however they come about ─────────────────────────────

describe("no cells are selected in a table left short", () => {
  it("a transaction that selects cells, a cell or a row leaves the cursor in that table", () => {
    const editor = openShort();
    for (const make of [
      () => cellsFrom(editor, "h2", "v3"),
      () => NodeSelection.create(editor.state.doc, cellPos(editor, "v3")),
      () => NodeSelection.create(editor.state.doc, cellPos(editor, "v3") - 1),
    ]) {
      gridReads = [];
      const selection = make();
      // Building a selection of cells reads the grid: that is this test's own doing.
      gridReads = [];
      select(editor, selection);
      gridReads = [];
      expectTextCursor(editor);
      expect(editor.state.selection.$head.node(1).attrs.blockId).toBe("t1");
      expect(editor.view.dom.querySelectorAll(".selectedCell")).toHaveLength(0);
    }
  });

  /** A 70×61 table, even, and the change that makes it short: every cell but the first of each row below the header goes. */
  function fullTable(): DocNode {
    return tableOf("t1", row(...Array.from({ length: COLUMNS }, (_, i) => cell(`h${i + 1}`, "tableHeader"))), ...Array.from({ length: ROWS }, (_, r) => row(...Array.from({ length: COLUMNS }, (_, c) => cell(c === 0 ? `v${r + 1}` : `x${r + 1}-${c + 1}`)))));
  }
  function makeShort(editor: Editor, tr: Transaction): Transaction {
    const { node, pos } = tableAt(editor, "t1");
    const cuts: Array<[number, number]> = [];
    node.forEach((line, offset, r) => {
      if (r === 0) return;
      const start = pos + 1 + offset + 1;
      cuts.push([start + line.child(0).nodeSize, start + line.content.size]);
    });
    for (const [from, to] of cuts.reverse()) tr.delete(from, to);
    return tr;
  }

  for (const [name, a, b] of [
    ["two cells", "h2", "v3"],
    ["a row, from its end to its start", "x3-70", "v3"],
    ["a row, from its start to its end", "v3", "x3-70"],
    ["a column, from its end to its start", "v60", "h1"],
    ["every cell", "h1", "x60-70"],
    ["every cell, backwards", "x60-70", "h1"],
  ] as const) {
    it(`a change makes the table short while cells are selected: ${name}`, () => {
      const editor = open(paragraph("p1", "Above"), fullTable());
      select(editor, cellsFrom(editor, a, b));
      expect(editor.state.selection).toBeInstanceOf(CellSelection);
      editor.view.dispatch(makeShort(editor, editor.state.tr).setMeta("addToHistory", false));
      expectTextCursor(editor);
      expect(editor.state.selection.$head.node(1).attrs.blockId).toBe("t1");
      expect(texts(editor.state.doc)).toHaveLength(COLUMNS + ROWS);
      expect(leftShort(tableAt(editor, "t1").node)).toBe(true);
      pressKey(editor, "Delete");
      expect(texts(editor.state.doc)).toEqual([...Array.from({ length: COLUMNS }, (_, i) => `h${i + 1}`), ...Array.from({ length: ROWS }, (_, i) => `v${i + 1}`)]);
    });
  }

  it("undo back into a table that is short again brings no selection of cells", () => {
    const editor = open(paragraph("p1", "Above"), fullTable());
    select(editor, cellsFrom(editor, "h2", "v3"));
    editor.view.dispatch(makeShort(editor, editor.state.tr));
    expectTextCursor(editor);
    editor.commands.undo();
    expect(texts(editor.state.doc)).toHaveLength(COLUMNS * (ROWS + 1));
    editor.commands.redo();
    expect(texts(editor.state.doc)).toHaveLength(COLUMNS + ROWS);
    expectTextCursor(editor);
  });
});

// ─── Commands ─────────────────────────────────────────────────────────────────

/** A command of the table extension by its name (its types are declared in the extension's package, which this app does not import). */
function command(editor: Editor, name: string, ...args: unknown[]): boolean {
  return named(editor.commands, name)(...args);
}

function named(commands: Record<string, ((...given: never[]) => unknown) | undefined>, name: string): (...given: unknown[]) => boolean {
  const run = commands[name] as ((...given: unknown[]) => boolean) | undefined;
  if (run === undefined) throw new Error(`no command ${name}`);
  return run;
}

/** A command the table extension does not have yet, behind the same guard. */
const Future = Extension.create({
  name: "futureTableCommands",
  addCommands() {
    const future = { blur: () => () => true, futureCommand: () => () => true };
    const { futureCommand } = Object.fromEntries(Object.entries(commandsOutsideShortTables(future)));
    return { futureCommand } as Partial<RawCommands>;
  },
});

describe("the table extension's commands in a table left short", () => {
  it("every command that works on rows and columns refuses and changes nothing; the others work", () => {
    const { editor } = mountDoc(doc(paragraph("p1", "Above"), shortTable(), paragraph("p2", "Below")), { extensions: [RestHistory, Future] });
    const before = editor.state.doc;
    const refused: Record<string, unknown[]> = {
      addColumnBefore: [],
      addColumnAfter: [],
      deleteColumn: [],
      addRowBefore: [],
      addRowAfter: [],
      deleteRow: [],
      mergeCells: [],
      splitCell: [],
      mergeOrSplit: [],
      toggleHeaderColumn: [],
      toggleHeaderRow: [],
      toggleHeaderCell: [],
      setCellSelection: [{ anchorCell: cellPos(editor, "h2"), headCell: cellPos(editor, "v3") }],
    };
    // And one the extension does not have: what is not known to read no grid is refused.
    refused.futureCommand = [];
    for (const [name, args] of Object.entries(refused)) {
      for (const from of ["v3", "Above"]) {
        cursor(editor, from);
        if (from === "Above" && name !== "setCellSelection") continue;
        expect(command(editor, name, ...args), name).toBe(false);
        expect(named(editor.can(), name)(...args), name).toBe(false);
        expect(editor.state.doc.eq(before), name).toBe(true);
        expectTextCursor(editor);
      }
    }
    cursor(editor, "Above");
    expect(command(editor, "futureCommand")).toBe(true);
    cursor(editor, "v3");
    expect(command(editor, "fixTables")).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(command(editor, "goToNextCell")).toBe(true);
    expect(command(editor, "goToPreviousCell")).toBe(true);
    expect(command(editor, "setCellAttribute", "colwidth", [120])).toBe(true);
    expect(texts(editor.state.doc)).toEqual(texts(before));
    expect(command(editor, "deleteTable")).toBe(true);
    expect(editor.state.doc.textContent).toBe("AboveBelow");
  });

  it("fixTables fills the other tables and leaves the short one", () => {
    const editor = open(shortTable(), even("t2"));
    const short = tableAt(editor, "t1").node;
    // An uneven table as the state, not by a transaction: the extension's own repair has not seen it.
    const { node, pos } = tableAt(editor, "t2");
    const last = pos + node.nodeSize - 2;
    const unevened = editor.state.tr.delete(last - node.lastChild!.lastChild!.nodeSize, last).doc;
    editor.view.updateState(EditorState.create({ doc: unevened, plugins: editor.state.plugins }));
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 1]);
    expect(command(editor, "fixTables")).toBe(true);
    expect(tableAt(editor, "t1").node.eq(short)).toBe(true);
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(texts(tableAt(editor, "t2").node)).toEqual(["n1", "n2", "n3", ""]);
  });
});

// ─── The controls ─────────────────────────────────────────────────────────────

describe("the table controls on a table left short", () => {
  it("know its header row and refuse every action without its grid, however large it is", () => {
    const n = 20_000;
    const schema = openShort().schema;
    const { tableHeader, tableRow, table, paragraph: para } = schema.nodes;
    if (tableHeader === undefined || tableRow === undefined || table === undefined || para === undefined) throw new Error("no table in the schema");
    const head = tableHeader.create(null, para.create());
    const large = table.create(null, [tableRow.create(null, Array.from({ length: n }, () => head)), ...Array.from({ length: n }, () => tableRow.create())]);
    expect(leftShort(large)).toBe(true);
    expect(hasHeaderRow(large)).toBe(true);
    const editor = openShort();
    cursor(editor, "v3");
    const target = tableTargetAt(editor.state, editor.state.selection.from);
    expect(target?.cell.top).toBe(3);
    if (target !== null) expect(tableActionBlocked(target, "addRowBelow")).toBe(UNEVEN);
  });
});

describe("the header row, told without the grid", () => {
  /** The definition by the grid, as it was before this round: every place of the first row holds a header cell. */
  function byGrid(table: PMNode): boolean {
    const map = TableMap.get(table);
    if (map.height === 0) return false;
    for (let col = 0; col < map.width; col++) {
      const held = table.nodeAt(map.map[col] ?? -1);
      if (held === null || held.type.name !== "tableHeader") return false;
    }
    return true;
  }

  it("says of 600 random even tables, with merged cells and header cells anywhere, what the grid says", () => {
    const { schema } = open(paragraph("p1", "x"));
    let seed = 3;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const counted = { even: 0, header: 0, plain: 0 };
    for (let i = 0; i < 600; i++) {
      const headers = next(3);
      const make = (r: number, n: number) =>
        Array.from({ length: n }, (_, c) => cell(`${r}.${c}`, (headers === 0 && r === 0) || (headers === 1 && next(2) === 0) ? "tableHeader" : "tableCell", next(5) === 0 ? { colspan: 1 + next(3), rowspan: 1 + next(3) } : undefined));
      const json = repairTable({ type: "table", content: Array.from({ length: 1 + next(5) }, (_, r) => ({ type: "tableRow", content: make(r, 1 + next(4)) })) });
      const table = schema.nodeFromJSON(json);
      if ((TableMap.get(table).problems ?? []).length > 0) continue;
      counted.even++;
      expect(hasHeaderRow(table), JSON.stringify(json).slice(0, 300)).toBe(byGrid(table));
      counted[hasHeaderRow(table) ? "header" : "plain"]++;
    }
    expect(counted.even).toBeGreaterThan(300);
    expect(counted.header).toBeGreaterThan(50);
    expect(counted.plain).toBeGreaterThan(50);
  });
});

// ─── Every other table: as with the bare extension ────────────────────────────

describe("a table that is not left short, next to one that is", () => {
  it("N6: one change that touches both evens it, and normalizes the selection, in the same round", () => {
    const editor = open(shortTable(), even("t2"));
    const { tr } = editor.state;
    const t2 = tableAt(editor, "t2");
    // A cell of t2 goes, text goes into the short table, and a row of t2 is selected as a node.
    tr.delete(t2.pos + t2.node.nodeSize - 2 - t2.node.lastChild!.lastChild!.nodeSize, t2.pos + t2.node.nodeSize - 2);
    tr.insertText("!", at(editor, "v3") + 2);
    tr.setSelection(NodeSelection.create(tr.doc, t2.pos + 2));
    const { state, transactions } = editor.state.applyTransaction(tr);
    expect(transactions.length).toBeGreaterThan(1);
    editor.view.updateState(state);
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(editor.state.selection).toBeInstanceOf(CellSelection);
    expect((editor.state.selection as CellSelection).isRowSelection()).toBe(true);
    expect(texts(tableAt(editor, "t1").node)).toContain("v3!");
    expect(leftShort(tableAt(editor, "t1").node)).toBe(true);
  });

  it("a short table inside a cell of an uneven one, and an uneven one inside a cell of a short one", () => {
    const holder = (type: string, inner: DocNode, attrs?: Record<string, unknown>): DocNode => ({ type, ...(attrs === undefined ? {} : { attrs }), content: [{ type: "paragraph" }, inner] });
    const editor = open(paragraph("p1", "Above"));
    const outer = tableOf("t1", row(holder("tableCell", shortTable("in-1"), { rowspan: 5 }), cell("b"), cell("c")), row(cell("d")));
    const short = shortTable("t3");
    short.content![3] = row(holder("tableCell", uneven("in-3")));
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, [editor.schema.nodeFromJSON(outer), editor.schema.nodeFromJSON(short)]));
    editor.state.doc.check();
    expect(rowLengths(tableAt(editor, "t1").node)).toEqual([3, 2]);
    expect(tableAt(editor, "t1").node.firstChild?.firstChild?.attrs.rowspan).toBe(2);
    expect(leftShort(tableAt(editor, "in-1").node)).toBe(true);
    expect(texts(tableAt(editor, "in-1").node)).toHaveLength(COLUMNS + ROWS);
    expect(leftShort(tableAt(editor, "t3").node)).toBe(true);
    expect(rowLengths(tableAt(editor, "in-3").node)).toEqual([3, 3]);
    // And cells can be selected in the one inside.
    select(editor, cellsFrom(editor, "u1", "u2"));
    expect(editor.state.selection).toBeInstanceOf(CellSelection);
  });

  /**
   * The same steps in the page editor and in an editor with the bare
   * extension, whose document holds a quote of the same size where the page
   * editor's holds the table left short: every position is the same.
   */
  it("300 random steps give the same page and the same selection as with the bare extension", () => {
    let seed = 11;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const short = shortTable("t1");
    const { editor: web } = mountDoc(doc(paragraph("p1", "Above"), short, even("t2"), paragraph("p2", "Below"), even("t3", "m")), { extensions: [RestHistory] });
    const bare = new Editor({ extensions: pageDocExtensions(), content: web.getJSON() });
    const start = web.state.doc.child(0).nodeSize;
    const { blockquote } = bare.schema.nodes;
    if (blockquote === undefined) throw new Error("no quote in the schema");
    // Set as the state, not by a transaction: the bare extension would fill the short table first.
    const rest = bare.schema.nodeFromJSON(web.getJSON());
    const twin = rest.copy(rest.content.replaceChild(1, blockquote.create(null, rest.child(1).content)));
    bare.view.updateState(EditorState.create({ doc: twin, plugins: bare.state.plugins }));
    web.view.updateState(EditorState.create({ doc: web.state.doc, plugins: web.state.plugins }));
    expect(bare.state.doc.child(1).type.name).toBe("blockquote");
    for (const editor of [web, bare]) editor.view.endOfTextblock = () => true;

    /** Where the short table (the quote) ends: both grow by the same text. */
    const base = (editor: Editor) => start + editor.state.doc.child(1).nodeSize;
    const outside = (editor: Editor) => editor.state.doc.content.size - base(editor);
    const tail = (editor: Editor) => JSON.stringify(editor.state.doc.content.cut(base(editor)).toJSON(), (key, value: unknown) => (key === "blockId" ? undefined : value));
    const seen = { cells: 0, repaired: 0, uneven: 0 };
    for (let i = 0; i < 300; i++) {
      const kind = next(8);
      const a = next(1_000_000);
      const b = next(1_000_000);
      const touch = next(2) === 0;
      // A key in a table that misses a place (the extension's one pass left it so) is not the extension's in the page
      // editor (fix round 5): the two differ there by design, so that key is not pressed.
      const { $head } = web.state.selection;
      const around = Array.from({ length: $head.depth + 1 }, (_, depth) => $head.node(depth)).reverse().find((node) => node.type.name === "table");
      if (kind === 6 && around !== undefined && missing(around) > 0) {
        seen.uneven++;
        continue;
      }
      const run = (editor: Editor) => {
        const cells: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (pos >= base(editor) && /cell/.test(String(node.type.spec.tableRole))) cells.push(pos);
        });
        const place = (n: number) => Selection.near(editor.state.doc.resolve(base(editor) + (n % outside(editor)))).from;
        const { tr } = editor.state;
        // Half of the changes also touch the short table (the quote in the other editor).
        if (touch) tr.insertText("z", start + 4);
        if (kind === 0 || cells.length < 4) editor.view.dispatch(tr.insertText("y", tr.mapping.map(place(a))));
        else if (kind === 1) {
          const pos = cells[a % cells.length]!;
          editor.view.dispatch(tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + editor.state.doc.nodeAt(pos)!.nodeSize)));
        } else if (kind === 2) {
          const pos = cells[a % cells.length]!;
          const node = editor.state.doc.nodeAt(pos)!;
          editor.view.dispatch(tr.setNodeMarkup(tr.mapping.map(pos), undefined, { ...node.attrs, colspan: 1 + (b % 3), rowspan: 1 + (a % 3) }));
        } else if (kind === 3) {
          const first = cells[a % cells.length]!;
          const second = cells.find((pos) => editor.state.doc.resolve(pos).node(1) === editor.state.doc.resolve(first).node(1) && pos !== first) ?? first;
          editor.view.dispatch(tr.setSelection(CellSelection.create(tr.doc, tr.mapping.map(first), tr.mapping.map(second))));
        } else if (kind === 4) editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, tr.mapping.map(cells[a % cells.length]!))));
        else if (kind === 5) {
          const [from, to] = [place(a), place(b)].sort((x, y) => x - y) as [number, number];
          editor.view.dispatch(tr.setSelection(TextSelection.between(tr.doc.resolve(tr.mapping.map(from)), tr.doc.resolve(tr.mapping.map(to)))));
        } else if (kind === 6) pressKey(editor, ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"][a % 5]!, { shiftKey: b % 2 === 0 });
        else if (outside(editor) > 60) pressKey(editor, "Backspace");
      };
      const outcome = (editor: Editor) => {
        try {
          run(editor);
          return "done";
        } catch (error) {
          return String(error);
        }
      };
      expect(outcome(web), `step ${i} (${kind})`).toBe(outcome(bare));
      expect(tail(web), `step ${i} (${kind}): page`).toBe(tail(bare));
      const theirs = bare.state.selection;
      const table = theirs instanceof CellSelection ? web.state.doc.resolve(theirs.$anchorCell.pos).node(-1) : null;
      if (table !== null && missing(table) > 0) {
        // The extension's one pass left a place of this table without a cell (merged cells that collide): it keeps its
        // selection of cells there, and the page editor keeps none in a table that misses a place (fix round 5).
        expect(web.state.selection.toJSON(), `step ${i} (${kind}): selection`).toEqual(Selection.near(web.state.doc.resolve(theirs.from), 1).toJSON());
        bare.view.dispatch(bare.state.tr.setSelection(Selection.near(bare.state.doc.resolve(theirs.from), 1)));
        seen.uneven++;
      } else expect(web.state.selection.toJSON(), `step ${i} (${kind}): selection`).toEqual(theirs.toJSON());
      if (web.state.selection instanceof CellSelection) seen.cells++;
      if (kind === 1) seen.repaired++;
      // A key can carry the cursor up into the short table: there the two editors are not the same page (the
      // quote of rows is no table), so the next step starts outside again.
      for (const editor of [web, bare]) {
        if (editor.state.selection.from < base(editor)) editor.view.dispatch(editor.state.tr.setSelection(Selection.near(editor.state.doc.resolve(base(editor)), 1)));
      }
    }
    expect(seen.cells).toBeGreaterThan(20);
    expect(seen.repaired).toBeGreaterThan(20);
    expect(seen.uneven).toBeLessThan(seen.cells);
    expect(leftShort(web.state.doc.child(1))).toBe(true);
    bare.destroy();
  });
});

// ─── Cells pasted into a table that is not short (fix round 5, C: N8) ─────────

const cellCount = (node: PMNode) => texts(node).length;

/** A 250-cell header over 250 rows of one cell: 500 cells that the extension's paste pads to 63,000. */
const WIDE_OVER_TALL = `<table><tr>${"<td>w</td>".repeat(250)}</tr>${"<tr><td>t</td></tr>".repeat(250)}</table>`;

describe("cells pasted into a table that is not short", () => {
  it("rows that the page format would leave short are pasted as the text of their cells, into the cell of the cursor", { timeout: 20_000 }, () => {
    const editor = open(even("t2"), paragraph("p1", "Below"));
    cursor(editor, "n1");
    const start = performance.now();
    paste(editor, { html: WIDE_OVER_TALL });
    const took = performance.now() - start;
    editor.state.doc.check();
    const table = tableAt(editor, "t2").node;
    expect(rowLengths(table)).toEqual([2, 2]);
    expect(cellCount(editor.state.doc)).toBe(4);
    const [first, ...others] = texts(table);
    expect(first!.replace(/\//g, "")).toBe(`n1${"w".repeat(250)}${"t".repeat(250)}`);
    expect(others).toEqual(["n2", "n3", "n4"]);
    expect(took, `${Math.round(took)} ms`).toBeLessThan(3000);
    editor.commands.undo();
    expect(texts(editor.state.doc)).toEqual(["n1", "n2", "n3", "n4"]);
  });

  it.each([3_000, 100_000])("a cell that reaches %i rows down passes the format's limit: its text is pasted, no row is added", { timeout: 20_000 }, (rowspan) => {
    const editor = open(even("t2"));
    cursor(editor, "n4");
    const start = performance.now();
    paste(editor, { html: `<table><tr><td rowspan="${rowspan}">tall</td><td>b</td></tr></table>` });
    const took = performance.now() - start;
    editor.state.doc.check();
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(texts(editor.state.doc).map((text) => text.replace(/\//g, ""))).toEqual(["n1", "n2", "n3", "n4tallb"]);
    expect(took, `${Math.round(took)} ms`).toBeLessThan(3000);
  });

  it("a cell wider than the format's widest (1,000 columns), and spans that cover more places than a table may: pasted as text", () => {
    const editor = open(even("t2"));
    cursor(editor, "n1");
    paste(editor, { html: `<table><tr><td colspan="1001">wide</td></tr></table>` });
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(texts(editor.state.doc)).toEqual(["n1wide", "n2", "n3", "n4"]);
    // 1,000 columns by 150 rows: within each limit of its own, 149,999 places past its cell.
    cursor(editor, "n2");
    paste(editor, { html: `<table><tr><td colspan="1000" rowspan="150">big</td></tr></table>` });
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(texts(editor.state.doc)).toEqual(["n1wide", "n2big", "n3", "n4"]);
  });

  it("over a selection of cells: the text goes into the cell the selection ends in, as typing over them does, and no cell is added or removed", () => {
    const editor = open(even("t2"));
    select(editor, cellsFrom(editor, "n1", "n4"));
    expect(editor.state.selection).toBeInstanceOf(CellSelection);
    paste(editor, { html: WIDE_OVER_TALL });
    editor.state.doc.check();
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    // The cell the selection ends in takes the text (n4), and the other selected cells are emptied.
    const [last, ...others] = texts(editor.state.doc).reverse();
    expect(last!.replace(/\//g, "")).toBe(`${"w".repeat(250)}${"t".repeat(250)}`);
    expect(others).toEqual(["", "", ""]);
  });

  it("every other paste goes to the extension as before: even cells, rows of different lengths, a merged cell cut by the copy, text", () => {
    const editor = open(even("t2"), paragraph("p1", "Below"));
    cursor(editor, "n1");
    paste(editor, { html: TWO_BY_TWO });
    expect(texts(editor.state.doc)).toEqual(["a", "b", "c", "d"]);
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    // Three cells over one: the extension evens the pasted rows and widens the table.
    cursor(editor, "a");
    paste(editor, { html: "<table><tr><td>1</td><td>2</td><td>3</td></tr><tr><td>4</td></tr></table>" });
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([3, 3]);
    expect(texts(editor.state.doc)).toEqual(["1", "2", "3", "4", "", ""]);
    // The first row of a cell merged over two rows: the extension adds the row it reaches.
    cursor(editor, "4");
    paste(editor, { html: '<table><tr><td rowspan="2">m</td><td>x</td></tr></table>' });
    expect(texts(editor.state.doc).filter((text) => text !== "")).toEqual(["1", "2", "3", "m", "x"]);
    expect(tableAt(editor, "t2").node.childCount).toBe(3);
    cursor(editor, "x");
    paste(editor, { text: "plain" });
    expect(texts(editor.state.doc)).toContain("xplain");
    // Cells pasted outside every table are a table, as ever.
    editor.commands.setTextSelection(at(editor, "Below") + 5);
    paste(editor, { html: TWO_BY_TWO });
    let tables = 0;
    editor.state.doc.descendants((node) => void (tables += node.type.name === "table" ? 1 : 0));
    expect(tables).toBe(2);
  });

  it("the decision is the page format's: as many missing places as it fills are handed over, one more is text", () => {
    // 10 cells over r rows of one cell: 9 × r places missing; the format fills up to 100 + 20 × (cells + rows).
    const html = (rows: number) => `<table><tr>${"<td>w</td>".repeat(10)}</tr>${"<tr><td>t</td></tr>".repeat(rows)}</table>`;
    const filled = open(even("t2"));
    cursor(filled, "n1");
    paste(filled, { html: html(30) });
    expect(tableAt(filled, "t2").node.childCount).toBe(31);
    expect(new Set(rowLengths(tableAt(filled, "t2").node))).toEqual(new Set([10]));
    destroyMounted();
    // 1 header cell of 1,000 columns over 200 rows of one cell: 199,800 places missing.
    const text = open(even("t2"));
    cursor(text, "n1");
    paste(text, { html: `<table><tr><td colspan="1000">w</td></tr>${"<tr><td>t</td></tr>".repeat(200)}</table>` });
    expect(rowLengths(tableAt(text, "t2").node)).toEqual([2, 2]);
    // One row of 30 cells, one of them reaching 100 rows down (within what rows may reach): the extension would add
    // 99 rows and fill 29 places in each, 2,871, more than the format fills for 30 cells in 100 rows (2,700).
    cursor(text, "n2");
    paste(text, { html: `<table><tr><td rowspan="100">r</td>${"<td>c</td>".repeat(29)}</tr></table>` });
    expect(rowLengths(tableAt(text, "t2").node)).toEqual([2, 2]);
    expect(texts(text.state.doc)[1]!.replace(/\//g, "")).toBe(`n2r${"c".repeat(29)}`);
  });

  it("outside a table such cells are no cells pasted into a table: they arrive as the table they are", () => {
    const editor = open(even("t2"), paragraph("p1", "Below"));
    cursor(editor, "Below");
    paste(editor, { html: `<table><tr><td colspan="1000">w</td></tr>${"<tr><td>t</td></tr>".repeat(200)}</table>` });
    editor.state.doc.check();
    const tables: PMNode[] = [];
    editor.state.doc.descendants((node) => void (node.type.name === "table" && tables.push(node)));
    expect(tables.map((table) => rowLengths(table))).toEqual([[2, 2], Array.from({ length: 201 }, () => 1)]);
    expect(texts(tables[1]!).join("")).toBe(`w${"t".repeat(200)}`);
  });

  it("cells that arrive without their row, and a span that is no whole number, are judged the same", () => {
    const editor = open(even("t2"));
    const { schema } = editor;
    const pasteSlice = (slice: Slice) => editor.view.someProp("handlePaste", (handle) => handle(editor.view, clipboard("paste").event as ClipboardEvent, slice));
    const cellNode = (text: string, attrs: Record<string, unknown>) => schema.nodeFromJSON({ type: "tableCell", attrs, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    // Two cells, no row around them: the extension reads them as one row.
    cursor(editor, "n1");
    expect(pasteSlice(new Slice(Fragment.fromArray([cellNode("tall", { rowspan: 5000 }), cellNode("b", {})]), 0, 0))).toBe(true);
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(texts(editor.state.doc).map((text) => text.replace(/\//g, ""))).toEqual(["n1tallb", "n2", "n3", "n4"]);
    // The format reads 4999.5 as 1; the extension's padding counts 4,999 rows for it.
    cursor(editor, "n2");
    expect(pasteSlice(new Slice(Fragment.from(schema.nodes.tableRow!.create(null, [cellNode("half", { rowspan: 4999.5 }), cellNode("c", {})])), 0, 0))).toBe(true);
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(texts(editor.state.doc).map((text) => text.replace(/\//g, ""))).toEqual(["n1tallb", "n2halfc", "n3", "n4"]);
  });
});

// ─── A pasted span that is no number of at least 1 (T103) ──────────────────────

/** Spans the page format reads as 1 and prosemirror-tables pads with as they are: "1e5" rows, ten million cells. */
const ODD_SPANS = ["2e4", "1e5", "-10000000", "abc"] as const;
const tablesIn = (node: PMNode) => {
  const found: PMNode[] = [];
  node.descendants((child) => void (child.type.name === "table" && found.push(child)));
  return found;
};

describe("a pasted span that is not a finite number of at least 1 (T103)", () => {
  for (const attr of ["colspan", "rowspan"] as const) {
    for (const value of ODD_SPANS) {
      const html = `<table><tr><td ${attr}="${value}">odd</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>`;

      it(`${attr}="${value}" pasted into a cell: its text goes into the cell of the cursor, no cell is added`, { timeout: 10_000 }, () => {
        const editor = open(even("t2"), paragraph("p1", "Below"));
        cursor(editor, "n1");
        const start = performance.now();
        paste(editor, { html });
        const took = performance.now() - start;
        editor.state.doc.check();
        expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
        expect(texts(editor.state.doc).map((text) => text.replace(/\//g, ""))).toEqual(["n1oddbcd", "n2", "n3", "n4"]);
        expect(took, `${Math.round(took)} ms`).toBeLessThan(2000);
      });

      it(`${attr}="${value}" pasted outside every table: its text is pasted, no table arrives`, { timeout: 10_000 }, () => {
        const editor = open(even("t2"), paragraph("p1", "Below"));
        editor.commands.setTextSelection(at(editor, "Below") + 5);
        const start = performance.now();
        paste(editor, { html });
        const took = performance.now() - start;
        editor.state.doc.check();
        expect(tablesIn(editor.state.doc).map((table) => rowLengths(table))).toEqual([[2, 2]]);
        const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, "/");
        for (const piece of ["odd", "b", "c", "d"]) expect(text).toContain(piece);
        expect(took, `${Math.round(took)} ms`).toBeLessThan(2000);
      });
    }
  }

  it("a span of Infinity, of 0 or of NaN in a slice is pasted as text too", () => {
    const editor = open(even("t2"));
    const { schema } = editor;
    const pasteSlice = (slice: Slice) => editor.view.someProp("handlePaste", (handle) => handle(editor.view, clipboard("paste").event as ClipboardEvent, slice));
    const cellNode = (text: string, attrs: Record<string, unknown>) => schema.nodeFromJSON({ type: "tableCell", attrs, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    for (const [name, attrs] of [
      ["n1", { rowspan: Number.POSITIVE_INFINITY }],
      ["n2", { colspan: 0 }],
      ["n3", { colspan: Number.NaN }],
    ] as const) {
      cursor(editor, name);
      expect(pasteSlice(new Slice(Fragment.from(schema.nodes.tableRow!.create(null, [cellNode("x", attrs), cellNode("y", {})])), 0, 0))).toBe(true);
    }
    expect(rowLengths(tableAt(editor, "t2").node)).toEqual([2, 2]);
    expect(texts(editor.state.doc).map((text) => text.replace(/\//g, ""))).toEqual(["n1xy", "n2xy", "n3xy", "n4"]);
  });

  it("such a cell in a table inside a pasted quote: the quote arrives with the cell's text, and no table", { timeout: 10_000 }, () => {
    const editor = open(even("t2"), paragraph("p1", "Below"));
    editor.commands.setTextSelection(at(editor, "Below") + 5);
    const start = performance.now();
    paste(editor, { html: '<p>lead</p><blockquote><p>quoted</p><table><tr><td rowspan="1e5">deep</td><td>e</td></tr></table></blockquote><p>tail</p>' });
    const took = performance.now() - start;
    editor.state.doc.check();
    expect(tablesIn(editor.state.doc)).toHaveLength(1);
    const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, "/");
    for (const piece of ["lead", "quoted", "deep", "e", "tail"]) expect(text).toContain(piece);
    expect(took, `${Math.round(took)} ms`).toBeLessThan(2000);
  });

  it("an ordinary merged cell is pasted as before, into a table and outside every table", () => {
    const merged = '<table><tr><td colspan="2">m</td></tr><tr><td>x</td><td>y</td></tr></table>';
    const editor = open(even("t2"), paragraph("p1", "Below"));
    cursor(editor, "n1");
    paste(editor, { html: merged });
    const table = tableAt(editor, "t2").node;
    expect(rowLengths(table)).toEqual([1, 2]);
    expect(table.child(0).child(0).attrs.colspan).toBe(2);
    expect(texts(editor.state.doc)).toEqual(["m", "x", "y"]);
    editor.commands.setTextSelection(at(editor, "Below") + 5);
    paste(editor, { html: merged });
    const tables = tablesIn(editor.state.doc);
    expect(tables).toHaveLength(2);
    expect(rowLengths(tables[1]!)).toEqual([1, 2]);
    expect(tables[1]!.child(0).child(0).attrs.colspan).toBe(2);
  });
});
