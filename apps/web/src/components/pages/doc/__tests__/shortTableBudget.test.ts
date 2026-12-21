// @vitest-environment jsdom
/**
 * Tables left short for want of budget, in the editor (spec 079 T097 fix
 * round 5, A).
 *
 * The page format fills the short rows of the tables of one page from one
 * budget (`FILLER_BUDGET`); a table past it arrives in the editor with places
 * without a cell although it is small enough to be filled. Nothing may read it
 * as a grid while it is so, and the table extension, which fills a table that a
 * change touches, fills in one round no more than the same budget: one change
 * that touches every table of the page (three blocks removed above them do)
 * must not fill them all.
 *
 * The budget is 300 places here, so that small tables pass it. Each table of
 * these tests misses 90 places and may be filled by its own size.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { CellSelection } from "@tiptap/pm/tables";
import type { DocNode } from "@axon/page-doc";
import { RestHistory } from "../docHistory";
import { tableActionBlocked, tableTargetAt, UNEVEN } from "../tableActions";
import { leftShort } from "../tableRepairLimit";
import { paste, pressKey, typeText } from "./editorHarness";
import { destroyMounted, doc, mountDoc, paragraph, stubLayout } from "./harness";

vi.mock("@axon/page-doc", async (original) => ({ ...(await original<typeof import("@axon/page-doc")>()), FILLER_BUDGET: 300 }));

beforeAll(() => stubLayout());
afterEach(() => destroyMounted());

const cell = (text: string, type = "tableCell"): DocNode => ({ type, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const row = (...cells: DocNode[]): DocNode => ({ type: "tableRow", content: cells });

/** Ten header cells a1… over ten rows of one cell: 90 places without a cell, few enough for the format to fill. */
const ragged = (name: string): DocNode => ({
  type: "table",
  attrs: { blockId: name },
  content: [row(...Array.from({ length: 10 }, (_, i) => cell(`${name}h${i + 1}`, "tableHeader"))), ...Array.from({ length: 10 }, (_, i) => row(cell(`${name}v${i + 1}`)))],
});
const RAGGED = [1, ...Array.from({ length: 10 }, () => 1)].map((n, i) => (i === 0 ? 10 : n));
const EVEN = Array.from({ length: 11 }, () => 10);
const NAMES = ["a", "b", "c", "d", "e"];

/** Four paragraphs, then five such tables: 450 places missing, 300 in the budget. */
function open(): Editor {
  const { editor } = mountDoc(doc(...["p1", "p2", "p3", "p4"].map((id) => paragraph(id, id)), ...NAMES.map(ragged)), { extensions: [RestHistory] });
  return editor;
}

function tableOf(editor: Editor, name: string): { node: PMNode; pos: number } {
  let found: { node: PMNode; pos: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && node.attrs.blockId === name) found = { node, pos };
  });
  if (found === null) throw new Error(`no table ${name}`);
  return found;
}
const lengths = (editor: Editor, name: string) => {
  const { node } = tableOf(editor, name);
  return Array.from({ length: node.childCount }, (_, i) => node.child(i).childCount);
};
const allLengths = (editor: Editor) => NAMES.map((name) => lengths(editor, name));

function at(editor: Editor, text: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === text) found = pos;
  });
  if (found < 0) throw new Error(`no text ${text}`);
  return found;
}
const cursor = (editor: Editor, text: string) => editor.commands.setTextSelection(at(editor, text) + text.length);

function cellTexts(node: PMNode): string[] {
  const out: string[] = [];
  node.descendants((child) => {
    const role: unknown = child.type.spec.tableRole;
    if (role === "cell" || role === "header_cell") out.push(child.textContent);
  });
  return out;
}

function command(editor: Editor, name: string): boolean {
  const run = (editor.commands as unknown as Record<string, (() => boolean) | undefined>)[name];
  if (run === undefined) throw new Error(`no command ${name}`);
  return run();
}

