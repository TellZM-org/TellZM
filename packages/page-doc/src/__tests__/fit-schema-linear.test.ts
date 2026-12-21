/**
 * The schema fitter takes time in proportion to what it reads (spec 079 T097
 * fix round 3, N4). It used to copy the rest of a child list for every child,
 * and to read the rest again for every node it put in place of another, so a
 * node with many children (the rows of a table, the cells of a row, a page of
 * unknown nodes) took time growing with their square.
 *
 * The faster fitter must give exactly the same results: the old one is kept,
 * test only, in `fit-schema-reference.ts`, and random child lists (valid,
 * invalid, inline runs between blocks, toggles with two bodies, tables, lists)
 * must give the same output and the same reports.
 */
import { describe, expect, it } from "vitest";
import { fitToSchema } from "../fit-schema.js";
import type { DocNode } from "../types.js";
import { fitToSchema as referenceFit } from "./fit-schema-reference.js";
import { expectInProportion } from "./timing.js";

// ─── Same results as the reference ────────────────────────────────────────────

let seed = 79;
function rnd(): number {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
const pick = <T,>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)] as T;
let label = 0;
const text = (): DocNode => ({ type: "text", text: `t${label++}`, ...(rnd() < 0.2 ? { marks: [{ type: pick(["bold", "italic", "nope", "link"]), ...(rnd() < 0.5 ? { attrs: { href: pick(["https://x.test", "javascript:x", 3]) } } : {}) }] } : {}) });

const BLOCK_TYPES = [
  "paragraph", "heading", "blockquote", "bulletList", "orderedList", "listItem", "codeBlock", "horizontalRule",
  "table", "tableRow", "tableCell", "tableHeader", "taskList", "taskItem", "callout", "toggle", "toggleSummary",
  "toggleBody", "columnList", "column", "equation", "image", "island", "unknownBlock", "mystery",
] as const;

/** The children each parent expects: half the random children are of these, so their order and what comes between them matter. */
const EXPECTS: Record<string, readonly string[]> = {
  doc: ["paragraph", "table", "toggle"],
  toggle: ["toggleSummary", "toggleBody"],
  toggleBody: ["paragraph", "toggle"],
  table: ["tableRow"],
  tableRow: ["tableCell", "tableHeader"],
  tableCell: ["paragraph", "table"],
  tableHeader: ["paragraph"],
  bulletList: ["listItem"],
  orderedList: ["listItem"],
  listItem: ["paragraph", "bulletList"],
  taskList: ["taskItem"],
  taskItem: ["paragraph", "taskList"],
  columnList: ["column"],
  column: ["paragraph", "columnList"],
  callout: ["paragraph"],
  blockquote: ["paragraph"],
};

/** A random child of `parent`: one it expects, a known or unknown block, inline nodes, or junk. */
function child(depth: number, parent: string): unknown {
  const r = rnd();
  if (r < 0.04) return pick([null, 3, "loose", { text: "no type" }, []]);
  if (r < 0.2) return text();
  if (r < 0.25) return pick([{ type: "hardBreak" }, { type: "mention", attrs: { kind: "page", id: "p1", label: "P" } }, { type: "pageMention", attrs: { pageId: "p2" } }]);
  const expected = EXPECTS[parent];
  const type = expected !== undefined && rnd() < 0.5 ? pick(expected) : pick(BLOCK_TYPES);
  const node: DocNode = { type };
  if (rnd() < 0.3) node.attrs = pick([{ blockId: `b${label++}` }, { level: 2, extra: 1 }, { colspan: 2 }, { blockType: pick(["embed", "button", "nope", ""]) }, { checked: true }]);
  if (depth < 3 && type !== "horizontalRule" && rnd() < 0.85) node.content = children(depth + 1, 1 + Math.floor(rnd() * 5), type) as DocNode[];
  if (type === "toggle" && rnd() < 0.5) {
    // A toggle with two bodies, or a body before its summary.
    node.content = pick([
      [{ type: "toggleSummary", content: [text()] }, { type: "toggleBody", content: [{ type: "paragraph", content: [text()] }] }, { type: "toggleBody", content: [{ type: "paragraph", content: [text()] }] }],
      [{ type: "toggleBody", content: [{ type: "paragraph", content: [text()] }] }, { type: "toggleSummary", content: [text()] }],
    ]);
  }
  return node;
}

