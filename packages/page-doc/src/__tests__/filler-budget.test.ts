/**
 * One budget of filler cells for everything normalised together (spec 079
 * T097 fix round 5, A): one request, or one read of one page.
 *
 * Round 4 limited the fillers of one table. A request of many small tables
 * still asked for all of them: 40 blocks of 3 kB became 43 MB. Now what is
 * normalised together shares `FILLER_BUDGET`; a block whose tables do not fit
 * in what is left keeps all its short rows short (all of one block or none, so
 * a second pass changes nothing), and nothing that reads the grid of such a
 * table runs (round 4).
 */
import { describe, expect, it } from "vitest";
import { blocksToDoc } from "../convert.js";
import { deepEqual } from "../equal.js";
import { inspectBlock, isCanonical, normalizeBlock } from "../normalize.js";
import { blockPlainText, blocksToHtml, blocksToMarkdown } from "../read.js";
import { rowToNode } from "../row-node.js";
import { FILLER_BUDGET, FILLER_MAX, fillerBudget, oneFillerBudget, setFillerBudgetSource, sharingFillers } from "../table-repair.js";
import type { CanonicalBlock, DocNode, StoredBlock } from "../types.js";
import { expectWithinTimes } from "./timing.js";

/** The block of the finding: the older form, 1,000 empty cells above 20 empty rows. It asks for 20,000 fillers. */
const hostile = (id: string): StoredBlock => ({ id, type: "table", props: {}, direction: "auto", content: { rows: [Array.from({ length: 1000 }, () => ""), ...Array.from({ length: 20 }, () => [])] } });
/** As many cells, in an even table: what the time is compared with. */
const even = (id: string, cells: number): StoredBlock => ({ id, type: "table", props: {}, direction: "auto", content: { rows: Array.from({ length: cells / 50 }, () => Array.from({ length: 50 }, () => "")) } });

const cell = (text = ""): DocNode => ({ type: "tableCell", content: [text === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text }] }] });
/** A table node of `width` cells above `height` rows of one cell: it asks for `(width - 1) × height` fillers. */
const ragged = (width: number, height: number, text = ""): DocNode => ({
  type: "table",
  content: [{ type: "tableRow", content: Array.from({ length: width }, () => cell(text)) }, ...Array.from({ length: height }, () => ({ type: "tableRow", content: [cell(text)] }))],
});
const toggle = (id: string, tables: DocNode[]): StoredBlock => ({
  id,
  type: "toggle",
  props: {},
  direction: "auto",
  content: { type: "toggle", content: [{ type: "toggleSummary", content: [{ type: "text", text: "tables" }] }, { type: "toggleBody", content: tables }] },
});

function cellsOf(value: unknown): number {
  let n = 0;
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const { type, content } = node as { type?: unknown; content?: unknown };
    if (type === "tableCell" || type === "tableHeader") n++;
    if (Array.isArray(content)) content.forEach(walk);
  };
  walk(value);
  return n;
}
const cellsOfAll = (blocks: ReadonlyArray<{ content: unknown }>): number => blocks.reduce((sum, block) => sum + cellsOf(block.content), 0);
/** The lengths of the rows of every table under a node, table by table. */
function rowLengths(value: unknown): number[][] {
  const out: number[][] = [];
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const { type, content } = node as { type?: unknown; content?: unknown };
    if (!Array.isArray(content)) return;
    if (type === "table") out.push(content.map((r) => ((r as DocNode).content ?? []).length));
    content.forEach(walk);
  };
  walk(value);
  return out;
}
const isEven = (lengths: number[]): boolean => new Set(lengths).size === 1;

