/**
 * The repair of a table read from storage (spec 079 T097 fix rounds 1 to 4).
 *
 * A table whose rows have different lengths, or whose merged cells reach past
 * the table or over another cell, has no consistent grid: prosemirror-tables'
 * `TableMap` reports problems and reads a missing place as the first cell, so
 * an editing action on it can move or drop content. Reading a table repairs
 * it the way the table map places cells:
 *
 * - cells are placed left to right at the first free place of their row;
 * - a rowspan that reaches past the last row is cut at the last row;
 * - a colspan that would cover a place already taken (by a merged cell from
 *   a row above) is cut before it, its `colwidth` kept for the columns it
 *   still covers;
 * - each row is filled with empty cells up to the widest row (header cells in
 *   a row of header cells, else ordinary cells).
 *
 * Two separate limits (round 3, R2-1), because only fillers make the result
 * larger:
 * - **fillers**: at most `fillerAllowance(cells, rows)` for one table; when
 *   the table needs more, its short rows stay short (`fillsShortRows`, the one
 *   decision; the editor and the Markdown reader ask it through `staysShort`).
 *   Spans are never cut to make room for fillers. Everything normalised
 *   together shares one budget besides (`FILLER_BUDGET`, round 5): a block
 *   whose tables do not fit in what is left keeps all its short rows;
 * - **spans** are cut only where they overlap, pass the last row, or pass a
 *   limit no real table meets: `MAX_COLSPAN`, `MAX_SPAN_PLACES`, and the rows
 *   rowspans reach, `rowReachAllowance(cells, rows)`. Cells that are really
 *   there are never counted against them or dropped.
 *
 * The time does not depend on the size of a span: a merged cell is placed as
 * a range of columns, and the rows below it carry it as one range, so the
 * work is the cells, the rows, and the rows that rowspans reach (limited in
 * proportion to the table).
 *
 * A span attribute that is a string of digits is that number; anything else
 * that is not a whole number of at least 1 is 1; what is stored is always the
 * number (R2-2), so the editor and the reader see the same grid.
 *
 * No cell is dropped or moved, so no text is lost. An even table within the
 * limits comes back as the very same object. A second pass changes nothing;
 * nothing throws. A table that is not rows of cells is left to the schema
 * fitter.
 */
import type { DocNode } from "./types.js";

const CELL_TYPES: ReadonlySet<string> = new Set(["tableCell", "tableHeader"]);

/**
 * The filler cells any table may gain, whatever its size: enough to even out
 * the small hand-made tables people paste (a short row, a header cell
 * spanning a few columns) without weighing the cost.
 */
export const FILLER_BASE = 100;

/**
 * The filler cells a table may gain for each cell and each row it sent: an
 * ordinary sparse sheet (a header of 30 columns over 50 rows of one cell) is
 * filled, and a few bytes cannot ask the reader to write megabytes.
 */
export const FILLER_PER_PART = 20;

/**
 * The filler cells one table may gain at most: about 1 MB as stored, and as
 * many empty cells as a page can still show and edit. A larger allowance
 * would let one large table of short rows grow with its own size.
 */
export const FILLER_MAX = 20_000;

/**
 * The filler cells everything normalised together may gain: one request, or
 * one read of one page. The allowance of a table is paid by the table's own
 * size, but a request of many small tables asked for all of them at once (40
 * blocks of 3 kB became 43 MB and 17 s on the API's only thread). 50,000 empty
 * cells are under 3 MB as stored and well under a second of work, and more
 * than the largest single table may gain twice over.
 */
export const FILLER_BUDGET = 50_000;

/**
 * What is left of one budget: `left` fillers, and `refused`, the blocks left
 * short because their tables asked for more than was left.
 */
export type FillerBudget = { left: number; refused: number };

/** A new budget, of `FILLER_BUDGET` fillers unless told otherwise (0: nothing is filled). */
export function fillerBudget(left: number = FILLER_BUDGET): FillerBudget {
  return { left: Math.max(0, Math.floor(left)), refused: 0 };
}