function children(depth: number, n: number, parent: string): unknown[] {
  return Array.from({ length: n }, () => child(depth, parent));
}

/**
 * The children `parent` expects, in its order (a toggle's summary then body, a
 * table's rows), some repeated or left out, with text, unknown nodes and junk
 * put between them: the cases where what follows decides where a node goes.
 */
function structured(parent: string): unknown[] {
  const expected = EXPECTS[parent] ?? ["paragraph"];
  const out: unknown[] = [];
  for (const type of expected) {
    const times = pick([0, 1, 1, 1, 2]);
    for (let i = 0; i < times; i++) {
      while (rnd() < 0.4) out.push(pick([text(), text(), { type: "mystery", content: [text()] }, { type: "island", attrs: { blockType: pick(["embed", "nope"]) } }, null, { type: "paragraph", content: [text()] }]));
      const node = child(2, parent);
      out.push(isRecord(node) ? { ...node, type } : { type });
    }
  }
  while (rnd() < 0.4) out.push(pick([text(), { type: "mystery", content: [text()] }, { type: "paragraph", content: [text()] }]));
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const PARENTS = ["doc", "toggle", "toggleBody", "table", "tableRow", "tableCell", "bulletList", "listItem", "taskItem", "columnList", "column", "callout", "blockquote", "paragraph", "codeBlock", "heading"] as const;

function fitBoth(node: DocNode): { now: string; reference: string; reports: [number, number] } {
  let reports = 0;
  let referenceReports = 0;
  const now = JSON.stringify(fitToSchema(structuredClone(node), () => reports++));
  const reference = JSON.stringify(referenceFit(structuredClone(node), () => referenceReports++));
  return { now, reference, reports: [reports, referenceReports] };
}

describe("the faster fitter gives exactly the reference's results", () => {
  it("5,000 random child lists: the same output and the same number of reports", () => {
    let differ = 0;
    const examples: string[] = [];
    for (let i = 0; i < 5_000; i++) {
      const parent = pick(PARENTS);
      const content = i % 2 === 0 ? children(1, 1 + Math.floor(rnd() * 12), parent) : structured(parent);
      const node: DocNode = { type: parent, content: content as DocNode[] };
      const { now, reference, reports } = fitBoth(node);
      if (now !== reference || reports[0] !== reports[1]) {
        differ++;
        if (examples.length < 3) examples.push(JSON.stringify(node).slice(0, 400));
      }
    }
    expect(examples).toEqual([]);
    expect(differ).toBe(0);
  }, 60_000);

  it("the large shapes of the timing tests, at a size the reference reads quickly: the same", () => {
    for (const make of [rowsTable, wideRow, unknownNodes, alternating]) {
      const { now, reference, reports } = fitBoth(make(600));
      expect(now).toBe(reference);
      expect(reports[0]).toBe(reports[1]);
    }
  });
});

// ─── Time in proportion to the children ───────────────────────────────────────

const cell = (t: string): DocNode => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] });

function rowsTable(n: number): DocNode {
  return { type: "table", content: Array.from({ length: n }, (_, i) => ({ type: "tableRow", content: [cell(`r${i}`)] })) };
}
function wideRow(n: number): DocNode {
  return { type: "tableRow", content: Array.from({ length: n }, (_, i) => cell(`c${i}`)) };
}
function unknownNodes(n: number): DocNode {
  return { type: "doc", content: Array.from({ length: n }, (_, i) => ({ type: "unknownBlock", content: [{ type: "text", text: `u${i}` }] })) };
}
function alternating(n: number): DocNode {
  return {
    type: "doc",
    content: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? { type: "text", text: `t${i}` } : { type: "paragraph", content: [{ type: "text", text: `p${i}` }] })),
  };
}

describe("time in proportion to the children", () => {
  const SHAPES: [string, (n: number) => DocNode, number][] = [
    ["30,000 rows", rowsTable, 30_000],
    ["30,000 cells in one row", wideRow, 30_000],
    ["100,000 unknown nodes", unknownNodes, 100_000],
    ["100,000 alternating text and block nodes", alternating, 100_000],
  ];
  for (const [name, make, n] of SHAPES) {
    it(`${name}: in proportion to half as many`, () => {
      expectInProportion(name, make, (node) => fitToSchema(node, () => {}), n);
    }, 120_000);
  }
});