describe("one budget of fillers for what is normalised together", () => {
  it("is 50,000 places; one table alone is filled as before", () => {
    expect(FILLER_BUDGET).toBe(50_000);
    expect(FILLER_MAX).toBeLessThanOrEqual(FILLER_BUDGET);
    const alone = normalizeBlock(hostile("t"));
    expect(cellsOf(alone.content)).toBe(21_000);
  });

  it.each([40, 400])("%i blocks of the finding: the fillers added stay within the budget, in the time of as many even cells", { timeout: 120_000 }, (n) => {
    const blocks = Array.from({ length: n }, (_, i) => hostile(`t${i}`));
    // As many cells as come out, in even tables: reading them is the reference, in the same run.
    const reference = Array.from({ length: n }, (_, i) => even(`e${i}`, i < 2 ? 21_000 : 1000));
    let budget = fillerBudget();
    let out: CanonicalBlock[] = [];
    const run = () => {
      budget = fillerBudget();
      out = sharingFillers(budget, () => blocks.map((block) => normalizeBlock(block)));
    };
    expectWithinTimes(`${n} hostile blocks against as many even cells`, 3, run, () => reference.map((block) => normalizeBlock(block)), 1);
    const added = cellsOfAll(out) - n * 1000;
    expect(added).toBe(40_000);
    expect(budget.left).toBe(10_000);
    expect(budget.refused).toBe(n - 2);
    // The first two are filled, every other keeps its rows as they are, with every cell it had.
    out.forEach((block, i) => {
      const [lengths = []] = rowLengths(block.content);
      expect(lengths.length, `block ${i}`).toBe(21);
      expect(isEven(lengths), `block ${i}`).toBe(i < 2);
      expect(lengths[0], `block ${i}`).toBe(1000);
    });
  });

  it("the same tables in one toggle: the budget is shared through the block, and a block is filled as a whole or not at all", { timeout: 120_000 }, () => {
    const one = normalizeBlock(toggle("g1", Array.from({ length: 40 }, () => ragged(1000, 20))));
    expect(cellsOf(one.content) - 40 * 1020).toBe(0);
    expect(rowLengths(one.content).every((lengths) => !isEven(lengths))).toBe(true);
    // Two of them fit (39,960): both are filled.
    const two = normalizeBlock(toggle("g2", [ragged(1000, 20), ragged(1000, 20)]));
    expect(cellsOf(two.content) - 2 * 1020).toBe(39_960);
    expect(rowLengths(two.content).every(isEven)).toBe(true);
    // Three do not (59,940): none is, so that reading the result again changes nothing.
    const three = normalizeBlock(toggle("g3", [ragged(1000, 20), ragged(1000, 20), ragged(1000, 20)]));
    expect(cellsOf(three.content) - 3 * 1020).toBe(0);
    // 100 toggles of two tables each, together: one toggle's worth, in the time of as many even cells.
    const many = Array.from({ length: 100 }, (_, i) => toggle(`m${i}`, [ragged(1000, 20), ragged(1000, 20)]));
    const evens = Array.from({ length: 100 }, (_, i) => toggle(`e${i}`, [ragged(i === 0 ? 1000 : 51, 20).content!, ragged(i === 0 ? 1000 : 51, 20).content!].map((rows) => ({ type: "table", content: rows.map((r) => ({ type: "tableRow", content: Array.from({ length: i === 0 ? 1000 : 51 }, () => cell()) })) }))));
    let out: CanonicalBlock[] = [];
    expectWithinTimes("100 toggles of two hostile tables against as many even cells", 3, () => (out = oneFillerBudget(() => many.map((block) => normalizeBlock(block)))), () => evens.map((block) => normalizeBlock(block)), 1);
    expect(cellsOfAll(out) - 100 * 2 * 1020).toBe(39_960);
  });

  it("a table in a cell, in a column and in a list item is counted with the block it is in", () => {
    const inCell: StoredBlock = { id: "c", type: "table", props: {}, direction: "auto", content: { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [ragged(1000, 20), ragged(1000, 20), ragged(1000, 20)] }] }] } };
    const columns: StoredBlock = {
      id: "k",
      type: "columns",
      props: {},
      direction: "auto",
      content: { type: "columnList", content: [{ type: "column", content: [ragged(1000, 20), ragged(1000, 20)] }, { type: "column", content: [ragged(1000, 20)] }] },
    };
    const list: StoredBlock = {
      id: "l",
      type: "bulletListItem",
      props: {},
      direction: "auto",
      content: { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph" }, ragged(1000, 20), ragged(1000, 20), ragged(1000, 20)] }] },
    };
    for (const block of [inCell, columns, list]) {
      const out = normalizeBlock(block);
      const tables = rowLengths(out.content).filter((lengths) => lengths.length === 21);
      expect(tables.length, block.id).toBe(3);
      expect(tables.every((lengths) => !isEven(lengths)), block.id).toBe(true);
    }
  });

  it("an ordinary page is filled as ever: 300 small tables with a short row each", () => {
    const blocks = Array.from({ length: 300 }, (_, i): StoredBlock => ({ id: `s${i}`, type: "table", props: {}, direction: "auto", content: ragged(5, 20, "x") }));
    const budget = fillerBudget();
    const out = sharingFillers(budget, () => blocks.map((block) => normalizeBlock(block)));
    expect(out.every((block) => rowLengths(block.content).every(isEven))).toBe(true);
    expect(budget.left).toBe(FILLER_BUDGET - 300 * 80);
    expect(budget.refused).toBe(0);
    // Each alone gives the same block as within the page.
    out.forEach((block, i) => expect(deepEqual(block, normalizeBlock(blocks[i]!))).toBe(true));
  });
});