describe("tables left short for want of budget, in the editor", () => {
  it("are as they came when the page opens, and none is taken for one that stays short for good", () => {
    const editor = open();
    expect(allLengths(editor)).toEqual(NAMES.map(() => RAGGED));
    expect(NAMES.map((name) => leftShort(tableOf(editor, name).node))).toEqual(NAMES.map(() => false));
  });

  it("one change that touches all of them fills what the budget holds, in the order of the page: three tables, and the other two keep every cell", () => {
    const editor = open();
    const before = NAMES.map((name) => cellTexts(tableOf(editor, name).node));
    // Three blocks removed above: the table extension takes every block after them for changed.
    const third = editor.state.doc.child(2);
    let end = 0;
    editor.state.doc.forEach((node, pos) => {
      if (node === third) end = pos + node.nodeSize;
    });
    editor.view.dispatch(editor.state.tr.delete(0, end));
    editor.state.doc.check();
    expect(allLengths(editor)).toEqual([EVEN, EVEN, EVEN, RAGGED, RAGGED]);
    expect(NAMES.map((name) => cellTexts(tableOf(editor, name).node).filter((text) => text !== ""))).toEqual(before);
    // What is left to fill is within the budget now: the next change that touches them fills them.
    editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.child(0).nodeSize));
    cursor(editor, "dv3");
    typeText(editor, "x");
    expect(lengths(editor, "d")).toEqual(EVEN);
  });

  it("the command that repairs tables fills what the budget holds, too", () => {
    const editor = open();
    expect(command(editor, "fixTables")).toBe(true);
    expect(allLengths(editor)).toEqual([EVEN, EVEN, EVEN, RAGGED, RAGGED]);
  });

  it("typing in one the budget reaches fills that one, as the extension always did; typing in one past the budget changes its cell and no more", () => {
    const editor = open();
    cursor(editor, "av3");
    typeText(editor, "x");
    expect(allLengths(editor)).toEqual([EVEN, RAGGED, RAGGED, RAGGED, RAGGED]);
    // b, c and d are within the budget now (270 places); e is past it.
    const before = cellTexts(tableOf(editor, "e").node);
    cursor(editor, "ev3");
    typeText(editor, "x");
    pressKey(editor, "Enter");
    typeText(editor, "y");
    expect(lengths(editor, "e")).toEqual(RAGGED);
    expect(cellTexts(tableOf(editor, "e").node)).toEqual(before.map((text) => (text === "ev3" ? "ev3xy" : text)));
    editor.state.doc.check();
  });

  it("no selection of cells stays in one while it has a place without a cell, within the budget or past it", () => {
    const editor = open();
    for (const name of ["a", "e"]) {
      const first = at(editor, `${name}h2`) - 2;
      const last = at(editor, `${name}v3`) - 2;
      editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, first, last)));
      expect(editor.state.selection, name).toBeInstanceOf(TextSelection);
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, first)));
      expect(editor.state.selection, name).toBeInstanceOf(TextSelection);
      expect(command(editor, "selectAll") || true).toBe(true);
      cursor(editor, `${name}v3`);
      expect((editor.commands as unknown as { setCellSelection: (p: { anchorCell: number; headCell: number }) => boolean }).setCellSelection({ anchorCell: first, headCell: last })).toBe(false);
      expect(editor.state.selection, name).toBeInstanceOf(TextSelection);
    }
    expect(allLengths(editor)).toEqual(NAMES.map(() => RAGGED));
  });

  it("the mouse, the keys, a paste of cells and the commands on rows and columns do not read its grid", () => {
    const editor = open();
    editor.view.posAtCoords = ({ left }) => ({ pos: left, inside: left - 1, affinity: 1 });
    editor.view.endOfTextblock = () => true;
    const before = editor.state.doc;
    for (const name of ["a", "e"]) {
      cursor(editor, `${name}h2`);
      // A drag to another cell, and a click with shift.
      const pointer = at(editor, `${name}v3`);
      const { node } = editor.view.domAtPos(at(editor, `${name}h2`));
      const target = node instanceof Element ? node : node.parentElement!;
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: at(editor, `${name}h2`) }));
      const over = editor.view.domAtPos(pointer).node;
      (over instanceof Element ? over : over.parentElement!).dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: pointer }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(editor.state.selection, name).toBeInstanceOf(TextSelection);
      (over instanceof Element ? over : over.parentElement!).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, shiftKey: true, clientX: pointer }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(editor.state.selection, name).toBeInstanceOf(TextSelection);
      // Arrows with shift at the edge of a cell.
      cursor(editor, `${name}v3`);
      pressKey(editor, "ArrowDown", { shiftKey: true });
      pressKey(editor, "ArrowRight", { shiftKey: true });
      expect(editor.state.selection, name).toBeInstanceOf(TextSelection);
      for (const run of ["addRowAfter", "addColumnBefore", "deleteRow", "deleteColumn", "mergeCells", "splitCell", "toggleHeaderRow", "toggleHeaderColumn"]) {
        cursor(editor, `${name}v3`);
        expect(command(editor, run), `${run} in ${name}`).toBe(false);
      }
      expect(editor.state.doc.eq(before), name).toBe(true);
      const target2 = tableTargetAt(editor.state, at(editor, `${name}v3`));
      expect(target2 === null ? null : tableActionBlocked(target2, "addRowBelow")).toBe(UNEVEN);
    }
    // Cells pasted into a cell of one: their text, in that cell.
    cursor(editor, "ev3");
    paste(editor, { html: "<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>" });
    expect(lengths(editor, "e")).toEqual(RAGGED);
    expect(cellTexts(tableOf(editor, "e").node)).toContain("ev31234");
    editor.state.doc.check();
  });

  it("removing a selection across its cells clears the text and keeps the cells, as in a table that stays short", () => {
    const editor = open();
    const before = cellTexts(tableOf(editor, "e").node);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at(editor, "eh9") + 1, at(editor, "ev2") + 1)));
    pressKey(editor, "Delete");
    editor.state.doc.check();
    expect(lengths(editor, "e")).toEqual(RAGGED);
    expect(cellTexts(tableOf(editor, "e").node)).toEqual(before.map((text) => ({ eh9: "e", eh10: "", ev1: "", ev2: "v2" })[text] ?? text));
  });
});
