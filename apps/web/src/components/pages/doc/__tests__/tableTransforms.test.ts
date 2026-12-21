/**
 * T097 — moving and sorting rows and columns, and the header row, as pure
 * functions on a table node (no editor). A merged cell is never split or
 * misplaced: an action that would do it is refused with its reason.
 */
import { describe, expect, it } from "vitest";
import { pageDocSchema } from "@axon/page-doc";
import type { DocNode } from "@axon/page-doc";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  HEADER_STAYS,
  MERGED_BODY,
  MERGED_COLUMN,
  MERGED_HEADER,
  MERGED_ROW,
  compareCellTexts,
  hasHeaderRow,
  headerRowBlocked,
  moveColumn,
  moveColumnBlocked,
  moveRow,
  moveRowBlocked,
  numberValue,
  rowAfterSort,
  sortBlocked,
  sortRows,
  toggleHeaderRow,
} from "../tableTransforms";

type Cell = string | { text: string; colspan?: number; rowspan?: number; header?: boolean };

function cellJson(cell: Cell, header: boolean): DocNode {
  const c = typeof cell === "string" ? { text: cell } : cell;
  return {
    type: c.header ?? header ? "tableHeader" : "tableCell",
    attrs: { colspan: c.colspan ?? 1, rowspan: c.rowspan ?? 1, colwidth: null },
    content: [{ type: "paragraph", content: c.text === "" ? undefined : [{ type: "text", text: c.text }] }],
  };
}

/** A table; `headerRow` makes the first row header cells. */
function table(rows: Cell[][], headerRow = true, id = "t1"): PMNode {
  const json: DocNode = {
    type: "table",
    attrs: { blockId: id, dir: "auto" },
    content: rows.map((row, r) => ({ type: "tableRow", content: row.map((cell) => cellJson(cell, headerRow && r === 0)) })),
  };
  const node = pageDocSchema.nodeFromJSON(json);
  node.check();
  return node;
}

/** The text of each place, row by row ("·" where a merged cell continues). */
function grid(node: PMNode): string[][] {
  const rows: string[][] = [];
  const covered = new Set<string>();
  node.forEach((row, _o, r) => {
    rows[r] ??= [];
    let col = 0;
    row.forEach((cell) => {
      while (covered.has(`${r}:${col}`)) {
        rows[r]![col] = "·";
        col++;
      }
      rows[r]![col] = cell.textContent;
      for (let dc = 1; dc < (cell.attrs.colspan as number); dc++) rows[r]![col + dc] = "·";
      for (let dr = 0; dr < (cell.attrs.rowspan as number); dr++)
        for (let dc = 0; dc < (cell.attrs.colspan as number); dc++) if (dr > 0 || dc > 0) covered.add(`${r + dr}:${col + dc}`);
      col += cell.attrs.colspan as number;
    });
    for (let c = col; covered.has(`${r}:${c}`); c++) rows[r]![c] = "·";
  });
  return rows;
}

const plain = () =>
  table([
    ["Name", "Qty", "Note"],
    ["b", "10", "x"],
    ["a", "2", "y"],
  ]);

/** A 3×3 table with a header row and one merged cell: "M" spans rows 1–2 of column 0. */
const merged = () =>
  table([
    ["H1", "H2", "H3"],
    [{ text: "M", rowspan: 2 }, "b", "c"],
    ["e", "f"],
  ]);

/** A 3×3 table whose merged cell spans columns 1–2 of row 1. */
const wide = () =>
  table([
    ["H1", "H2", "H3"],
    ["a", { text: "W", colspan: 2 }],
    ["d", "e", "f"],
  ]);

