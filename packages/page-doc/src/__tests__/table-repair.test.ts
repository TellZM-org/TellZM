/**
 * A stored table whose rows have different lengths, or whose merged cells reach
 * past the table or over another cell, is repaired when it is read (spec 079
 * T097 fix round 1, C2): short rows get empty cells up to the table's width,
 * spans are cut, and no cell (so no text) is dropped. An even table comes back
 * as the same object; reading the repaired table again changes nothing.
 */
import { describe, expect, it } from "vitest";
import { TableMap } from "@tiptap/pm/tables";
import { normalizeBlock } from "../normalize.js";
import { rowToNode } from "../row-node.js";
import { pageDocSchema } from "../schema.js";
import { repairTable } from "../table-repair.js";
import type { DocNode } from "../types.js";

const para = (text: string): DocNode => (text === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text }] });
const cell = (text: string, attrs?: Record<string, unknown>, type = "tableCell"): DocNode => ({ type, ...(attrs ? { attrs } : {}), content: [para(text)] });
const head = (text: string, attrs?: Record<string, unknown>) => cell(text, attrs, "tableHeader");
const row = (...cells: DocNode[]): DocNode => (cells.length === 0 ? { type: "tableRow" } : { type: "tableRow", content: cells });
const table = (...rows: DocNode[]): DocNode => ({ type: "table", content: rows });

/** Every cell's text, in document order. */
function texts(node: DocNode): string[] {
  const out: string[] = [];
  for (const r of node.content ?? []) for (const c of r.content ?? []) out.push((c.content ?? []).map((p) => (p.content ?? []).map((t) => t.text ?? "").join("")).join("\n"));
  return out;
}

function problems(node: DocNode): unknown {
  return TableMap.get(pageDocSchema.nodeFromJSON(node)).problems ?? null;
}

function width(node: DocNode): number {
  return TableMap.get(pageDocSchema.nodeFromJSON(node)).width;
}

const CASES: Array<[string, DocNode]> = [
  ["rows of 3 and 2", table(row(cell("a"), cell("b"), cell("c")), row(cell("d"), cell("e")))],
  ["rows of 2 and 3", table(row(cell("a"), cell("b")), row(cell("c"), cell("d"), cell("e")))],
  ["an empty row", table(row(head("H1"), head("H2")), row(), row(cell("x"), cell("y")))],
  ["a rowspan past the last row", table(row(cell("a", { rowspan: 3 }), cell("b")), row(cell("c")))],
  ["a colspan past the others", table(row(cell("a", { colspan: 4 })), row(cell("b"), cell("c")))],
  ["two overlapping spans", table(row(cell("x"), cell("a", { rowspan: 2 })), row(cell("c", { colspan: 2 })), row(cell("d"), cell("e")))],
  ["a gap left of a rowspan", table(row(cell("a"), cell("b"), cell("c", { rowspan: 2 })), row(cell("d")))],
];

