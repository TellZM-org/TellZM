/**
 * Moving and sorting the rows and columns of a page table, and turning its
 * header row on and off (spec 079 T097): pure functions on the table node.
 *
 * Each returns a new table node with the same type, attributes (the block id
 * among them) and marks, or null when it changes nothing. An action that
 * cannot keep a merged cell as it is has a reason (`…Blocked`), and then its
 * function returns null: a merged cell is never split or misplaced.
 *
 * Positions come from prosemirror-tables' `TableMap`, so a cell that spans
 * rows or columns is seen at every place it covers.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";

/** A cell and the rectangle it covers: rows `top`..`bottom - 1`, columns `left`..`right - 1`. */
export type CellBox = { node: PMNode; top: number; left: number; bottom: number; right: number };

export type SortDirection = "ascending" | "descending";

export const MERGED_ROW = "A merged cell spans this row.";
export const MERGED_COLUMN = "A merged cell spans this column.";
export const MERGED_BODY = "A merged cell spans several rows.";
export const MERGED_HEADER = "A merged cell spans the first row and the next.";
export const HEADER_STAYS = "The header row stays first.";

/** Every cell of the table once, with what it covers, in reading order. */
export function tableCells(table: PMNode): CellBox[] {
  const map = TableMap.get(table);
  const seen = new Set<number>();
  const cells: CellBox[] = [];
  for (const pos of map.map) {
    if (seen.has(pos)) continue;
    seen.add(pos);
    const node = table.nodeAt(pos);
    if (node === null) continue;
    const rect = map.findCell(pos);
    cells.push({ node, top: rect.top, left: rect.left, bottom: rect.bottom, right: rect.right });
  }
  return cells;
}

export function tableSize(table: PMNode): { rows: number; columns: number } {
  const map = TableMap.get(table);
  return { rows: map.height, columns: map.width };
}

/**
 * Whether the first row is a header row: every cell in it is a header cell.
 * No cell above reaches into the first row, so its cells are its places, and
 * the answer needs no grid (a table left short has none to read).
 */
export function hasHeaderRow(table: PMNode): boolean {
  const first = table.firstChild;
  if (first === null || first.childCount === 0) return false;
  for (let i = 0; i < first.childCount; i++) if (first.child(i).type.name !== "tableHeader") return false;
  return true;
}

/**
 * Whether the first column is a header column: the table has rows below the
 * first, and in each of them the first place is a header cell.
 */
export function hasHeaderColumn(table: PMNode): boolean {
  const map = TableMap.get(table);
  if (map.height < 2 || map.width < 1) return false;
  for (let row = 1; row < map.height; row++) {
    const cell = table.nodeAt(map.map[row * map.width] ?? -1);
    if (cell === null || cell.type.name !== "tableHeader") return false;
  }
  return true;
}

/** The cell covering a place, or null. */
export function cellAt(table: PMNode, row: number, col: number): CellBox | null {
  return tableCells(table).find((cell) => row >= cell.top && row < cell.bottom && col >= cell.left && col < cell.right) ?? null;
}

const touchesRow = (cell: CellBox, row: number) => cell.top <= row && row < cell.bottom;
const touchesColumn = (cell: CellBox, col: number) => cell.left <= col && col < cell.right;

/** The table with the same type, attributes and marks, and these rows. */
function withRows(table: PMNode, rows: readonly PMNode[]): PMNode {
  return table.type.create(table.attrs, rows, table.marks);
}

/** The rows rebuilt from the cells: each cell in the row it starts in, by column. */
function rebuild(table: PMNode, cells: readonly CellBox[]): PMNode {
  const rows: PMNode[] = [];
  for (let r = 0; r < table.childCount; r++) {
    const row = table.child(r);
    const inRow = cells.filter((cell) => cell.top === r).sort((a, b) => a.left - b.left);
    rows.push(row.type.create(row.attrs, inRow.map((cell) => cell.node), row.marks));
  }
  return withRows(table, rows);
}

/** Why the row cannot move by `delta` (-1 up, +1 down), or null when it can. */
export function moveRowBlocked(table: PMNode, row: number, delta: -1 | 1): string | null {
  const { rows } = tableSize(table);
  const target = row + delta;
  if (row < 0 || row >= rows || target < 0 || target >= rows) return delta < 0 ? "This row is already first." : "This row is already last.";
  if (hasHeaderRow(table) && (row === 0 || target === 0)) return HEADER_STAYS;
  const cells = tableCells(table);
  if (cells.some((cell) => (touchesRow(cell, row) || touchesRow(cell, target)) && cell.bottom - cell.top > 1)) return MERGED_ROW;
  return null;
}

export function moveRow(table: PMNode, row: number, delta: -1 | 1): PMNode | null {
  if (moveRowBlocked(table, row, delta) !== null) return null;
  const rows: PMNode[] = [];
  table.forEach((child) => {
    rows.push(child);
  });
  const target = row + delta;
  const moving = rows[row];
  const other = rows[target];
  if (moving === undefined || other === undefined) return null;
  rows[row] = other;
  rows[target] = moving;
  return withRows(table, rows);
}

/** Why the column cannot move by `delta` (-1 before, +1 after), or null when it can. */
export function moveColumnBlocked(table: PMNode, col: number, delta: -1 | 1): string | null {
  const { columns } = tableSize(table);
  const target = col + delta;
  if (col < 0 || col >= columns || target < 0 || target >= columns) return delta < 0 ? "This column is already first." : "This column is already last.";
  const cells = tableCells(table);
  if (cells.some((cell) => (touchesColumn(cell, col) || touchesColumn(cell, target)) && cell.right - cell.left > 1)) return MERGED_COLUMN;
  return null;
}