describe("moving rows", () => {
  it("moves a body row by one either way, keeping the table's attributes", () => {
    const t = table([["H"], ["a"], ["b"], ["c"]]);
    const down = moveRow(t, 1, 1)!;
    expect(grid(down)).toEqual([["H"], ["b"], ["a"], ["c"]]);
    expect(down.attrs).toEqual(t.attrs);
    expect(grid(moveRow(t, 3, -1)!)).toEqual([["H"], ["a"], ["c"], ["b"]]);
  });

  it("keeps the header row first and stops at either end", () => {
    const t = table([["H"], ["a"], ["b"]]);
    expect(moveRowBlocked(t, 0, 1)).toBe(HEADER_STAYS);
    expect(moveRowBlocked(t, 1, -1)).toBe(HEADER_STAYS);
    expect(moveRow(t, 1, -1)).toBeNull();
    expect(moveRowBlocked(t, 2, 1)).toBe("This row is already last.");
    const noHeader = table([["a"], ["b"]], false);
    expect(grid(moveRow(noHeader, 1, -1)!)).toEqual([["b"], ["a"]]);
    expect(moveRowBlocked(noHeader, 0, -1)).toBe("This row is already first.");
  });

  it("never moves a row a merged cell spans, nor into one", () => {
    const t = merged();
    expect(moveRowBlocked(t, 1, 1)).toBe(MERGED_ROW);
    expect(moveRowBlocked(t, 2, -1)).toBe(MERGED_ROW);
    expect(moveRow(t, 1, 1)).toBeNull();
    // A merged cell inside one row does not stop the row.
    const w = table([["H1", "H2", "H3"], ["a", { text: "W", colspan: 2 }], ["d", "e", "f"]]);
    expect(grid(moveRow(w, 2, -1)!)).toEqual([
      ["H1", "H2", "H3"],
      ["d", "e", "f"],
      ["a", "W", "·"],
    ]);
  });
});

describe("moving columns", () => {
  it("moves a column by one either way, header cell included", () => {
    expect(grid(moveColumn(plain(), 0, 1)!)).toEqual([
      ["Qty", "Name", "Note"],
      ["10", "b", "x"],
      ["2", "a", "y"],
    ]);
    expect(grid(moveColumn(plain(), 2, -1)!)).toEqual([
      ["Name", "Note", "Qty"],
      ["b", "x", "10"],
      ["a", "y", "2"],
    ]);
    expect(moveColumnBlocked(plain(), 0, -1)).toBe("This column is already first.");
    expect(moveColumnBlocked(plain(), 2, 1)).toBe("This column is already last.");
  });

  it("moves a column beside a cell merged down, and the merged cell goes with its column", () => {
    const moved = moveColumn(merged(), 0, 1)!;
    expect(grid(moved)).toEqual([
      ["H2", "H1", "H3"],
      ["b", "M", "c"],
      ["e", "·", "f"],
    ]);
    moved.check();
  });

  it("never moves a column a merged cell spans, nor into one", () => {
    expect(moveColumnBlocked(wide(), 1, 1)).toBe(MERGED_COLUMN);
    expect(moveColumnBlocked(wide(), 0, 1)).toBe(MERGED_COLUMN);
    expect(moveColumn(wide(), 2, -1)).toBeNull();
  });
});

