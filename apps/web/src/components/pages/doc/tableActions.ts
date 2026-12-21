/**
 * What the table controls do (spec 079 T097), on an editor state: each action
 * is one transaction on the table that holds a given cell. Rows and columns
 * are added and deleted with prosemirror-tables' own functions (through
 * `@tiptap/pm/tables`, the installed table extension's); moving, sorting and
 * the header row are `tableTransforms.ts`, written into the table in place, so
 * the table node and its block id stay.
 *
 * Merged cells: an action that would split or misplace one, or delete part of
 * it, is disabled with its reason. Adding a row or a column inside a merged
 * cell's span widens the cell, which keeps it whole.
 *
 * A table whose rows have different lengths, or whose merged cells reach past
 * it or over another cell (`TableMap.problems`), has places no cell holds:
 * every action on it is disabled (`UNEVEN`), so none reads a missing cell.
 * The package repairs such a table when it reads it, and the table extension
 * when one arrives in the editor (a paste, a remote change), within the same
 * limit: a table that would need more filler cells than the page format allows
 * (`leftShort`, `tableRepairLimit.ts`) keeps its short rows in both, its
 * actions stay disabled, and its grid is never read, here or by the extension
 * (spec 079 T097 fix rounds 1, 3 and 4: C2, R2-5 and N5).
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { TableMap, addColumn, addRow, removeColumn, removeRow } from "@tiptap/pm/tables";
import type { TableRect } from "@tiptap/pm/tables";
import {
  HEADER_STAYS,
  hasHeaderColumn,
  MERGED_COLUMN,
  MERGED_ROW,
  hasHeaderRow,
  headerRowBlocked,
  moveColumn,
  moveColumnBlocked,
  moveRow,
  moveRowBlocked,
  rowAfterSort,
  sortBlocked,
  sortRows,
  tableCells,
  toggleHeaderRow,
} from "./tableTransforms";
import type { CellBox } from "./tableTransforms";
import { leftShort } from "./tableRepairLimit";
import { pathTo } from "./liveMove";
import type { Reorder } from "./liveMove";

export type TableActionId =
  | "addRowAbove"
  | "addRowBelow"
  | "addColumnBefore"
  | "addColumnAfter"
  | "deleteRow"
  | "deleteColumn"
  | "moveRowUp"
  | "moveRowDown"
  | "moveColumnBefore"
  | "moveColumnAfter"
  | "sortAscending"
  | "sortDescending"
  | "toggleHeaderRow"
  | "deleteTable";

/** The table a control acts on and the cell it acts from. */
export type TableTarget = {
  /** Position of the table node. */
  tablePos: number;
  table: PMNode;
  /** The cell's rectangle (rows `top`..`bottom - 1`, columns `left`..`right - 1`). */
  cell: CellBox;
};

const CELL_TYPES: ReadonlySet<string> = new Set(["tableCell", "tableHeader"]);

/** The reason on every action of such a table (fix round 3, R2-3): what is wrong, and no promise that reopening repairs it. */
export const UNEVEN = "This table's rows have different lengths, too many to fill in with empty cells, so rows and columns cannot be changed here.";

/** Whether the table has places no cell holds, or a cell held twice (widths alone that disagree misplace nothing). */
export function tableUneven(table: PMNode): boolean {
  // Left short: uneven for good, and its grid is not to be read at all.
  if (leftShort(table)) return true;
  const problems = TableMap.get(table).problems ?? [];
  return problems.some((problem) => problem.type !== "colwidth mismatch");
}

