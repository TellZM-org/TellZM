/**
 * The table repair adds no more than the table can justify, and keeps the
 * merged cells of real tables (spec 079 T097 fix rounds 2 and 3).
 *
 * Round 3 (R2-1) has two separate limits, because only fillers make the
 * result larger: filler cells at most `100 + 20 × (cells + rows)` and 20,000
 * for one table (round 4; above it the short rows stay short), and spans cut
 * only where they overlap, pass the last row, or pass a limit no real table
 * meets: a colspan of 1,000 (HTML's own), 100,000 places covered by spans
 * beyond their own cells, and rows reached by rowspans at most
 * `100 + 30 × (cells + rows)`.
 * Spans are never cut to make room for fillers, and the time does not depend
 * on the size of a span. No cell and no text is dropped or moved; a second
 * pass changes nothing; nothing throws.
 */
import { describe, expect, it } from "vitest";
import { inspectBlock, normalizeBlock } from "../normalize.js";
import { TableMap, fixTables } from "@tiptap/pm/tables";
import { EditorState } from "@tiptap/pm/state";
import { pageDocSchema } from "../schema.js";
import { parseInlineMarkdown } from "../markdown-inline.js";
import { inlineToMarkdown } from "../markdown-write.js";
import { blockToMarkdown } from "../read.js";
import { FILLER_MAX, MAX_COLSPAN, MAX_SPAN_PLACES, fillerAllowance, repairTable, rowReachAllowance, spanValue, staysShort } from "../table-repair.js";
import type { DocNode } from "../types.js";
import { expectInProportion, expectWithinTimes } from "./timing.js";

const para = (text: string): DocNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const cell = (text: string, attrs?: Record<string, unknown>): DocNode => ({ type: "tableCell", ...(attrs ? { attrs } : {}), content: [para(text)] });
const row = (...cells: DocNode[]): DocNode => (cells.length === 0 ? { type: "tableRow" } : { type: "tableRow", content: cells });
const table = (...rows: DocNode[]): DocNode => ({ type: "table", content: rows });

/** How many times the time of a plain table of the same size a table may take. */
const TIMES_PLAIN = 5;

/** A span as the repair reads it (R2-2): a whole number of at least 1, or a string of digits; else 1. */
function spanOf(value: unknown): number {
  if (typeof value === "string" && /^[0-9]+$/.test(value)) return Math.max(1, Number(value));
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : 1;
}

type Measure = { cells: number; rows: number; spanPlaces: number; rowReach: number; widestSpan: number; texts: string[] };

/** Cells and rows; the places spans cover beyond their own cells, and the rows rowspans reach beyond their own; every cell's text in order. */
function measure(t: DocNode): Measure {
  let cells = 0;
  let spanPlaces = 0;
  let rowReach = 0;
  let widestSpan = 0;
  const texts: string[] = [];
  const rows = t.content ?? [];
  for (const r of rows) {
    for (const c of r.content ?? []) {
      cells++;
      const cols = spanOf(c.attrs?.colspan);
      const down = spanOf(c.attrs?.rowspan);
      spanPlaces += cols * down - 1;
      rowReach += down - 1;
      widestSpan = Math.max(widestSpan, cols);
      texts.push(JSON.stringify(c.content ?? []));
    }
  }
  return { cells, rows: rows.length, spanPlaces, rowReach, widestSpan, texts };
}

/** A plain even table of about as many bytes: ten cells in each row, no spans. */
function plainAsLargeAs(input: DocNode): DocNode {
  const line = row(...Array.from({ length: 10 }, (_, i) => cell(`p${i}`)));
  return table(...Array.from({ length: Math.ceil(JSON.stringify(input).length / JSON.stringify(line).length) }, () => structuredClone(line)));
}

const readTable = (content: DocNode, type = "table") => normalizeBlock({ id: "b", type, content, props: {}, direction: "auto" });