describe("repairTable", () => {
  it.each(CASES)("%s: no problems left, every cell's text kept, in order", (_name, broken) => {
    expect(problems(broken)).not.toBeNull();
    const fixed = repairTable(broken);
    expect(problems(fixed)).toBeNull();
    expect(texts(fixed).filter((t) => t !== "")).toEqual(texts(broken).filter((t) => t !== ""));
    expect(() => pageDocSchema.nodeFromJSON(fixed).check()).not.toThrow();
    // Reading the repaired table again changes nothing.
    expect(repairTable(fixed)).toBe(fixed);
  });

  it("fills short rows with empty cells up to the widest row", () => {
    const fixed = repairTable(table(row(cell("a"), cell("b"), cell("c")), row(cell("d"), cell("e"))));
    expect(width(fixed)).toBe(3);
    expect(fixed.content?.[1]?.content?.map((c) => texts({ type: "table", content: [{ type: "tableRow", content: [c] }] })[0])).toEqual(["d", "e", ""]);
  });

  it("fills a short header row with header cells", () => {
    const fixed = repairTable(table(row(head("H1")), row(cell("a"), cell("b"))));
    expect(fixed.content?.[0]?.content?.map((c) => c.type)).toEqual(["tableHeader", "tableHeader"]);
    expect(fixed.content?.[1]?.content?.map((c) => c.type)).toEqual(["tableCell", "tableCell"]);
  });

  it("cuts a rowspan at the last row and a colspan at the next cell, keeping the width of the column it keeps", () => {
    const fixed = repairTable(table(row(cell("a", { rowspan: 5 }), cell("b")), row(cell("c"))));
    expect(fixed.content?.[0]?.content?.[0]?.attrs?.rowspan).toBe(2);
    // "c" starts under "a" and would cover "b", which spans down into its row: it is cut to one column.
    const overlap = repairTable(table(row(cell("a"), cell("b", { rowspan: 2 }), cell("x")), row(cell("c", { colspan: 3, colwidth: [10, 20, 30] }))));
    const c = overlap.content?.[1]?.content?.[0];
    expect(c?.attrs?.colspan).toBe(1);
    expect(c?.attrs?.colwidth).toEqual([10]);
    // Only the widths disagree (the other cells of those columns have none), which misplaces nothing.
    expect((problems(overlap) as Array<{ type: string }> | null)?.filter((p) => p.type !== "colwidth mismatch") ?? []).toEqual([]);
  });

  it("returns an even table as the very same object", () => {
    const even = table(row(head("H1", { colspan: 2 })), row(cell("a", { rowspan: 2 }), cell("b")), row(cell("c")));
    expect(problems(even)).toBeNull();
    expect(repairTable(even)).toBe(even);
  });

  it("leaves a table it cannot read as rows and cells to the schema fitter", () => {
    const odd: DocNode = { type: "table", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] };
    expect(repairTable(odd)).toBe(odd);
  });
});

describe("reading a stored table", () => {
  it("a stored table with rows of different lengths reads as the repaired table, top level and nested", () => {
    const stored = table(row(cell("a"), cell("b"), cell("c")), row(cell("d"), cell("e")));
    const block = normalizeBlock({ id: "t1", type: "table", content: stored, props: {}, direction: "auto" });
    const node = rowToNode({ id: "t1", type: "table", content: block.content, props: block.props, direction: "auto" });
    expect(node?.content?.map((r) => r.content?.length)).toEqual([3, 3]);
    expect(problems(node as DocNode)).toBeNull();
    // Read again: the same canonical content.
    const again = normalizeBlock({ id: "t1", type: "table", content: block.content, props: block.props, direction: "auto" });
    expect(again.content).toEqual(block.content);

    const toggle = normalizeBlock({
      id: "g1",
      type: "toggle",
      content: { type: "toggle", content: [{ type: "toggleSummary", content: [{ type: "text", text: "s" }] }, { type: "toggleBody", content: [stored] }] },
      props: {},
      direction: "auto",
    });
    const nested = JSON.stringify(toggle.content);
    expect(nested).toContain('"d"');
    const toggleNode = rowToNode({ id: "g1", type: "toggle", content: toggle.content, props: toggle.props, direction: "auto" });
    let inner: DocNode | null = null;
    const walk = (n: DocNode): void => {
      if (n.type === "table") inner = n;
      (n.content ?? []).forEach(walk);
    };
    walk(toggleNode as DocNode);
    expect(inner).not.toBeNull();
    expect(problems(inner as unknown as DocNode)).toBeNull();
  });

  it("an even stored table keeps its canonical form", () => {
    const stored = table(row(head("H1"), head("H2")), row(cell("a"), cell("b")));
    const first = normalizeBlock({ id: "t1", type: "table", content: stored, props: {}, direction: "auto" });
    expect(first.content).toEqual(stored);
  });
});