describe("a block left short for want of budget is a block like any other", () => {
  const short = (block: StoredBlock): CanonicalBlock => sharingFillers(fillerBudget(0), () => normalizeBlock(block));

  it("a second pass changes nothing, alone or together, filled or not", { timeout: 120_000 }, () => {
    for (const block of [hostile("a"), toggle("b", [ragged(1000, 20), ragged(1000, 20)]), toggle("c", [ragged(1000, 20), ragged(1000, 20), ragged(1000, 20)])]) {
      const alone = normalizeBlock(block);
      expect(deepEqual(normalizeBlock(alone), alone), `${block.id} alone`).toBe(true);
      const left = short(block);
      expect(deepEqual(short(left), left), `${block.id} short`).toBe(true);
      // Read alone, the short form becomes what the row itself becomes alone: nothing depends on where it was read.
      expect(deepEqual(normalizeBlock(left), alone), `${block.id} short, then alone`).toBe(true);
      expect(deepEqual(short(alone), alone), `${block.id} alone, then without budget`).toBe(true);
    }
  });

  it("is canonical, and so is the filled one: neither is a row from before", { timeout: 120_000 }, () => {
    const row = hostile("a");
    expect(isCanonical(row)).toBe(false);
    expect(isCanonical(short(row))).toBe(true);
    expect(isCanonical(normalizeBlock(row))).toBe(true);
    // Asking costs no fillers: 100 short rows in the time of as many even ones.
    const rows = Array.from({ length: 100 }, (_, i) => short(hostile(`r${i}`)));
    const evens = Array.from({ length: 100 }, (_, i) => normalizeBlock(even(`e${i}`, 1000)));
    let all = false;
    expectWithinTimes("isCanonical of 100 short rows against 100 even ones", 3, () => (all = rows.every((r) => isCanonical(r))), () => evens.every((r) => isCanonical(r)), 1);
    expect(all).toBe(true);
  });

  it("keeps every cell and every text, and reports nothing unrecognised", () => {
    const block: StoredBlock = { id: "x", type: "table", props: {}, direction: "auto", content: ragged(60, 80, "v") };
    const inspected = sharingFillers(fillerBudget(0), () => inspectBlock(block));
    expect(inspected.unrecognised).toBe(false);
    expect(cellsOf(inspected.block.content)).toBe(140);
    expect(blockPlainText(inspected.block).split("v").length - 1).toBe(140);
  });
});

describe("what reads a whole page shares one budget", () => {
  const page = (n: number): StoredBlock[] => Array.from({ length: n }, (_, i) => hostile(`t${i}`));

  it("blocksToDoc: 40 blocks of the finding gain 40,000 cells, not 800,000", { timeout: 120_000 }, () => {
    const doc = blocksToDoc(page(40));
    expect(cellsOf(doc) - 40 * 1000).toBe(40_000);
  });

  it("rowToNode within one budget: the same document as blocksToDoc", { timeout: 120_000 }, () => {
    const rows = page(40);
    const nodes = oneFillerBudget(() => rows.map((row) => rowToNode(row)));
    expect(deepEqual({ type: "doc", content: nodes }, blocksToDoc(rows))).toBe(true);
  });

  it("blocksToMarkdown and blocksToHtml: in the time of as many even cells, and no longer than them by much", { timeout: 120_000 }, () => {
    const rows = page(100);
    const reference = Array.from({ length: 100 }, (_, i) => even(`e${i}`, i < 2 ? 21_000 : 1000));
    let md = "";
    expectWithinTimes("Markdown of 100 hostile blocks", 3, () => (md = blocksToMarkdown(rows)), () => blocksToMarkdown(reference), 1);
    // A short row is written as it is; the header and its separator are as wide as the widest row. So the text
    // stays in proportion to what was sent (filled, every block was 69 kB of Markdown and 190 kB of HTML).
    const sent = JSON.stringify(rows).length;
    expect(md.length).toBeLessThanOrEqual(4 * sent);
    expect(blocksToHtml(rows).length).toBeLessThanOrEqual(6 * sent);
  });

  it("a named source is the budget of everything that shares none: the request's, on the server", () => {
    const request = fillerBudget();
    setFillerBudgetSource(() => request);
    try {
      const out = [hostile("a"), hostile("b"), hostile("c")].map((block) => normalizeBlock(block));
      expect(cellsOfAll(out) - 3000).toBe(40_000);
      blocksToDoc([hostile("d")]);
      expect(request.left).toBe(10_000);
      expect(request.refused).toBe(2);
      // A budget a caller shares comes first.
      const own = fillerBudget();
      sharingFillers(own, () => normalizeBlock(hostile("e")));
      expect(own.left).toBe(30_000);
      expect(request.left).toBe(10_000);
    } finally {
      setFillerBudgetSource(null);
    }
    expect(cellsOf(normalizeBlock(hostile("f")).content)).toBe(21_000);
  });

  it("oneFillerBudget inside another shares the outer one", () => {
    const budget = fillerBudget();
    sharingFillers(budget, () => {
      oneFillerBudget(() => normalizeBlock(hostile("a")));
      blocksToDoc([hostile("b")]);
      blocksToMarkdown([hostile("c")]);
    });
    expect(budget.left).toBe(10_000);
    expect(budget.refused).toBe(1);
  });
});