/** The repair of `input` stays within the allowance, keeps every cell's text in order, is quick, and is a fixed point. */
function expectBounded(input: DocNode): DocNode {
  const sent = JSON.stringify(input).length;
  const before = measure(input);
  const out = repairTable(input);
  const plain = plainAsLargeAs(input);
  // The repair is one step of reading a table: it alone never takes longer than the whole reading of a plain one.
  expectWithinTimes("repairTable, against reading a plain table of the same size", 1, () => repairTable(input), () => readTable(plain));
  const after = measure(out);
  expect(after.cells - before.cells, "fillers added").toBeLessThanOrEqual(fillerAllowance(before.cells, before.rows));
  expect(after.widestSpan, "widest colspan").toBeLessThanOrEqual(MAX_COLSPAN);
  expect(after.spanPlaces, "places covered by spans").toBeLessThanOrEqual(MAX_SPAN_PLACES);
  expect(after.rowReach, "rows reached by rowspans").toBeLessThanOrEqual(rowReachAllowance(before.cells, before.rows));
  expect(JSON.stringify(out).length, "size of the result").toBeLessThanOrEqual(30 * sent + 10_000);
  // No cell dropped or moved: the sent cells come first in each row, in order; fillers only after them.
  expect(after.rows).toBe(before.rows);
  const realAfter: string[] = [];
  (out.content ?? []).forEach((r, i) => {
    const n = (input.content?.[i]?.content ?? []).length;
    (r.content ?? []).slice(0, n).forEach((c) => realAfter.push(JSON.stringify(c.content ?? [])));
  });
  expect(realAfter).toEqual(before.texts);
  // A second pass is a no-op.
  expect(repairTable(out)).toBe(out);
  return out;
}

function expectReadBounded(content: DocNode, type = "table"): void {
  const sent = JSON.stringify(content).length;
  const read = readTable(content, type);
  expect(JSON.stringify(read.content).length, "stored size").toBeLessThanOrEqual(30 * sent + 10_000);
  const plain = plainAsLargeAs(content);
  expectWithinTimes("normalizeBlock, against a plain table of the same size", TIMES_PLAIN, () => readTable(content, type), () => readTable(plain));
  const inspect = (body: DocNode, kind: string) => inspectBlock({ id: "b", type: kind, content: body, props: {}, direction: "auto" });
  expectWithinTimes("inspectBlock, against a plain table of the same size", TIMES_PLAIN, () => inspect(content, type), () => inspect(plain, "table"));
  // Read again: nothing changes.
  const again = normalizeBlock({ id: "b", type, content: read.content, props: read.props, direction: "auto" });
  expect(again.content).toEqual(read.content);
}

const SPANS = [30_000, 20_000_000, 2 ** 53];

describe("absurd spans", () => {
  for (const span of SPANS) {
    for (const attr of ["colspan", "rowspan"] as const) {
      it(`${attr} ${span} in one cell`, () => {
        const input = table(row(cell("a", { [attr]: span }), cell("b")), row(cell("c")), row(cell("d"), cell("e")));
        expectBounded(input);
        expectReadBounded(input);
      }, 20_000);

      it(`${attr} ${span} in every cell`, () => {
        const input = table(...[0, 1, 2].map((r) => row(...[0, 1, 2].map((c) => cell(`${r}${c}`, { [attr]: span })))));
        expectBounded(input);
        expectReadBounded(input);
      }, 20_000);

      it(`${attr} ${span} in an even one-row table: the one even table the repair changes`, () => {
        const input = table(row(cell("a", { [attr]: span })));
        const out = expectBounded(input);
        if (attr === "colspan") expect(out).not.toBe(input);
        expectReadBounded(input);
      }, 20_000);
    }
  }
});