/** The table and cell holding `pos`, or null outside a table. */
export function tableTargetAt(state: EditorState, pos: number): TableTarget | null {
  if (pos < 0 || pos > state.doc.content.size) return null;
  const $pos = state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    if (!CELL_TYPES.has($pos.node(depth).type.name)) continue;
    const tableDepth = depth - 2;
    if (tableDepth < 0 || $pos.node(tableDepth).type.name !== "table") return null;
    const table = $pos.node(tableDepth);
    const tablePos = tableDepth === 0 ? -1 : $pos.before(tableDepth);
    if (tablePos < 0) return null;
    const cellOffset = $pos.before(depth) - (tablePos + 1);
    const node = table.nodeAt(cellOffset);
    if (node === null) return null;
    if (tableUneven(table)) {
      // The map of such a table is not to be trusted: the place is the row and the index in it, for the controls to show.
      const row = $pos.index(depth - 2);
      const col = $pos.index(depth - 1);
      return { tablePos, table, cell: { node, top: row, left: col, bottom: row + 1, right: col + 1 } };
    }
    const rect = TableMap.get(table).findCell(cellOffset);
    return { tablePos, table, cell: { node, top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right } };
  }
  return null;
}

function rectOf(target: TableTarget): TableRect {
  const map = TableMap.get(target.table);
  const { top, left, bottom, right } = target.cell;
  return { map, tableStart: target.tablePos + 1, table: target.table, top, left, bottom, right };
}

const spansRow = (cell: CellBox, row: number) => cell.top <= row && row < cell.bottom && cell.bottom - cell.top > 1;
const spansColumn = (cell: CellBox, col: number) => cell.left <= col && col < cell.right && cell.right - cell.left > 1;

/** Why an action cannot be taken from this cell, or null when it can. */
export function tableActionBlocked(target: TableTarget, action: TableActionId): string | null {
  const { table, cell } = target;
  if (tableUneven(table)) return UNEVEN;
  const map = TableMap.get(table);
  switch (action) {
    case "addRowAbove":
      return hasHeaderRow(table) && cell.top === 0 ? HEADER_STAYS : null;
    case "addRowBelow":
    case "addColumnBefore":
    case "addColumnAfter":
    case "deleteTable":
      return null;
    case "deleteRow":
      if (map.height <= 1) return "A table keeps at least one row.";
      if (cell.bottom - cell.top > 1 || tableCells(table).some((c) => spansRow(c, cell.top))) return MERGED_ROW;
      return null;
    case "deleteColumn":
      if (map.width <= 1) return "A table keeps at least one column.";
      if (cell.right - cell.left > 1 || tableCells(table).some((c) => spansColumn(c, cell.left))) return MERGED_COLUMN;
      return null;
    case "moveRowUp":
    case "moveRowDown":
      return cell.bottom - cell.top > 1 ? MERGED_ROW : moveRowBlocked(table, cell.top, action === "moveRowUp" ? -1 : 1);
    case "moveColumnBefore":
    case "moveColumnAfter":
      return cell.right - cell.left > 1 ? MERGED_COLUMN : moveColumnBlocked(table, cell.left, action === "moveColumnBefore" ? -1 : 1);
    case "sortAscending":
    case "sortDescending":
      return sortBlocked(table);
    case "toggleHeaderRow":
      return headerRowBlocked(table);
  }
}

/** The table's inside replaced by `next`'s rows: the table node itself (its id, its direction) stays. */
function replaceRows(tr: Transaction, target: TableTarget, next: PMNode): Transaction {
  return tr.replaceWith(target.tablePos + 1, target.tablePos + target.table.nodeSize - 1, next.content);
}

/**
 * The cells an added row or column brought get the type of their place, not
 * of the cell next to them (prosemirror-tables copies the neighbour's): a
 * header cell in the header row, or in a header column, and a plain cell
 * elsewhere, so a header cell spanning rows does not put one in the body.
 */