export function moveColumn(table: PMNode, col: number, delta: -1 | 1): PMNode | null {
  if (moveColumnBlocked(table, col, delta) !== null) return null;
  const target = col + delta;
  const cells = tableCells(table).map((cell) => {
    if (cell.left === col) return { ...cell, left: target, right: target + 1 };
    if (cell.left === target) return { ...cell, left: col, right: col + 1 };
    return cell;
  });
  return rebuild(table, cells);
}

/** The rows a sort orders: all of them, or all but a header row, which stays first. */
function bodyStart(table: PMNode): number {
  return hasHeaderRow(table) ? 1 : 0;
}

/** Why the rows cannot be sorted, or null when they can. */
export function sortBlocked(table: PMNode): string | null {
  const start = bodyStart(table);
  const cells = tableCells(table);
  if (cells.some((cell) => cell.bottom > start && cell.bottom - cell.top > 1)) return MERGED_BODY;
  return null;
}

const DIGITS: ReadonlyArray<[number, number]> = [
  [0x0660, 0x0669], // Arabic-Indic
  [0x06f0, 0x06f9], // Extended Arabic-Indic (Persian, Urdu)
];

/** A cell's text read as a number, when the whole of it is one (Arabic-Indic digits, separators and minus signs included). */
export function numberValue(text: string): number | null {
  let s = "";
  for (const ch of text.trim()) {
    const code = ch.codePointAt(0) ?? 0;
    const range = DIGITS.find(([from, to]) => code >= from && code <= to);
    if (range !== undefined) s += String(code - range[0]);
    else if (ch === "٫") s += "."; // Arabic decimal separator
    else if (ch === "٬") s += ","; // Arabic thousands separator
    else if (ch === "−") s += "-"; // minus sign
    else s += ch;
  }
  s = s.replace(/\s+/g, "");
  if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/.test(s) || !/\d/.test(s)) return null;
  const value = Number(s.replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

/**
 * Orders two cell texts: empty cells last in either direction; numbers by
 * value, before text when ascending; text by the collator (numeric, so "2"
 * comes before "10" inside text too).
 */
export function compareCellTexts(a: string, b: string, direction: SortDirection, collator: Intl.Collator): number {
  const x = a.trim();
  const y = b.trim();
  if (x === "" || y === "") return x === "" ? (y === "" ? 0 : 1) : -1;
  const sign = direction === "ascending" ? 1 : -1;
  const nx = numberValue(x);
  const ny = numberValue(y);
  if (nx !== null && ny !== null) return sign * (nx - ny);
  if (nx !== null) return -sign;
  if (ny !== null) return sign;
  return sign * collator.compare(x, y);
}

/**
 * The rows ordered by the text of column `col`, the header row first and
 * unmoved; stable, so rows that compare equal keep their order. `locale` is
 * the page's language (the collator's default when absent). Null when the
 * order does not change or the sort is blocked.
 */
export function sortRows(table: PMNode, col: number, direction: SortDirection, locale?: string): PMNode | null {
  if (sortBlocked(table) !== null) return null;
  const { columns } = tableSize(table);
  if (col < 0 || col >= columns) return null;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const start = bodyStart(table);
  const cells = tableCells(table);
  const rows: { node: PMNode; index: number; text: string }[] = [];
  table.forEach((node, _offset, index) => {
    const cell = cells.find((c) => touchesRow(c, index) && touchesColumn(c, col));
    rows.push({ node, index, text: cell?.node.textContent ?? "" });
  });
  const head = rows.slice(0, start);
  const body = rows.slice(start);
  const sorted = [...body].sort((p, q) => compareCellTexts(p.text, q.text, direction, collator) || p.index - q.index);
  if (sorted.every((row, i) => row.index === body[i]?.index)) return null;
  return withRows(table, [...head, ...sorted].map((row) => row.node));
}

/** The row a given row ends up at after `sortRows` (to keep the cursor in the row it was in). */
export function rowAfterSort(before: PMNode, after: PMNode, row: number): number {
  const node = before.maybeChild(row);
  if (node === null) return row;
  for (let i = 0; i < after.childCount; i++) if (after.child(i) === node) return i;
  return row;
}

/** Why the header row cannot be turned on or off, or null when it can. */
export function headerRowBlocked(table: PMNode): string | null {
  if (table.childCount === 0) return "This table has no rows.";
  if (tableCells(table).some((cell) => cell.top === 0 && cell.bottom > 1)) return MERGED_HEADER;
  return null;
}

/**
 * The table with its first row made header cells, or ordinary cells when it is
 * a header row now. A header column stays one: turned off, the first row's
 * cell in it stays a header cell, so off and on again gives the same table.
 */
export function toggleHeaderRow(table: PMNode): PMNode | null {
  if (headerRowBlocked(table) !== null) return null;
  const header = table.type.schema.nodes.tableHeader;
  const cell = table.type.schema.nodes.tableCell;
  if (header === undefined || cell === undefined) return null;
  const turningOff = hasHeaderRow(table);
  const keepFirst = turningOff && hasHeaderColumn(table);
  const first = table.child(0);
  const cells: PMNode[] = [];
  first.forEach((c, _offset, index) => {
    const to = !turningOff || (keepFirst && index === 0) ? header : cell;
    cells.push(to.create(c.attrs, c.content, c.marks));
  });
  const rows: PMNode[] = [first.type.create(first.attrs, cells, first.marks)];
  for (let r = 1; r < table.childCount; r++) rows.push(table.child(r));
  return withRows(table, rows);
}