describe("large without spans, or with spans it can justify only in part", () => {
  it("one row of 5,000 cells above 5,000 empty rows: the short rows stay short", () => {
    const input = table(row(...Array.from({ length: 5_000 }, (_, i) => cell(`c${i}`))), ...Array.from({ length: 5_000 }, () => row()));
    const out = expectBounded(input);
    expect(out.content?.[1]?.content ?? []).toHaveLength(0);
    expectReadBounded(input);
  }, 30_000);

  it("200 rows, the first with a colspan of 2,000", () => {
    const input = table(row(cell("a", { colspan: 2_000 })), ...Array.from({ length: 199 }, (_, i) => row(cell(`r${i}`))));
    expectBounded(input);
    expectReadBounded(input);
  }, 20_000);

  it("200 rows, each with a colspan of 2,000", () => {
    const input = table(...Array.from({ length: 200 }, (_, i) => row(cell(`r${i}`, { colspan: 2_000 }), cell(`s${i}`))));
    expectBounded(input);
    expectReadBounded(input);
  }, 20_000);

  it("a chain of 2,000 rows, each one cell with a rowspan to the end", () => {
    const n = 2_000;
    const input = table(...Array.from({ length: n }, (_, i) => row(cell(`r${i}`, { rowspan: n - i }))));
    expectBounded(input);
    expectReadBounded(input);
  }, 20_000);

  it("a chain of rows, each one cell with a rowspan to the end, as long as 5 MB holds", () => {
    const n = 50_000;
    const input = table(...Array.from({ length: n }, (_, i) => row(cell(`r${i}`, { rowspan: n - i }))));
    expect(JSON.stringify(input).length).toBeGreaterThan(4_000_000);
    expectBounded(input);
    expectReadBounded(input);
  }, 60_000);

  it("2,000 blocks, each a tiny table that claims the largest span allowed, read quickly and small", () => {
    const tiny = (i: number): DocNode => table(row(cell(`a${i}`, { colspan: MAX_COLSPAN, rowspan: 3 })), row(), row(cell(`b${i}`)));
    const plain = (i: number): DocNode => table(row(cell(`a${i}`), cell(`c${i}`)), row(cell(`b${i}`), cell(`d${i}`)));
    const inspectAll = (make: (i: number) => DocNode) => {
      let sent = 0;
      let stored = 0;
      for (let i = 0; i < 2_000; i++) {
        const content = make(i);
        sent += JSON.stringify(content).length;
        stored += JSON.stringify(inspectBlock({ id: `b${i}`, type: "table", content, props: {}, direction: "auto" }).block.content).length;
      }
      return { sent, stored };
    };
    expectWithinTimes("2,000 blocks, against 2,000 plain tables", TIMES_PLAIN, () => inspectAll(tiny), () => inspectAll(plain));
    const { sent, stored } = inspectAll(tiny);
    expect(stored, "stored size").toBeLessThanOrEqual(30 * sent + 10_000);
  }, 30_000);

  it("1,000 small tables with absurd spans nested in one block", () => {
    const small = (i: number): DocNode => table(row(cell(`a${i}`, { colspan: 30_000 }), cell(`b${i}`, { rowspan: 2 ** 53 })), row(cell(`c${i}`)));
    const content: DocNode = {
      type: "toggle",
      content: [{ type: "toggleSummary", content: [{ type: "text", text: "s" }] }, { type: "toggleBody", content: Array.from({ length: 1_000 }, (_, i) => small(i)) }],
    };
    expectReadBounded(content, "toggle");
  }, 30_000);
});

describe("a table stored in the older form, rows of texts (round 3, N4 review of normalize.ts)", () => {
  it("one row of 3,000 texts above 3,000 empty rows: the same filler limit, the short rows stay short", () => {
    const content = { rows: [Array.from({ length: 3_000 }, (_, i) => `c${i}`), ...Array.from({ length: 3_000 }, () => [])] };
    const sent = JSON.stringify(content).length;
    const readRows = (rows: string[][]) => normalizeBlock({ id: "b", type: "table", content: { rows }, props: {}, direction: "auto" });
    const read = readRows(content.rows);
    expect(JSON.stringify(read.content).length, "stored size").toBeLessThanOrEqual(30 * sent + 10_000);
    const again = normalizeBlock({ id: "b", type: "table", content: read.content, props: read.props, direction: "auto" });
    expect(again.content).toEqual(read.content);
    const plain = Array.from({ length: 600 }, () => Array.from({ length: 10 }, (_, i) => `c${i}`));
    expectWithinTimes("3,000 texts above 3,000 rows, against 600 rows of 10", TIMES_PLAIN, () => readRows(content.rows), () => readRows(plain));
  }, 30_000);

  it("300,000 empty rows: read without an error", () => {
    const content = { rows: [["a", "b"], ...Array.from({ length: 300_000 }, () => [])] };
    expect(() => normalizeBlock({ id: "b", type: "table", content, props: {}, direction: "auto" })).not.toThrow();
  }, 60_000);

  it("a short row within the limit is still filled, as before", () => {
    const read = normalizeBlock({ id: "b", type: "table", content: { rows: [["a", "b", "c"], ["d"]] }, props: {}, direction: "auto" });
    expect(((read.content as DocNode).content ?? []).map((r) => (r.content ?? []).length)).toEqual([3, 3]);
  });
});