/** The budget of what is being normalised together, when someone shares one. */
let shared: FillerBudget | null = null;

/** Where a budget comes from when none is shared: the server names the request's (it alone knows which request runs). */
let source: (() => FillerBudget | null) | null = null;

/**
 * Names where the budget of the work in hand is found when no caller shares
 * one: the API answers with the budget of the request being served, so every
 * block one request normalises pays from one budget whichever service does it.
 */
export function setFillerBudgetSource(find: (() => FillerBudget | null) | null): void {
  source = find;
}

function budgetInHand(): FillerBudget | null {
  return shared ?? source?.() ?? null;
}

/**
 * The budget of the work in hand, or a new one: for a caller whose work is
 * spread over several turns, to share between its parts (`sharingFillers`).
 */
export function fillerBudgetInHand(): FillerBudget {
  return budgetInHand() ?? fillerBudget();
}

/**
 * Runs `run` with every block it normalises paying from `budget`. Synchronous:
 * a caller whose work is spread over several turns keeps the budget and calls
 * this for each part.
 */
export function sharingFillers<T>(budget: FillerBudget, run: () => T): T {
  const previous = shared;
  shared = budget;
  try {
    return run();
  } finally {
    shared = previous;
  }
}

/**
 * Runs `run`, which normalises many blocks in one go (a page, the blocks of a
 * request), on one budget: the one already in hand (shared by a caller, or the
 * request's) when there is one, else a new one.
 */
export function oneFillerBudget<T>(run: () => T): T {
  return sharingFillers(fillerBudgetInHand(), run);
}

/** The block being normalised: what its tables may take, what they took, and whether one asked for more. */
let block: { left: number; used: number; over: boolean } | null = null;

/**
 * Runs the normalisation of ONE block, whose tables are filled all or not at
 * all: when they ask for more fillers than the budget has left, `run` runs
 * once more with nothing filled. All or nothing, because
 * a block of which only the first tables were filled would have the next ones
 * filled by the next pass, and normalising must change nothing the second
 * time. So a block left short is, like a filled one, its own normal form.
 *
 * A block normalised alone has a budget of its own. Nested calls are part of
 * the outer block.
 */
export function fillingAsOneBlock<T>(run: () => T): T {
  if (block !== null) return run();
  const budget = fillerBudgetInHand();
  block = { left: budget.left, used: 0, over: false };
  try {
    const out = run();
    if (!block.over) {
      budget.left -= block.used;
      return out;
    }
    budget.refused++;
    block = { left: 0, used: 0, over: true };
    return run();
  } finally {
    block = null;
  }
}

/**
 * Whether a table with short rows is evened out NOW: `fillsShortRows`, and the
 * block being normalised may still gain that many. The one decision of
 * everything that adds fillers; a yes takes them from the budget.
 */
export function takesFillers(table: { cells: number; rows: number; fillers: number }): boolean {
  return fillsShortRows(table) && takeFillers(table.fillers);
}

/** Whether the block being normalised may gain `fillers` more. A table repaired on its own has only its own allowance. */
function takeFillers(fillers: number): boolean {
  if (block === null || fillers === 0) return true;
  if (block.over || block.used + fillers > block.left) {
    block.over = true;
    return false;
  }
  block.used += fillers;
  return true;
}

/** The widest colspan: HTML's own limit (a browser reads a larger one as 1,000), so no real table has more. */
export const MAX_COLSPAN = 1_000;

/**
 * The places the spans of one table may cover beyond their own cells: a
 * Gantt chart of a year by 100 tasks covers about 36,000, and a larger grid
 * is not a table people read. Real cells are not counted.
 */
export const MAX_SPAN_PLACES = 100_000;

/** The rows rowspans may reach beyond their own, for any table: a few tall merged cells in a small table. */
export const ROW_REACH_BASE = 100;