function typeAddedCells(tr: Transaction, tablePos: number, added: { row: number } | { column: number }, headerRow: boolean, headerColumn: boolean): Transaction {
  const table = tr.doc.nodeAt(tablePos);
  const header = tr.doc.type.schema.nodes.tableHeader;
  const plain = tr.doc.type.schema.nodes.tableCell;
  if (table === null || table.type.name !== "table" || header === undefined || plain === undefined) return tr;
  const map = TableMap.get(table);
  const seen = new Set<number>();
  for (const offset of map.map) {
    if (seen.has(offset)) continue;
    seen.add(offset);
    const rect = map.findCell(offset);
    const fresh = "row" in added ? rect.top === added.row && rect.bottom === added.row + 1 : rect.left === added.column && rect.right === added.column + 1;
    if (!fresh) continue;
    const node = table.nodeAt(offset);
    if (node === null) continue;
    // Only a cell the action made: an empty one; a widened cell starts before the new row or column.
    const type = (headerRow && rect.top === 0) || (headerColumn && rect.left === 0 && "row" in added) ? header : plain;
    if (node.type !== type) tr.setNodeMarkup(tablePos + 1 + offset, type, node.attrs, node.marks);
  }
  return tr;
}

/** Puts the cursor at the end of the cell covering (row, col) of the table at `tablePos`. */
function cursorInCell(tr: Transaction, tablePos: number, row: number, col: number): Transaction {
  const table = tr.doc.nodeAt(tablePos);
  if (table === null || table.type.name !== "table") return tr;
  const map = TableMap.get(table);
  const r = Math.max(0, Math.min(row, map.height - 1));
  const c = Math.max(0, Math.min(col, map.width - 1));
  const cellPos = tablePos + 1 + (map.map[r * map.width + c] ?? 0);
  const cell = tr.doc.nodeAt(cellPos);
  if (cell === null) return tr;
  return tr.setSelection(TextSelection.near(tr.doc.resolve(cellPos + cell.nodeSize - 1), -1));
}

/**
 * The transaction of an action from this cell, or null when it is blocked or
 * changes nothing. The cursor ends in the cell the action started from (where
 * it went), so a repeated action goes on from there.
 */
export function tableActionTransaction(state: EditorState, target: TableTarget, action: TableActionId, locale?: string): Transaction | null {
  if (tableActionBlocked(target, action) !== null) return null;
  const { table, cell, tablePos } = target;
  const tr = state.tr;
  const rect = rectOf(target);
  const headerRow = hasHeaderRow(table);
  const headerColumn = hasHeaderColumn(table);
  switch (action) {
    case "addRowAbove":
      addRow(tr, rect, cell.top);
      return cursorInCell(typeAddedCells(tr, tablePos, { row: cell.top }, headerRow, headerColumn), tablePos, cell.top + 1, cell.left);
    case "addRowBelow":
      addRow(tr, rect, cell.bottom);
      return cursorInCell(typeAddedCells(tr, tablePos, { row: cell.bottom }, headerRow, headerColumn), tablePos, cell.top, cell.left);
    case "addColumnBefore":
      addColumn(tr, rect, cell.left);
      return cursorInCell(typeAddedCells(tr, tablePos, { column: cell.left }, headerRow, headerColumn), tablePos, cell.top, cell.left + 1);
    case "addColumnAfter":
      addColumn(tr, rect, cell.right);
      return cursorInCell(typeAddedCells(tr, tablePos, { column: cell.right }, headerRow, headerColumn), tablePos, cell.top, cell.left);
    case "deleteRow":
      removeRow(tr, rect, cell.top);
      return cursorInCell(tr, tablePos, cell.top, cell.left);
    case "deleteColumn":
      removeColumn(tr, rect, cell.left);
      return cursorInCell(tr, tablePos, cell.top, cell.left);
    case "moveRowUp":
    case "moveRowDown": {
      const delta = action === "moveRowUp" ? -1 : 1;
      const next = moveRow(table, cell.top, delta);
      return next === null ? null : cursorInCell(replaceRows(tr, target, next), tablePos, cell.top + delta, cell.left);
    }
    case "moveColumnBefore":
    case "moveColumnAfter": {
      const delta = action === "moveColumnBefore" ? -1 : 1;
      const next = moveColumn(table, cell.left, delta);
      return next === null ? null : cursorInCell(replaceRows(tr, target, next), tablePos, cell.top, cell.left + delta);
    }
    case "sortAscending":
    case "sortDescending": {
      const next = sortRows(table, cell.left, action === "sortAscending" ? "ascending" : "descending", locale);
      return next === null ? null : cursorInCell(replaceRows(tr, target, next), tablePos, rowAfterSort(table, next, cell.top), cell.left);
    }
    case "toggleHeaderRow": {
      const next = toggleHeaderRow(table);
      return next === null ? null : cursorInCell(replaceRows(tr, target, next), tablePos, cell.top, cell.left);
    }
    case "deleteTable": {
      const end = tablePos + table.nodeSize;
      // The only block of the page: an empty paragraph takes its place, so there is somewhere to type.
      if (state.doc.childCount === 1 && tablePos === 0) {
        const paragraph = state.schema.nodes.paragraph;
        if (paragraph === undefined) return null;
        tr.replaceWith(tablePos, end, paragraph.create());
      } else {
        tr.delete(tablePos, end);
      }
      return tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tablePos, tr.doc.content.size)), 1));
    }
  }
}