describe("real tables keep their merged cells (round 3, R2-1)", () => {
  const head = (text: string, attrs?: Record<string, unknown>): DocNode => ({ type: "tableHeader", ...(attrs ? { attrs } : {}), content: [para(text)] });
  const empty = (attrs?: Record<string, unknown>): DocNode => ({ type: "tableCell", ...(attrs ? { attrs } : {}), content: [{ type: "paragraph" }] });

  /** A Gantt chart: a header of days, and per task [name][gap][bar][gap]. */
  function gantt(days: number, tasks: number): DocNode {
    return table(
      row(head("Task"), ...Array.from({ length: days }, (_, i) => head(`${i + 1}`))),
      ...Array.from({ length: tasks }, (_, i) => {
        const start = (i * 7) % (days - 10);
        const len = 5 + (i % 6);
        return row(cell(`task ${i}`), empty({ colspan: start + 1 }), cell("bar", { colspan: len }), empty({ colspan: days - start - 1 - len }));
      }),
    );
  }

  const REAL: [string, () => DocNode][] = [
    ...([[90, 20], [90, 30], [90, 60], [365, 20], [31, 40], [365, 100]] as const).map(([d, t]): [string, () => DocNode] => [`gantt ${d} days × ${t} tasks`, () => gantt(d, t)]),
    ["roadmap: 52 weeks, 40 rows of [task][bar colspan 52]", () => table(row(head("Task"), ...Array.from({ length: 52 }, (_, i) => head(`W${i + 1}`))), ...Array.from({ length: 40 }, (_, i) => row(cell(`task${i}`), cell("all year", { colspan: 52 }))))],
    ["a title cell of colspan 30 over 5 × 30", () => table(row(head("Title", { colspan: 30 })), ...Array.from({ length: 5 }, () => row(...Array.from({ length: 30 }, (_, i) => cell(`v${i}`)))))],
    ["a side header of rowspan 60 beside 60 × 3", () => table(...Array.from({ length: 60 }, (_, r) => row(...(r === 0 ? [head("Side", { rowspan: 60 })] : []), cell("a"), cell("b"), cell("c"))))],
    ["a side header of rowspan 500 beside 500 × 2", () => table(...Array.from({ length: 500 }, (_, r) => row(...(r === 0 ? [head("Side", { rowspan: 500 })] : []), cell(`a${r}`), cell(`b${r}`))))],
    ["a week of 48 half hours, one 8-hour meeting a day", () => table(row(head("Time"), ...["M", "T", "W", "T", "F", "S", "S"].map((d) => head(d))), ...Array.from({ length: 48 }, (_, r) => row(cell(`${r}`), ...(r === 16 ? Array.from({ length: 7 }, () => cell("meet", { rowspan: 16 })) : r > 16 && r < 32 ? [] : Array.from({ length: 7 }, () => empty())))))],
    ["60 days × 48 half hours, an all-day cell each day (round 4, N7)", () => table(row(head("Time"), ...Array.from({ length: 60 }, (_, d) => head(`d${d}`))), ...Array.from({ length: 48 }, (_, r) => row(cell(`${r}`), ...(r === 0 ? Array.from({ length: 60 }, (_, d) => cell(`all ${d}`, { rowspan: 48 })) : []))))],
    ["20 columns, a full-width band every third row", () => table(...Array.from({ length: 90 }, (_, i) => (i % 3 === 0 ? row(head(`Section ${i}`, { colspan: 20 })) : row(...Array.from({ length: 20 }, (_, c) => cell(`${c}`))))))],
    ["a year: 12 month headers over 365 day cells", () => table(row(...[31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].map((d, i) => head(`m${i}`, { colspan: d }))), row(...Array.from({ length: 365 }, (_, i) => cell(`${i}`))))],
    ["a form: a header of 12, 50 rows of [label][value colspan 11]", () => table(row(...Array.from({ length: 12 }, (_, i) => head(`h${i}`))), ...Array.from({ length: 50 }, (_, i) => row(cell(`label${i}`), cell("value", { colspan: 11 }))))],
  ];

  const problems = (t: DocNode) => (TableMap.get(pageDocSchema.nodeFromJSON(t)).problems ?? []).filter((p) => p.type !== "colwidth mismatch");

  for (const [name, make] of REAL) {
    it(`${name}: even, comes back as the same object, far from every limit`, () => {
      const input = make();
      expect(problems(input)).toEqual([]);
      expect(repairTable(input)).toBe(input);
      const read = normalizeBlock({ id: "b", type: "table", content: input, props: {}, direction: "auto" });
      expect(measure(read.content as DocNode).spanPlaces).toBe(measure(input).spanPlaces);
      const m = measure(input);
      expect(m.spanPlaces * 2).toBeLessThanOrEqual(MAX_SPAN_PLACES);
      expect(m.rowReach * 2).toBeLessThanOrEqual(rowReachAllowance(m.cells, m.rows));
    });
  }

  it("a real table made uneven by removing a cell is evened, with no span cut", () => {
    const input = gantt(90, 30);
    const rows = input.content ?? [];
    const shortened = { ...input, content: rows.map((r, i) => (i === 5 ? { ...r, content: (r.content ?? []).slice(0, -1) } : r)) };
    expect(problems(shortened).length).toBeGreaterThan(0);
    const out = repairTable(shortened);
    expect(problems(out)).toEqual([]);
    (shortened.content ?? []).forEach((r, ri) =>
      (r.content ?? []).forEach((c, ci) => {
        const after = out.content?.[ri]?.content?.[ci];
        expect(spanOf(after?.attrs?.colspan)).toBe(spanOf(c.attrs?.colspan));
        expect(spanOf(after?.attrs?.rowspan)).toBe(spanOf(c.attrs?.rowspan));
      }),
    );
  });

  it("spans are never cut to make room for fillers: a wide table with a short row too long to fill keeps its spans and stays short", () => {
    const input = table(row(cell("a", { colspan: 900 })), ...Array.from({ length: 30 }, (_, i) => row(cell(`r${i}`))));
    const out = repairTable(input);
    expect(out.content?.[0]?.content?.[0]?.attrs?.colspan).toBe(900);
    expect(out.content?.[1]?.content).toHaveLength(1);
  });
});