describe("sorting rows", () => {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

  it("sorts by a column, numbers as numbers, the header row staying first", () => {
    const t = table([["Name", "Qty"], ["b", "10"], ["a", "2"], ["c", "-3"], ["d", "1.5"]]);
    expect(grid(sortRows(t, 1, "ascending")!).map((r) => r[1])).toEqual(["Qty", "-3", "1.5", "2", "10"]);
    expect(grid(sortRows(t, 1, "descending")!).map((r) => r[1])).toEqual(["Qty", "10", "2", "1.5", "-3"]);
    expect(grid(sortRows(t, 0, "ascending")!).map((r) => r[0])).toEqual(["Name", "a", "b", "c", "d"]);
  });

  it("puts empty cells last in both directions and is stable", () => {
    const t = table([["K", "V"], ["", "e1"], ["b", "1"], ["a", "2"], ["", "e2"], ["b", "3"]]);
    expect(grid(sortRows(t, 0, "ascending")!).map((r) => r[1])).toEqual(["V", "2", "1", "3", "e1", "e2"]);
    expect(grid(sortRows(t, 0, "descending")!).map((r) => r[1])).toEqual(["V", "1", "3", "2", "e1", "e2"]);
  });

  it("sorts Arabic text and Arabic-Indic numbers", () => {
    const t = table([["الاسم", "العدد"], ["ياسر", "١٠"], ["أحمد", "٢"], ["باسم", "٣٫٥"]]);
    expect(grid(sortRows(t, 0, "ascending", "ar")!).map((r) => r[0])).toEqual(["الاسم", "أحمد", "باسم", "ياسر"]);
    expect(grid(sortRows(t, 1, "ascending", "ar")!).map((r) => r[1])).toEqual(["العدد", "٢", "٣٫٥", "١٠"]);
    expect(numberValue("١٠")).toBe(10);
    expect(numberValue("۱۲")).toBe(12);
    expect(numberValue("٣٫٥")).toBe(3.5);
    expect(numberValue("1,234")).toBe(1234);
    expect(numberValue("−2")).toBe(-2);
    expect(numberValue("12a")).toBeNull();
    expect(numberValue("1,2")).toBeNull();
  });

  it("orders numbers before text when ascending, after it when descending", () => {
    expect(compareCellTexts("5", "apple", "ascending", collator)).toBeLessThan(0);
    expect(compareCellTexts("5", "apple", "descending", collator)).toBeGreaterThan(0);
    expect(compareCellTexts("", "5", "descending", collator)).toBeGreaterThan(0);
  });

  it("sorts every row of a table without a header row", () => {
    const t = table([["b"], ["a"]], false);
    expect(grid(sortRows(t, 0, "ascending")!)).toEqual([["a"], ["b"]]);
  });

  it("changes nothing when the order is already right", () => {
    expect(sortRows(table([["H"], ["a"], ["b"]]), 0, "ascending")).toBeNull();
  });

  it("does not sort rows a merged cell spans; a cell merged across columns sorts with its row", () => {
    expect(sortBlocked(merged())).toBe(MERGED_BODY);
    expect(sortRows(merged(), 1, "descending")).toBeNull();
    expect(sortBlocked(wide())).toBeNull();
    const sorted = sortRows(wide(), 0, "descending")!;
    expect(grid(sorted)).toEqual([
      ["H1", "H2", "H3"],
      ["d", "e", "f"],
      ["a", "W", "·"],
    ]);
    expect(rowAfterSort(wide(), sorted, 1)).toBe(1);
  });

  it("tells where a row went", () => {
    const t = table([["H"], ["b"], ["a"]]);
    const sorted = sortRows(t, 0, "ascending")!;
    expect(rowAfterSort(t, sorted, 1)).toBe(2);
    expect(rowAfterSort(t, sorted, 2)).toBe(1);
  });
});

describe("the header row", () => {
  it("turns the first row into header cells and back, cell attributes kept", () => {
    const t = table([["a", { text: "b", colspan: 2 }], ["c", "d", "e"]], false);
    expect(hasHeaderRow(t)).toBe(false);
    const on = toggleHeaderRow(t)!;
    expect(hasHeaderRow(on)).toBe(true);
    expect(on.child(0).child(1).attrs.colspan).toBe(2);
    expect(on.attrs).toEqual(t.attrs);
    const off = toggleHeaderRow(on)!;
    expect(hasHeaderRow(off)).toBe(false);
    expect(off.eq(t)).toBe(true);
  });

  it("is not changed when a merged cell spans the first row and the next", () => {
    const t = table([[{ text: "M", rowspan: 2 }, "b"], ["c"]], false);
    expect(headerRowBlocked(t)).toBe(MERGED_HEADER);
    expect(toggleHeaderRow(t)).toBeNull();
  });
});
