/**
 * Spec 079, phase 16 conversion fix: a table whose cells hold styled text pieces.
 *
 * A report-mode conversion of a copy of production refused one page: two `table`
 * rows stored `{rows: [{cells: [[{type: "text", text, styles}], []]}]}`, BlockNote's
 * shape, with bold or italic on some runs. The cell reader kept the text and
 * dropped `type` and `styles`. A cell that holds runs is now read the way a
 * paragraph reads its runs: the text as typed, `styles` as marks with the same
 * precedence (`styles` over `marks`, code alone), a style with no mark reported
 * and named. Cells of a string, `{text}` or arrays of those read as before.
 *
 * All content here is made up.
 */
import { describe, expect, it } from "vitest";
import { blockPlainText, blockToHtml, blockToMarkdown, inspectBlock, isCanonical, normalizeBlock } from "../index.js";
import type { DocNode, StoredBlock } from "../index.js";

const table = (content: unknown): StoredBlock => ({ id: "t1", type: "table", content, props: {}, direction: "auto" });
const run = (text: string, styles: Record<string, unknown> = {}) => ({ type: "text", text, styles });
const cellOf = (rowType: "tableHeader" | "tableCell", ...inline: DocNode[]): DocNode => ({
  type: rowType,
  content: [inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" }],
});
const t = (text: string, ...marks: string[]): DocNode => (marks.length > 0 ? { type: "text", text, marks: marks.map((type) => ({ type })) } : { type: "text", text });

/** Production's shape: rows of `{cells}`, each cell a list of zero or one styled run, `styles` empty, bold or italic. */
const PRODUCTION_SHAPE = table({
  rows: [
    { cells: [[run("Item", { bold: true })], [run("Owner", { bold: true })], [run("Notes")]] },
    { cells: [[run("First line")], [run("Ann", { italic: true })], []] },
    { cells: [[run("Second line", {})], [], [run("Due soon", { bold: true })]] },
  ],
});

describe("a table whose cells hold styled text pieces", () => {
  it("is recognised and converts, its formatting kept as marks", () => {
    const { block, unrecognised, unmarkedStyles } = inspectBlock(PRODUCTION_SHAPE);
    expect(unrecognised).toBe(false);
    expect(unmarkedStyles).toEqual([]);
    expect(block.content).toEqual({
      type: "table",
      content: [
        { type: "tableRow", content: [cellOf("tableHeader", t("Item", "bold")), cellOf("tableHeader", t("Owner", "bold")), cellOf("tableHeader", t("Notes"))] },
        { type: "tableRow", content: [cellOf("tableCell", t("First line")), cellOf("tableCell", t("Ann", "italic")), cellOf("tableCell")] },
        { type: "tableRow", content: [cellOf("tableCell", t("Second line")), cellOf("tableCell"), cellOf("tableCell", t("Due soon", "bold"))] },
      ],
    });
  });

  it("a second conversion changes nothing", () => {
    const once = normalizeBlock(PRODUCTION_SHAPE);
    expect(isCanonical(once)).toBe(true);
    expect(normalizeBlock(once)).toEqual(once);
    expect(inspectBlock(once).unrecognised).toBe(false);
  });

  it("the readers show the text, with the formatting", () => {
    const once = normalizeBlock(PRODUCTION_SHAPE);
    for (const block of [PRODUCTION_SHAPE, once]) {
      expect(blockPlainText(block)).toBe(["Item\tOwner\tNotes", "First line\tAnn\t", "Second line\t\tDue soon"].join("\n"));
      expect(blockToMarkdown(block)).toContain("| **Item** | **Owner** | Notes |");
      expect(blockToMarkdown(block)).toContain("| First line | *Ann* |  |");
      expect(blockToHtml(block)).toContain("<strong>Due soon</strong>");
    }
  });

  it("a run's text is read as typed, as in a paragraph: its stars are characters, not Markdown", () => {
    const { block, unrecognised } = inspectBlock(table({ rows: [{ cells: [[run("2 * 3 **not bold**")]] }] }));
    expect(unrecognised).toBe(false);
    expect(block.content).toEqual({ type: "table", content: [{ type: "tableRow", content: [cellOf("tableHeader", t("2 * 3 **not bold**"))] }] });
  });

  it("a cell of several runs, a link run, and runs that carry marks instead of styles", () => {
    const { block, unrecognised } = inspectBlock(
      table({
        rows: [
          [
            [run("Plain "), run("bold", { bold: true }), run(" and "), run("both", { bold: true, italic: true })],
            [{ type: "link", href: "https://example.test/a", content: [run("a link", { italic: true })] }],
            [{ text: "marked", marks: [{ type: "strike" }] }],
          ],
        ],
      }),
    );
    expect(unrecognised).toBe(false);
    const [first, second, third] = ((block.content as DocNode).content?.[0]?.content ?? []) as DocNode[];
    expect(first).toEqual(cellOf("tableHeader", t("Plain "), t("bold", "bold"), t(" and "), t("both", "bold", "italic")));
    expect(second).toEqual(cellOf("tableHeader", { type: "text", text: "a link", marks: [{ type: "link", attrs: { href: "https://example.test/a" } }, { type: "italic" }] }));
    expect(third).toEqual(cellOf("tableHeader", t("marked", "strike")));
  });

  it("a table mixing plain, {text} and styled cells: plain and {text} cells read as before, as Markdown", () => {
    const { block, unrecognised } = inspectBlock(
      table({
        rows: [
          ["**Head**", { text: "Second" }, [run("Third", { bold: true })]],
          [["a", "b"], [{ text: "*c*" }], [run("x"), "**y**"]],
        ],
      }),
    );
    expect(unrecognised).toBe(false);
    expect(block.content).toEqual({
      type: "table",
      content: [
        { type: "tableRow", content: [cellOf("tableHeader", t("Head", "bold")), cellOf("tableHeader", t("Second")), cellOf("tableHeader", t("Third", "bold"))] },
        // A string beside a run is Markdown on its own, as in a paragraph's runs.
        { type: "tableRow", content: [cellOf("tableCell", t("ab")), cellOf("tableCell", t("c", "italic")), cellOf("tableCell", t("x"), t("y", "bold"))] },
      ],
    });
  });

  it("a styled cell holding only an empty string is an empty cell", () => {
    const { block, unrecognised } = inspectBlock(table({ rows: [{ cells: [[run("", { bold: true })], [run("Text")]] }] }));
    expect(unrecognised).toBe(false);
    expect(block.content).toEqual({ type: "table", content: [{ type: "tableRow", content: [cellOf("tableHeader"), cellOf("tableHeader", t("Text"))] }] });
  });

  it("strike is a mark: kept; code is kept alone, as in a paragraph", () => {
    const strike = inspectBlock(table({ rows: [{ cells: [[run("gone", { strike: true })], [run("x()", { code: true })]] }] }));
    expect(strike.unrecognised).toBe(false);
    expect(strike.block.content).toEqual({ type: "table", content: [{ type: "tableRow", content: [cellOf("tableHeader", t("gone", "strike")), cellOf("tableHeader", t("x()", "code"))] }] });
    // Code excludes the other marks: code is kept, the conflict reported (the same rule as a paragraph's run).
    const both = inspectBlock(table({ rows: [{ cells: [[run("x()", { code: true, bold: true })]] }] }));
    expect(both.unrecognised).toBe(true);
    expect(both.block.content).toEqual({ type: "table", content: [{ type: "tableRow", content: [cellOf("tableHeader", t("x()", "code"))] }] });
  });

  it("a style with no mark is reported and named, never silently dropped; the marks it has are kept", () => {
    const { block, unrecognised, unmarkedStyles } = inspectBlock(
      table({ rows: [{ cells: [[run("u", { underline: true, bold: true })], [run("c", { textColor: "red", backgroundColor: "yellow" })], [run("z", { madeUpStyle: true })]] }] }),
    );
    expect(unrecognised).toBe(true);
    // A key that is not a BlockNote style name is not printed: it could be anything a writer stored.
    expect(unmarkedStyles).toEqual(["(other)", "backgroundColor", "textColor", "underline"]);
    expect(block.content).toEqual({
      type: "table",
      content: [{ type: "tableRow", content: [cellOf("tableHeader", t("u", "bold")), cellOf("tableHeader", t("c")), cellOf("tableHeader", t("z"))] }],
    });
    // A style that is off is not formatting: nothing to report.
    expect(inspectBlock(table({ rows: [{ cells: [[run("u", { underline: false })]] }] })).unrecognised).toBe(false);
  });

  it("a paragraph's run decides the same way", () => {
    const para = (styles: Record<string, unknown>) => inspectBlock({ id: "p", type: "paragraph", content: [run("w", styles)], props: {}, direction: "auto" });
    expect(para({ strike: true }).block.content).toEqual({ type: "paragraph", content: [t("w", "strike")] });
    expect(para({ underline: true }).unmarkedStyles).toEqual(["underline"]);
    expect(para({ underline: true }).block.content).toEqual({ type: "paragraph", content: [t("w")] });
  });

  it("cells that hold a string, {text} or nested arrays of them convert exactly as before", () => {
    const { block, unrecognised } = inspectBlock(table({ rows: [{ cells: ["A", { text: "**B**" }] }, [["c", ["d"]], 5]] }));
    expect(unrecognised).toBe(false);
    expect(block.content).toEqual({
      type: "table",
      content: [
        { type: "tableRow", content: [cellOf("tableHeader", t("A")), cellOf("tableHeader", t("B", "bold"))] },
        { type: "tableRow", content: [cellOf("tableCell", t("cd")), cellOf("tableCell", t("5"))] },
      ],
    });
    // A {text} cell with a key nothing reads is still reported.
    expect(inspectBlock(table({ rows: [[{ text: "x", other: 1 }]] })).unrecognised).toBe(true);
  });
});

describe("other containers whose items hold styled text pieces", () => {
  const b = run("B", { bold: true });
  const inspect = (type: string, content: unknown) => inspectBlock({ id: "x", type, content, props: {}, direction: "auto" });
  const boldPara = { type: "paragraph", content: [t("B", "bold")] };

  it("a list entry {text, styles} without a type is one item with its marks (it was reported before)", () => {
    const { block, unrecognised } = inspect("bulletListItem", [{ text: "B", styles: { bold: true } }, { text: "plain" }]);
    expect(unrecognised).toBe(false);
    expect(block.content).toEqual({
      type: "bulletList",
      content: [
        { type: "listItem", content: [boldPara] },
        { type: "listItem", content: [{ type: "paragraph", content: [t("plain")] }] },
      ],
    });
    const task = inspect("checkListItem", [{ text: "C", styles: { italic: true } }]);
    expect(task.unrecognised).toBe(false);
    expect(task.block.content).toEqual({ type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [t("C", "italic")] }] }] });
  });

  it("covered already: list entries that are runs, quotes, callouts, and blocks inside toggles and columns", () => {
    expect(inspect("numberedListItem", [b])).toMatchObject({ unrecognised: false, block: { content: { type: "orderedList", content: [{ type: "listItem", content: [boldPara] }] } } });
    expect(inspect("quote", [b])).toMatchObject({ unrecognised: false, block: { content: { type: "blockquote", content: [boldPara] } } });
    expect(inspect("callout", [b])).toMatchObject({ unrecognised: false, block: { content: { content: [boldPara] } } });
    const toggle = inspect("toggle", { text: "S", blocks: [{ type: "paragraph", content: [b] }] });
    expect(toggle.unrecognised).toBe(false);
    expect((toggle.block.content as DocNode).content?.[1]).toEqual({ type: "toggleBody", content: [boldPara] });
    const columns = inspect("columnList", { columns: [{ blocks: [{ type: "paragraph", content: [b] }] }, { blocks: [] }] });
    expect(columns.unrecognised).toBe(false);
    expect((columns.block.content as DocNode).content?.[0]).toEqual({ type: "column", content: [boldPara] });
  });

  it("not read: runs where a toggle, a column or a callout keeps its text string; reported, so a conversion refuses them", () => {
    expect(inspect("toggle", { text: [b], blocks: [] }).unrecognised).toBe(true);
    expect(inspect("toggle", [b]).unrecognised).toBe(true);
    expect(inspect("columnList", { columns: [{ text: [b] }] }).unrecognised).toBe(true);
    expect(inspect("columnList", { columns: [[b]] }).unrecognised).toBe(true);
    expect(inspect("callout", { text: [b] }).unrecognised).toBe(true);
  });
});