describe("span attributes that are not whole numbers (round 3, R2-2)", () => {
  const cases: [unknown, number][] = [["3", 3], ["03", 3], [3, 3], [0, 1], [-2, 1], [1.5, 1], [true, 1], [null, 1], ["", 1], ["2x", 1], ["-2", 1], ["1.5", 1]];
  for (const attr of ["colspan", "rowspan"] as const) {
    for (const [value, expected] of cases) {
      it(`${attr} ${JSON.stringify(value)} reads as ${expected}, stored as the number`, () => {
        const input = table(row(cell("a", { [attr]: value }), cell("b"), cell("c")), row(cell("d"), cell("e"), cell("f")), row(cell("g"), cell("h"), cell("i")));
        const out = repairTable(input);
        expect(out.content?.[0]?.content?.[0]?.attrs?.[attr]).toBe(expected);
        expect(repairTable(out)).toBe(out);
      });
    }
  }

  for (const value of ["3", 1.5]) {
    it(`a rowspan of ${JSON.stringify(value)}: five sessions of load, edit and save keep the table's size`, () => {
      let t: DocNode = table(row(cell("a", { rowspan: value }), cell("b")), row(cell("c"), cell("d")), row(cell("e"), cell("f")));
      const shapes: string[] = [];
      for (let session = 0; session < 5; session++) {
        t = normalizeBlock({ id: "b", type: "table", content: t, props: {}, direction: "auto" }).content as DocNode;
        let state = EditorState.create({ schema: pageDocSchema, doc: pageDocSchema.nodeFromJSON({ type: "doc", content: [t] }) });
        for (let i = 0; i < 10; i++) {
          const tr = fixTables(state);
          if (tr === undefined || !tr.docChanged) break;
          state = state.apply(tr);
        }
        t = state.doc.child(0).toJSON() as DocNode;
        shapes.push(JSON.stringify((t.content ?? []).map((r) => (r.content ?? []).length)));
      }
      expect(new Set(shapes).size, shapes.join(" ")).toBe(1);
    });
  }
});

