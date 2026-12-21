/**
 * Spec 079, phase 8 fix round 1 (I1): a table stored as `{headers, rows}` (28
 * tables in the gallery templates; assistants may have stored it too) keeps
 * its header row. `headers`, when it is an array, is read as row 0 and as a
 * header row and is recognised; the stored rows are body rows. An empty
 * `headers` adds no row. The filler limits apply to the result as to any
 * stored `{rows}` table.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { blockPlainText, blockToMarkdown, inspectBlock, isCanonical, normalizeBlock } from "../index.js";
import type { DocNode, StoredBlock } from "../index.js";

const table = (content: unknown): StoredBlock => ({ id: "t1", type: "table", content, props: {} });

/** Each row of a table node as `[cell type, cell text]` pairs. */
function cells(node: unknown): Array<Array<[string, string]>> {
  const text = (n: DocNode): string => (n.type === "text" ? (n.text ?? "") : (n.content ?? []).map(text).join(""));
  return ((node as DocNode).content ?? []).map((row) => (row.content ?? []).map((cell): [string, string] => [cell.type, text(cell)]));
}

describe("a table stored with its headers beside its rows", () => {
  const stored = table({ headers: ["Topic", "Owner"], rows: [["Cadence", "Weekly"], ["Channel", "Slack"]] });

  it("reads the headers as row 0, of header cells, and every stored row as a body row; nothing is unrecognised", () => {
    const { block, unrecognised } = inspectBlock(stored);
    expect(unrecognised).toBe(false);
    expect(cells(block.content)).toEqual([
      [["tableHeader", "Topic"], ["tableHeader", "Owner"]],
      [["tableCell", "Cadence"], ["tableCell", "Weekly"]],
      [["tableCell", "Channel"], ["tableCell", "Slack"]],
    ]);
  });

  it("the header text is in the plain text and in the Markdown", () => {
    const plain = blockPlainText(stored);
    for (const word of ["Topic", "Owner", "Cadence", "Weekly", "Channel", "Slack"]) expect(plain).toContain(word);
    const markdown = blockToMarkdown(stored);
    expect(markdown.split("\n")[0]).toMatch(/Topic.*Owner/);
    expect(markdown).toContain("Cadence");
  });

  it("a second read changes nothing", () => {
    const once = normalizeBlock(stored);
    expect(normalizeBlock(once)).toEqual(once);
    expect(isCanonical(once)).toBe(true);
  });

  it("headers longer than the rows: the rows are filled to the header's width", () => {
    const { block, unrecognised } = inspectBlock(table({ headers: ["A", "B", "C"], rows: [["1"], ["2", "3"]] }));
    expect(unrecognised).toBe(false);
    expect(cells(block.content)).toEqual([
      [["tableHeader", "A"], ["tableHeader", "B"], ["tableHeader", "C"]],
      [["tableCell", "1"], ["tableCell", ""], ["tableCell", ""]],
      [["tableCell", "2"], ["tableCell", "3"], ["tableCell", ""]],
    ]);
  });

  it("headers shorter than the rows: the header row is filled to the rows' width", () => {
    const { block } = inspectBlock(table({ headers: ["A"], rows: [["1", "2", "3"]] }));
    expect(cells(block.content)).toEqual([
      [["tableHeader", "A"], ["tableHeader", ""], ["tableHeader", ""]],
      [["tableCell", "1"], ["tableCell", "2"], ["tableCell", "3"]],
    ]);
  });

  it("an empty headers array adds no row: the table is read as its rows alone", () => {
    const withEmpty = inspectBlock(table({ headers: [], rows: [["h1", "h2"], ["a", "b"]] }));
    expect(withEmpty.unrecognised).toBe(false);
    expect(withEmpty.block.content).toEqual(normalizeBlock(table({ rows: [["h1", "h2"], ["a", "b"]] })).content);
  });

  it("headers with no rows are a table of one header row", () => {
    for (const rows of [undefined, []]) {
      const { block, unrecognised } = inspectBlock(table({ headers: ["Only", "Header"], ...(rows ? { rows } : {}) }));
      expect(unrecognised, JSON.stringify(rows)).toBe(false);
      expect(cells(block.content)).toEqual([[["tableHeader", "Only"], ["tableHeader", "Header"]]]);
    }
  });

  it("a header cell in the {text} shape is read like a body cell", () => {
    const { block, unrecognised } = inspectBlock(table({ headers: [{ text: "A" }, "B"], rows: [["1", "2"]] }));
    expect(unrecognised).toBe(false);
    expect(cells(block.content)[0]).toEqual([["tableHeader", "A"], ["tableHeader", "B"]]);
  });

  it("headers that are not an array are not read, and are reported", () => {
    expect(inspectBlock(table({ headers: "A", rows: [["1"]] })).unrecognised).toBe(true);
  });
});

const templatesRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../../data/templates");
const hasGalleryTemplates = existsSync(templatesRoot);

describe.skipIf(!hasGalleryTemplates)("every block of the gallery templates (data/templates)", () => {
  const root = templatesRoot;
  // The body runs when the tests are collected, also when the block is skipped.
  const files = (hasGalleryTemplates ? readdirSync(root) : []).flatMap((category) => readdirSync(join(root, category)).filter((f) => f.endsWith(".json")).map((f) => join(root, category, f)));

  /** Strings of a stored table's headers and cells. */
  function tableStrings(content: unknown): string[] {
    if (typeof content !== "object" || content === null) return [];
    const rec = content as { headers?: unknown; rows?: unknown };
    const rows = [...(Array.isArray(rec.headers) ? [rec.headers] : []), ...(Array.isArray(rec.rows) ? rec.rows : [])];
    return rows.flatMap((row) => (Array.isArray(row) ? row.filter((c): c is string => typeof c === "string") : []));
  }

  /** What a person reads of a cell: its text without the inline Markdown markers the reader interprets. */
  function readable(cell: string): string {
    return blockPlainText({ id: "c", type: "paragraph", content: cell, props: {} });
  }

  it("reads every file", () => {
    expect(files.length).toBeGreaterThan(30); // the published source carries a part of them
  });

  it("no block is flagged unrecognised, and every header and cell string is in its table's plain text", () => {
    let tables = 0;
    for (const file of files) {
      const blocks = (JSON.parse(readFileSync(file, "utf8")) as { blocks: Array<{ type: string; content: unknown; props?: unknown }> }).blocks;
      for (const [i, b] of blocks.entries()) {
        const stored: StoredBlock = { id: `${i}`, type: b.type, content: b.content, props: b.props ?? {} };
        expect(inspectBlock(stored).unrecognised, `${file} block ${i} (${b.type})`).toBe(false);
        if (b.type !== "table") continue;
        tables++;
        const plain = blockPlainText(stored);
        for (const s of tableStrings(b.content)) expect(plain, `${file} block ${i}: ${s}`).toContain(readable(s));
      }
    }
    // All of them stand in templates that are not published.
    if (files.some((file) => file.includes("/consulting/"))) expect(tables).toBe(28);
  });
});