/**
 * The rows rowspans may reach for each cell and each row: a side header over
 * every row, or 60 days of 48 half hours with an all-day cell each, stay far
 * below it, and the work of carrying merged cells down stays in proportion to
 * the table.
 */
export const ROW_REACH_PER_PART = 30;

/** The filler cells a table of `cells` cells and `rows` rows may gain. */
export function fillerAllowance(cells: number, rows: number): number {
  return Math.min(FILLER_MAX, FILLER_BASE + FILLER_PER_PART * (cells + rows));
}

/** The rows the rowspans of a table of `cells` cells and `rows` rows may reach beyond their own. */
export function rowReachAllowance(cells: number, rows: number): number {
  return ROW_REACH_BASE + ROW_REACH_PER_PART * (cells + rows);
}

/**
 * Whether a table with short rows is evened out: the one decision of the
 * reader and of the editor's own repair. False: its short rows stay short,
 * and the editor's table actions stay disabled.
 */
export function fillsShortRows(table: { cells: number; rows: number; fillers: number }): boolean {
  return table.fillers <= fillerAllowance(table.cells, table.rows);
}

/** What a cell covers, as whole numbers of at least 1 (`spanValue`). */
export type CellSpans = { colspan: number; rowspan: number };

/**
 * Whether a repaired table is left short whatever budget there is: it asks
 * for more fillers than a table of its size may gain. Told from the cells of
 * each row in time proportional to them; the grid itself, rows times columns,
 * is never built.
 */
export function staysShort(rows: ReadonlyArray<ReadonlyArray<CellSpans>>): boolean {
  let cells = 0;
  for (const row of rows) cells += row.length;
  return !fillsShortRows({ cells, rows: rows.length, fillers: missingPlaces(rows) });
}

/**
 * The places of a repaired table that have no cell: the fillers it would take
 * to even it out. More than 0: the table was left short (by its own limit, or
 * for want of budget), and nothing may read it as a grid.
 */
export function missingPlaces(rows: ReadonlyArray<ReadonlyArray<CellSpans>>): number {
  const height = rows.length;
  // How many places each row takes more than the row above, from the spans that begin and end there.
  const change = new Array<number>(height + 1).fill(0);
  rows.forEach((row, r) => {
    for (const { colspan, rowspan } of row) {
      const end = Math.min(height, r + rowspan);
      change[r] = change[r]! + colspan;
      change[end] = change[end]! - colspan;
    }
  });
  let taken = 0;
  let covered = 0;
  let width = 0;
  for (let r = 0; r < height; r++) {
    taken += change[r]!;
    covered += taken;
    width = Math.max(width, taken);
  }
  return width * height - covered;
}

/** A span as read: a whole number of at least 1, a string of digits as its number, anything else 1. */
export function spanValue(value: unknown): number {
  if (typeof value === "number") return Number.isInteger(value) && value >= 1 ? value : 1;
  if (typeof value === "string" && /^[0-9]+$/.test(value)) {
    const n = Number(value);
    return n >= 1 ? Math.min(n, Number.MAX_SAFE_INTEGER) : 1;
  }
  return 1;
}

function emptyCell(type: string): DocNode {
  return { type, content: [{ type: "paragraph" }] };
}

/** A merged cell carried into the rows below its own: columns `[start, end)` are taken until row `until` (exclusive). */
type Carried = { start: number; end: number; until: number };