describe("sparse sheets are filled (round 4)", () => {
  const sheet = (columns: number, rows: number): DocNode =>
    table(row(...Array.from({ length: columns }, (_, i) => cell(`h${i}`))), ...Array.from({ length: rows }, (_, i) => row(cell(`v${i}`))));
  const lengths = (t: unknown) => ((t as DocNode).content ?? []).map((r) => (r.content ?? []).length);

  it("30 columns over 50 rows of one cell, in both stored forms", () => {
    expect(lengths(repairTable(sheet(30, 50)))).toEqual(Array<number>(51).fill(30));
    const older = { rows: [Array.from({ length: 30 }, (_, i) => `h${i}`), ...Array.from({ length: 50 }, (_, i) => [`v${i}`])] };
    const read = normalizeBlock({ id: "b", type: "table", content: older, props: {}, direction: "auto" });
    expect(lengths(read.content)).toEqual(Array<number>(51).fill(30));
  });

  it("at most 20,000 fillers for one table, however many cells it has", () => {
    expect(FILLER_MAX).toBe(20_000);
    expect(fillerAllowance(30, 10)).toBe(900);
    expect(fillerAllowance(500_000, 500_000)).toBe(20_000);
    // 201 columns over 100 rows needs exactly 20,000; one row more stays short.
    const wide = (rows: number) => table(...Array.from({ length: 10 }, () => row(...Array.from({ length: 201 }, (_, i) => cell(`h${i}`)))), ...Array.from({ length: rows }, (_, i) => row(cell(`v${i}`))));
    expect(new Set(lengths(repairTable(wide(100))))).toEqual(new Set([201]));
    const short = wide(101);
    expect(repairTable(short)).toBe(short);
  });
});

describe("staysShort: the decision without a grid (round 4)", () => {
  const spans = (t: DocNode) => (t.content ?? []).map((r) => (r.content ?? []).map((c) => ({ colspan: spanValue(c.attrs?.colspan), rowspan: spanValue(c.attrs?.rowspan) })));

  it("says of 400 random repaired tables what their grid says", () => {
    let seed = 5;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    let short = 0;
    for (let i = 0; i < 400; i++) {
      const wide = next(3) === 0 ? 150 + next(150) : 1 + next(6);
      const rows = next(3) === 0 ? 100 + next(100) : 1 + next(6);
      const cells = (n: number) => Array.from({ length: n }, (_, c) => cell(`${c}`, next(5) === 0 ? { colspan: 1 + next(4), rowspan: 1 + next(4) } : undefined));
      const t = repairTable(table(row(...cells(wide)), ...Array.from({ length: rows }, () => row(...cells(next(3))))));
      const missing = (TableMap.get(pageDocSchema.nodeFromJSON(t)).problems ?? []).some((p) => p.type === "missing");
      expect(staysShort(spans(t)), JSON.stringify(spans(t)).slice(0, 200)).toBe(missing);
      if (missing) short++;
    }
    expect(short).toBeGreaterThan(20);
    expect(short).toBeLessThan(380);
  });

  it("takes time in proportion to the cells, not to the grid: 20,000 cells above 20,000 rows", () => {
    expectInProportion(
      "staysShort",
      (n) => [Array.from({ length: n }, () => ({ colspan: 1, rowspan: 1 })), ...Array.from({ length: n }, () => [{ colspan: 1, rowspan: 1_000_000_000 }])],
      (rows) => expect(staysShort(rows)).toBe(true),
      20_000,
    );
  }, 60_000);
});