/**
 * On a live page, the reorder an action that moves a row or a column, or sorts
 * the rows, makes of the table's elements (`liveMove.ts`, fix round 1 of Phase 7,
 * C1), and where the cursor goes after it; null for any other action, or when
 * it is blocked or changes nothing. The rows and cells keep their nodes, so
 * each new place is found by identity.
 */
export function tableReorderOf(
  state: EditorState,
  target: TableTarget,
  action: TableActionId,
  locale?: string,
): { reorders: Reorder[]; select: (state: EditorState) => Transaction } | null {
  if (tableActionBlocked(target, action) !== null) return null;
  const { table, cell, tablePos } = target;
  const path = pathTo(state.doc, tablePos);
  const childIndex = (parent: PMNode, node: PMNode): number => {
    for (let i = 0; i < parent.childCount; i++) if (parent.child(i) === node) return i;
    return -1;
  };
  const rowOrder = (next: PMNode): number[] => {
    const order: number[] = [];
    next.forEach((row) => order.push(childIndex(table, row)));
    return order;
  };
  const select = (row: number, col: number) => (after: EditorState) => cursorInCell(after.tr, tablePos, row, col);
  switch (action) {
    case "moveRowUp":
    case "moveRowDown": {
      const delta = action === "moveRowUp" ? -1 : 1;
      const next = moveRow(table, cell.top, delta);
      if (next === null) return null;
      return { reorders: [{ path, order: rowOrder(next), moved: [cell.top] }], select: select(cell.top + delta, cell.left) };
    }
    case "sortAscending":
    case "sortDescending": {
      const next = sortRows(table, cell.left, action === "sortAscending" ? "ascending" : "descending", locale);
      if (next === null) return null;
      return { reorders: [{ path, order: rowOrder(next) }], select: select(rowAfterSort(table, next, cell.top), cell.left) };
    }
    case "moveColumnBefore":
    case "moveColumnAfter": {
      const delta = action === "moveColumnBefore" ? -1 : 1;
      const next = moveColumn(table, cell.left, delta);
      if (next === null) return null;
      const movedCells = new Set(tableCells(table).filter((box) => box.left === cell.left).map((box) => box.node));
      const reorders: Reorder[] = [];
      for (let r = 0; r < table.childCount; r++) {
        const before = table.child(r);
        const after = next.child(r);
        const order: number[] = [];
        after.forEach((node) => order.push(childIndex(before, node)));
        if (order.every((index, place) => index === place)) continue;
        const moved: number[] = [];
        before.forEach((node, _offset, index) => {
          if (movedCells.has(node)) moved.push(index);
        });
        reorders.push({ path: [...path, r], order, moved });
      }
      return { reorders, select: select(cell.top, cell.left + delta) };
    }
    default:
      return null;
  }
}