export function repairTable(node: DocNode): DocNode {
  const rows = node.content;
  if (node.type !== "table" || rows === undefined || rows.length === 0) return node;
  if (!rows.every((r) => r.type === "tableRow" && (r.content ?? []).every((c) => CELL_TYPES.has(c.type)))) return node;

  const height = rows.length;
  let cellCount = 0;
  for (const r of rows) cellCount += (r.content ?? []).length;
  let spanLeft = MAX_SPAN_PLACES;
  let reachLeft = rowReachAllowance(cellCount, height);

  const placed: DocNode[][] = [];
  const taken: number[] = [];
  let width = 0;
  let changed = false;
  let carried: Carried[] = [];

  for (let r = 0; r < height; r++) {
    const next: Carried[] = [];
    const cells: DocNode[] = [];
    let at = 0; // the next carried range not yet passed
    let col = 0;
    let count = 0;
    const pass = () => {
      // Every carried range that starts at or before `col`: the cell goes after it.
      while (at < carried.length && carried[at]!.start <= col) {
        const range = carried[at]!;
        col = Math.max(col, range.end);
        count += range.end - range.start;
        if (range.until > r + 1) next.push(range);
        at++;
      }
    };
    for (const cell of rows[r]!.content ?? []) {
      pass();
      const free = at < carried.length ? carried[at]!.start - col : Number.POSITIVE_INFINITY;
      const wantCols = spanValue(cell.attrs?.colspan);
      const wantRows = spanValue(cell.attrs?.rowspan);
      let down = Math.min(wantRows, height - r, reachLeft + 1);
      let cols = Math.min(wantCols, MAX_COLSPAN, free);
      if (cols * down - 1 > spanLeft) {
        down = Math.min(down, spanLeft + 1);
        cols = Math.max(1, Math.min(cols, Math.floor((spanLeft + 1) / down)));
      }
      spanLeft -= cols * down - 1;
      reachLeft -= down - 1;
      if (down > 1) next.push({ start: col, end: col + cols, until: r + down });
      const attrs = cell.attrs;
      const spelled =
        (attrs?.colspan === undefined || attrs.colspan === cols) && (attrs?.rowspan === undefined || attrs.rowspan === down);
      if (cols !== wantCols || down !== wantRows || !spelled) {
        // A span was cut (or was not spelled as its number): the cell keeps its content and its other attributes.
        const fixed: Record<string, unknown> = { ...(attrs ?? {}), colspan: cols, rowspan: down };
        const colwidth = fixed.colwidth;
        if (Array.isArray(colwidth) && colwidth.length > cols) fixed.colwidth = colwidth.slice(0, cols);
        cells.push({ ...cell, attrs: fixed });
        changed = true;
      } else {
        cells.push(cell);
      }
      col += cols;
      count += cols;
    }
    // The carried ranges after the last cell.
    while (at < carried.length) {
      const range = carried[at]!;
      col = Math.max(col, range.end);
      count += range.end - range.start;
      if (range.until > r + 1) next.push(range);
      at++;
    }
    width = Math.max(width, col);
    taken.push(count);
    placed.push(cells);
    carried = next;
  }

  const target = Math.max(1, width);
  let fillers = 0;
  for (const count of taken) fillers += target - count;
  const fill = fillers > 0 && takesFillers({ cells: cellCount, rows: height, fillers });

  const out = rows.map((rowNode, r) => {
    let cells = placed[r]!;
    const missing = fill ? target - taken[r]! : 0;
    if (missing > 0) {
      const existing = rowNode.content ?? [];
      const headerRow = existing.length > 0 && existing.every((c) => c.type === "tableHeader");
      cells = cells.concat(Array.from({ length: missing }, () => emptyCell(headerRow ? "tableHeader" : "tableCell")));
      changed = true;
    }
    return { rowNode, cells };
  });

  if (!changed) return node;
  return {
    ...node,
    content: out.map(({ rowNode, cells }) => ({ ...rowNode, content: cells })),
  };
}

/** Every table in a node tree repaired (`repairTable`), as one block; the same object when none needed it. */
export function repairTables(node: DocNode): DocNode {
  return fillingAsOneBlock(() => repairBelow(node));
}

function repairBelow(node: DocNode): DocNode {
  const content = node.content;
  let children = content;
  if (content !== undefined) {
    let changed = false;
    const next = content.map((child) => {
      const fixed = repairBelow(child);
      if (fixed !== child) changed = true;
      return fixed;
    });
    if (changed) children = next;
  }
  const withChildren = children === content ? node : { ...node, content: children };
  return withChildren.type === "table" ? repairTable(withChildren) : withChildren;
}