describe("Markdown of a table (round 4)", () => {
  const md = (t: DocNode) => blockToMarkdown({ id: "b", type: "table", content: t, props: {}, direction: "auto" });
  const columns = (line: string) => line.split("|").length - 2;

  it("a short table: the header and the separator as wide as the widest row, the short rows as they are", () => {
    const lines = md(table(row(cell("a"), cell("b")), row(...Array.from({ length: 3_000 }, (_, i) => cell(`c${i}`))), ...Array.from({ length: 3_000 }, (_, i) => row(cell(`v${i}`))), row())).split("\n");
    expect(lines).toHaveLength(3_004);
    expect(columns(lines[0] ?? "")).toBe(3_000);
    expect(lines[0]).toMatch(/^\| a \| b \|  \|/);
    expect(columns(lines[1] ?? "")).toBe(3_000);
    expect(columns(lines[2] ?? "")).toBe(3_000);
    expect(lines[3]).toBe("| v0 |");
    expect(lines[3_002]).toBe("| v2999 |");
    expect(lines[3_003]).toBe("|  |");
  });

  it("5,000 cells above 5,000 empty rows: the Markdown stays in proportion to the table", () => {
    const t = table(row(...Array.from({ length: 5_000 }, (_, i) => cell(`c${i}`))), ...Array.from({ length: 5_000 }, () => row()));
    expect(md(t).length).toBeLessThanOrEqual(JSON.stringify(t).length);
  }, 60_000);

  it("every other table as before: short rows filled, a row with a merged cell padded to the widest", () => {
    expect(md(table(row(cell("a"), cell("b"), cell("c")), row(cell("d"))))).toBe("| a | b | c |\n| --- | --- | --- |\n| d |  |  |");
    expect(md(table(row(cell("a"), cell("b"), cell("c")), row(cell("wide", { colspan: 3 }))))).toBe("| a | b | c |\n| --- | --- | --- |\n| wide |  |  |");
    // An even chart whose rows hold few cells is not a short table, whatever the number of cells in its rows.
    const chart = table(row(...Array.from({ length: 366 }, (_, i) => cell(`d${i}`))), ...Array.from({ length: 100 }, () => row(cell("task"), cell("bar", { colspan: 365 }))));
    for (const line of md(chart).split("\n")) expect(columns(line)).toBe(366);
  });

  it("300,000 rows, and a code block with 300,000 runs of backticks: no error", () => {
    expect(md({ type: "table", content: Array.from({ length: 300_000 }, () => row(cell("x"))) }).length).toBeGreaterThan(300_000);
    const code: DocNode = { type: "codeBlock", content: [{ type: "text", text: "` a ".repeat(300_000) + "````" }] };
    expect(blockToMarkdown({ id: "b", type: "codeBlock", content: code, props: {}, direction: "auto" })).toMatch(/^`````/);
  }, 120_000);
});

describe("no call takes one argument for each piece of content (round 4)", () => {
  const n = 300_000;
  const textOf = (nodes: DocNode[]) => nodes.map((node) => node.text ?? "").join("");

  it("Markdown text with 300,000 pieces inside one bold, strike or italic run", () => {
    for (const [open, close] of [["**", "**"], ["~~", "~~"], ["*", "*"]] as const) {
      const inner = "[@a](mention:user:u1) ".repeat(n / 2);
      expect(() => parseInlineMarkdown(`${open}z ${inner}z${close}`), open).not.toThrow();
    }
  }, 120_000);

  it("a bold text of 300,000 pieces is written", () => {
    const pieces = Array.from({ length: n }, (_, i): DocNode => ({ type: "text", text: "ab ", marks: i % 2 === 0 ? [{ type: "bold" }] : [{ type: "bold" }, { type: "italic" }] }));
    expect(() => inlineToMarkdown(pieces)).not.toThrow();
  }, 120_000);

  it("a paragraph holding a block of 300,000 pieces is read, no text lost", () => {
    const inner = { type: "paragraph", content: Array.from({ length: n }, (_, i): DocNode => ({ type: "text", text: "a", marks: i % 2 === 0 ? [{ type: "bold" }] : [] })) };
    const read = normalizeBlock({ id: "b", type: "paragraph", content: [{ type: "text", text: "x" }, inner], props: {}, direction: "auto" });
    expect(textOf((read.content as DocNode).content ?? [])).toHaveLength(n + 1);
  }, 120_000);
});

describe("within the allowance, as in round 1", () => {
  it("a colspan past the others still fills the short rows", () => {
    const out = repairTable(table(row(cell("a", { colspan: 4 })), row(cell("b"), cell("c"))));
    expect(out.content?.[1]?.content).toHaveLength(4);
  });
});
