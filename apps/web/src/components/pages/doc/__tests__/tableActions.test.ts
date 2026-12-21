/**
 * T097 fix round 1, C2: the table actions on tables whose rows have different
 * lengths or whose merged cells reach past the table or over another cell.
 *
 * As it is (not repaired), every action is disabled with its reason and
 * changes nothing: `TableMap` reads a missing place as the first cell, so no
 * action may run on such a table. Repaired as the package reads it, every
 * action from every cell gives a valid, even table that keeps the text of
 * every cell it does not delete.
 */
import { describe, expect, it } from "vitest";
import { EditorState } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import type { Node as PMNode } from "@tiptap/pm/model";
import { pageDocSchema, repairTable } from "@axon/page-doc";
import type { DocNode } from "@axon/page-doc";
import { UNEVEN, tableActionBlocked, tableActionTransaction, tableTargetAt } from "../tableActions";
import type { TableActionId } from "../tableActions";

const para = (text: string): DocNode => (text === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text }] });
const cell = (text: string, attrs?: Record<string, unknown>, type = "tableCell"): DocNode => ({ type, ...(attrs ? { attrs } : {}), content: [para(text)] });
const row = (...cells: DocNode[]): DocNode => (cells.length === 0 ? { type: "tableRow" } : { type: "tableRow", content: cells });
const table = (...rows: DocNode[]): DocNode => ({ type: "table", attrs: { blockId: "t1" }, content: rows });

const SHAPES: Array<[string, DocNode]> = [
  ["rows of 3 and 2", table(row(cell("a"), cell("b"), cell("c")), row(cell("d"), cell("e")))],
  ["rows of 2 and 3", table(row(cell("a"), cell("b")), row(cell("c"), cell("d"), cell("e")))],
  ["an empty row", table(row(cell("a"), cell("b")), row(), row(cell("c"), cell("d")))],
  ["a span past the edge", table(row(cell("a", { rowspan: 3 }), cell("b")), row(cell("c")))],
  ["two overlapping spans", table(row(cell("a"), cell("b", { rowspan: 2 })), row(cell("c", { colspan: 2 })), row(cell("d"), cell("e")))],
];

const ACTIONS: TableActionId[] = [
  "addRowAbove",
  "addRowBelow",
  "addColumnBefore",
  "addColumnAfter",
  "deleteRow",
  "deleteColumn",
  "moveRowUp",
  "moveRowDown",
  "moveColumnBefore",
  "moveColumnAfter",
  "sortAscending",
  "sortDescending",
  "toggleHeaderRow",
  "deleteTable",
];

function stateOf(tableJson: DocNode): EditorState {
  return EditorState.create({ schema: pageDocSchema, doc: pageDocSchema.nodeFromJSON({ type: "doc", content: [tableJson, para("after")] }) });
}

/** Positions inside the first paragraph of every cell of the first table, with the cell's text. */
function cellPlaces(state: EditorState): Array<{ pos: number; text: string }> {
  const out: Array<{ pos: number; text: string }> = [];
  state.doc.child(0).descendants((node, pos) => {
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      out.push({ pos: 1 + pos + 2, text: node.textContent });
      return false;
    }
    return true;
  });
  return out;
}

function texts(node: PMNode): string[] {
  const out: string[] = [];
  node.descendants((n) => {
    if (n.type.name === "tableCell" || n.type.name === "tableHeader") {
      if (n.textContent !== "") out.push(n.textContent);
      return false;
    }
    return true;
  });
  return out.sort();
}

describe("as stored, not repaired", () => {
  it.each(SHAPES)("%s: every action from every cell is disabled with its reason and changes nothing", (_name, shape) => {
    const state = stateOf(shape);
    expect(TableMap.get(state.doc.child(0)).problems).toBeTruthy();
    for (const place of cellPlaces(state)) {
      const target = tableTargetAt(state, place.pos);
      expect(target, place.text).not.toBeNull();
      if (target === null) continue;
      for (const action of ACTIONS) {
        expect(tableActionBlocked(target, action), `${action} from ${place.text}`).toBe(UNEVEN);
        expect(tableActionTransaction(state, target, action), `${action} from ${place.text}`).toBeNull();
      }
    }
  });
});

describe("repaired as the package reads it", () => {
  it.each(SHAPES)("%s: every action from every cell keeps every cell's text it does not delete, and the table even", (_name, shape) => {
    const state = stateOf(repairTable(shape));
    const tableBefore = state.doc.child(0);
    expect(TableMap.get(tableBefore).problems ?? null).toBeNull();
    const all = texts(tableBefore);
    for (const place of cellPlaces(state)) {
      const target = tableTargetAt(state, place.pos);
      if (target === null) throw new Error(`no target at ${place.text}`);
      const map = TableMap.get(tableBefore);
      for (const action of ACTIONS) {
        const context = `${action} from "${place.text}"`;
        if (tableActionBlocked(target, action) !== null) continue;
        const tr = tableActionTransaction(state, target, action, "ar");
        if (tr === null) continue;
        expect(() => tr.doc.check(), context).not.toThrow();
        if (action === "deleteTable") continue;
        const after = tr.doc.child(0);
        expect(after.type.name, context).toBe("table");
        expect(after.attrs.blockId, context).toBe("t1");
        expect(TableMap.get(after).problems ?? null, context).toBeNull();
        let gone: string[] = [];
        if (action === "deleteRow" || action === "deleteColumn") {
          // The texts of the cells in the deleted row or column, and only those, may go.
          const cells = map.cellsInRect(
            action === "deleteRow"
              ? { left: 0, right: map.width, top: target.cell.top, bottom: target.cell.top + 1 }
              : { left: target.cell.left, right: target.cell.left + 1, top: 0, bottom: map.height },
          );
          gone = cells.map((pos) => tableBefore.nodeAt(pos)?.textContent ?? "").filter((t) => t !== "");
        }
        const kept = [...all];
        for (const t of gone) kept.splice(kept.indexOf(t), 1);
        expect(texts(after), context).toEqual(kept.sort());
      }
    }
  });
});
