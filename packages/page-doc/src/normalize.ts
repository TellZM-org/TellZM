import { canonicalBlockType, ISLAND_BLOCK_TYPES, nodeNameFor, TEXT_BLOCK_TYPES } from "./block-kinds.js";
import { deepEqual } from "./equal.js";
import { isSafeHref } from "./href.js";
import { fitInline, fitToSchema, reportUnknownAttrs, schemaAccepts, textBelow } from "./fit-schema.js";
import { parseInlineMarkdown } from "./markdown-inline.js";
import type { BackslashMode } from "./markdown-inline.js";
import { pushAll } from "./read-util.js";
import { DEFAULT_CODE_LANGUAGE, PROP_ATTRS, rowNode, storedForm } from "./stored-form.js";
import type { CanonicalBlock, DocNode, StoredBlock } from "./types.js";
import { fillerBudget, fillingAsOneBlock, repairTable, repairTables, sharingFillers, takesFillers } from "./table-repair.js";

/**
 * Legacy → canonical.
 *
 * A text block (paragraph, heading, list, quote, callout, code, divider,
 * toggle, columns, table, image, equation) is stored as `content` = the one
 * top-level document node and `props` = the attributes that are not part of
 * the node's own shape (heading level, code language, callout icon and colour,
 * image url/alt/width). An island keeps `content` and `props` exactly as they
 * were. `normalizeBlock` accepts every shape that has ever been stored and is
 * idempotent: a canonical block comes back equal.
 */

type Rec = Record<string, unknown>;

const DEFAULT_ICON = "💡";
const DEFAULT_COLOR = "blue";
const DEFAULT_LANGUAGE = DEFAULT_CODE_LANGUAGE;
const DEFAULT_HEADING_LEVEL = 2;

/** Attributes the editor owns; never part of a stored node. */
const EDITOR_ATTRS = ["blockId", "dir"] as const;

/** Nodes that hold inline content (text, hard breaks, mentions). */
const INLINE_CONTAINERS: ReadonlySet<string> = new Set(["paragraph", "heading", "toggleSummary", "codeBlock"]);

/** Document node names that are blocks, used to tell a block from an inline run. */
const BLOCK_NODES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "codeBlock",
  "horizontalRule",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
  "callout",
  "toggle",
  "toggleSummary",
  "toggleBody",
  "columnList",
  "column",
  "image",
  "equation",
  "island",
]);

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDocNode(value: unknown): value is DocNode {
  return isRec(value) && typeof value.type === "string";
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function omit(obj: Rec, keys: readonly string[]): Rec {
  const out: Rec = {};
  for (const key of Object.keys(obj)) if (!keys.includes(key)) out[key] = obj[key];
  return out;
}

// ─── What the normaliser did not recognise ───────────────────────────────────
//
// Nothing stored is ever emptied. Content that matches no known shape becomes
// literal text holding its JSON, and the block is reported as `unrecognised`,
// as is an object that carried keys nothing here reads. The report is a module
// variable set for the duration of one synchronous `inspectBlock` call.

let report: { unrecognised: boolean; schema: boolean; styles: Set<string> } | null = null;

function flag(): void {
  if (report) report.unrecognised = true;
}

/**
 * The style names BlockNote's default schema has (`bold`, `italic`, `underline`, `strike`, `code`, `textColor`,
 * `backgroundColor`). A report names a style key only when it is one of these, never a stored key it does not know
 * (that could be anything a writer put there): such a key is named "(other)".
 */
const KNOWN_STYLE_KEYS: ReadonlySet<string> = new Set(["bold", "italic", "underline", "strike", "code", "textColor", "backgroundColor"]);

/** A style the document has no mark for: reported, and its name kept for the report (`inspectBlock`'s `unmarkedStyles`). */
function flagStyle(key: string): void {
  flag();
  if (report) report.styles.add(KNOWN_STYLE_KEYS.has(key) ? key : "(other)");
}

/**
 * Where the block being normalised comes from (phase 9 fix round 1):
 *  - "stored" (the default): a row as an older writer stored it, read or
 *    converted. Its text is read so that what `main` shows stays: a list row's
 *    string or `{text}` is one item per line (`ListBlock.parseItems`: empty
 *    lines dropped, no checked state), and a backslash is an ordinary
 *    character everywhere `main` shows the text as typed — every type but a
 *    top-level paragraph, whose text `main` reads as Markdown.
 *  - "input": content a caller sends now (assistant tools, a REST write). Its
 *    Markdown keeps the escape rules (R-B6) and a list `{text}` is one item.
 * A canonical block holds no Markdown strings, so it reads the same either way.
 */
export type BlockSource = "stored" | "input";

let source: BlockSource = "stored";

/** Whether backslashes in the Markdown strings read now are literal (see `BlockSource`). */
let literalBackslash = false;

function md(text: string): DocNode[] {
  // A stored top-level paragraph: `main` reads it as CommonMark, which escapes any ASCII punctuation (fix round 2, N2).
  const backslash: BackslashMode = literalBackslash ? "literal" : source === "stored" ? "commonmark" : "escape";
  return parseInlineMarkdown(text, { backslash });
}

/**
 * True while a block is normalised for storage (fitted to the schema), false on
 * the readers' path, which must see what was stored and publish no more than it
 * did before (`normalizeForReading`, `inspectForReading`).
 */
let fitting = false;

/** Something the page schema does not have was dropped or replaced (see `fit-schema.ts`). */
function flagSchema(): void {
  if (report) report.schema = true;
}

/** Text for a finite number or boolean, the text itself for a string, else undefined. */
function scalarText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return undefined;
}

/** null, undefined, "", [] and an object whose values are all null or undefined. */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isRec(value)) return Object.values(value).every((v) => v === null || v === undefined);
  return false;
}

/** Flags an object that carries a non-null key the reader did not consume. */
function extras(obj: Rec, consumed: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!consumed.includes(key) && obj[key] !== null && obj[key] !== undefined) {
      flag();
      return;
    }
  }
}

/**
 * Flags values that compete for one output slot: the first non-empty one wins,
 * so any other non-empty value that differs from it never reaches the output.
 */
function conflict(...values: unknown[]): void {
  const present = values.filter((v) => v !== null && v !== undefined && v !== "");
  if (present.some((v) => JSON.stringify(v) !== JSON.stringify(present[0]))) flag();
}

/** The JSON of unrecognised content, flagged. */
function jsonText(content: unknown): string {
  flag();
  return JSON.stringify(content) ?? String(content);
}

function literalText(content: unknown): DocNode[] {
  return [{ type: "text", text: jsonText(content) }];
}

// ─── Inline content ──────────────────────────────────────────────────────────

type Mark = NonNullable<DocNode["marks"]>[number];

/** The `styles` keys that have a document mark of the same name. */
const MARKED_STYLES = ["bold", "italic", "strike", "code"] as const;

/**
 * BlockNote-style `styles` (the shape the Markdown/HTML export reads) as document marks: `bold`, `italic`,
 * `strike` and `code`, in the order the schema keeps them. A style the document has no mark for (`underline`,
 * `textColor`, `backgroundColor`, anything else) is reported, and named (`flagStyle`); the marks it does have are
 * still kept. A code mark excludes the others: with code set, code alone is kept and the others are reported.
 * The same rule for a paragraph's runs and a table cell's.
 */
function marksFromStyles(styles: Rec): Mark[] {
  const marks: Mark[] = [];
  for (const key of Object.keys(styles)) {
    if (!(MARKED_STYLES as readonly string[]).includes(key) && styles[key]) flagStyle(key);
  }
  if (styles.code) {
    if (styles.bold || styles.italic || styles.strike) flag();
    return [{ type: "code" }];
  }
  if (styles.bold) marks.push({ type: "bold" });
  if (styles.italic) marks.push({ type: "italic" });
  if (styles.strike) marks.push({ type: "strike" });
  return marks;
}

function withMark(nodes: DocNode[], mark: Mark): DocNode[] {
  return nodes.map((n) => (n.type === "text" ? { ...n, marks: [mark, ...(n.marks ?? [])] } : n));
}

// ─── Media nodes of the paragraph editor ─────────────────────────────────────
//
// Today's paragraph editor stores uploaded files as `media` block atoms
// (attrs `src`, `alt`, `mimeType`, `filename`) inside a block's Tiptap doc.
// The page schema has no such node; for storage each one becomes a text run
// naming the file, linked to it when `src` is a safe link target. A recognised
// shape: nothing is reported, and the reference to the file is never dropped.

function isMedia(value: unknown): boolean {
  return fitting && isDocNode(value) && value.type === "media";
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function lastPathSegment(src: string | undefined): string | undefined {
  if (src === undefined) return undefined;
  const path = src.split(/[?#]/)[0] ?? "";
  return nonEmpty(path.split("/").filter((part) => part !== "").pop());
}

function mediaRun(node: unknown): DocNode {
  const attrs = isRec(node) && isRec(node.attrs) ? node.attrs : {};
  const src = nonEmpty(attrs.src);
  const text = nonEmpty(attrs.filename) ?? nonEmpty(attrs.alt) ?? lastPathSegment(src) ?? "file";
  const run: DocNode = { type: "text", text };
  if (src !== undefined && isSafeHref(src)) run.marks = [{ type: "link", attrs: { href: src } }];
  return run;
}

/** A node that is flattened as a block of its own (joined to its neighbours by a hard break). */
function isBlockLike(value: unknown): value is DocNode {
  return (isDocNode(value) && BLOCK_NODES.has(value.type)) || isMedia(value);
}

/** One element of inline content: a string, a scalar, a run, an inline node. */
function cleanInlineItem(item: unknown): DocNode[] {
  if (isMedia(item)) return [mediaRun(item)];
  if (typeof item === "string") return item === "" ? [] : md(item);
  const scalar = scalarText(item);
  if (scalar !== undefined) return [{ type: "text", text: scalar }];
  if (item === null || item === undefined) return [];
  if (!isRec(item)) return literalText(item);

  if (item.type === "link" && typeof item.href === "string") {
    // `content` wins; `text` is read only when there is no `content`.
    const readsContent = item.content !== undefined;
    const text = scalarText(item.text);
    extras(item, readsContent ? ["type", "href", "content"] : text !== undefined || isEmptyValue(item.text) ? ["type", "href", "text"] : ["type", "href"]);
    const inner = readsContent ? cleanInline(item.content) : cleanInline(text ?? []);
    return withMark(inner, { type: "link", attrs: { href: item.href } });
  }

  if ((item.type === "text" || item.type === undefined) && scalarText(item.text) !== undefined) {
    // `styles` wins over `marks`; only the one that is read counts as consumed.
    const readsStyles = isRec(item.styles);
    const readsMarks = !readsStyles && Array.isArray(item.marks);
    extras(item, ["type", "text", ...(readsStyles ? ["styles"] : []), ...(readsMarks ? ["marks"] : [])]);
    const value = scalarText(item.text) as string;
    if (value === "") return [];
    let marks: Mark[] = [];
    if (isRec(item.styles)) {
      marks = marksFromStyles(item.styles);
    } else if (Array.isArray(item.marks)) {
      const valid = item.marks.filter((m): m is Mark => isRec(m) && typeof m.type === "string");
      if (valid.length !== item.marks.length) flag();
      marks = clone(valid);
    }
    const node: DocNode = { type: "text", text: value };
    if (marks.length > 0) node.marks = marks;
    return [node];
  }

  if (isDocNode(item) && item.type !== "text") return [clone(item)];
  return isEmptyValue(item) ? [] : literalText(item);
}

/** Inline nodes for a value that should hold inline content: an array of runs, or a single one. */
function cleanInline(content: unknown): DocNode[] {
  if (Array.isArray(content)) return content.flatMap(cleanInlineItem);
  return cleanInlineItem(content);
}

/** Inline nodes of the runs in `nodes`, with the blocks among them flattened and joined by hard breaks. */
function flattenBlocks(nodes: unknown[]): DocNode[] {
  const parts: DocNode[][] = [];
  let run: unknown[] = [];
  const closeRun = () => {
    if (run.length > 0) parts.push(cleanInline(run));
    run = [];
  };
  for (const child of nodes) {
    if (isBlockLike(child)) {
      closeRun();
      parts.push(flattenBlock(child));
    } else {
      run.push(child);
    }
  }
  closeRun();
  const out: DocNode[] = [];
  parts.forEach((part, index) => {
    if (index > 0) out.push({ type: "hardBreak" });
    pushAll(out, part);
  });
  return out;
}

function flattenBlock(node: DocNode): DocNode[] {
  if (isMedia(node)) return [mediaRun(node)];
  if (INLINE_CONTAINERS.has(node.type)) return cleanInline(node.content);
  if (node.type === "equation") {
    const expression = scalarText(node.attrs?.expression);
    return expression ? [{ type: "text", text: expression }] : [];
  }
  // These carry data that has no place in running text: keep it as literal JSON.
  if (node.type === "island" || node.type === "image") return literalText(node);
  if (Array.isArray(node.content)) return flattenBlocks(node.content);
  return node.content === undefined ? [] : cleanInline(node.content);
}

/** The inline document nodes for any stored text value. */
function inlineFrom(content: unknown): DocNode[] {
  if (typeof content === "string") return md(content);
  const scalar = scalarText(content);
  if (scalar !== undefined) return [{ type: "text", text: scalar }];
  if (content === null || content === undefined) return [];
  if (Array.isArray(content)) {
    return content.some(isBlockLike) ? flattenBlocks(content) : cleanInline(content);
  }
  if (!isRec(content)) return literalText(content);
  if (isDocNode(content)) {
    if (isBlockLike(content)) return flattenBlock(content);
    return cleanInline([content]);
  }
  const text = scalarText(content.text);
  if (text !== undefined) {
    extras(content, ["text"]);
    return md(text);
  }
  if (Array.isArray(content.content)) {
    extras(content, ["content"]);
    return inlineFrom(content.content);
  }
  return isEmptyValue(content) ? [] : literalText(content);
}

/**
 * The plain characters of a stored value, line breaks as "\n" (code, equations),
 * or undefined when the value is not a shape that holds text.
 */
function plainTextOf(content: unknown): string | undefined {
  const scalar = scalarText(content);
  if (scalar !== undefined) return scalar;
  if (content === null || content === undefined) return "";
  if (Array.isArray(content)) {
    const parts = content.map(plainTextOf);
    return parts.some((p) => p === undefined) ? undefined : parts.join("");
  }
  if (!isRec(content)) return undefined;
  const text = scalarText(content.text);
  if (text !== undefined) {
    if (!isDocNode(content)) extras(content, ["text"]);
    return text;
  }
  if (content.type === "hardBreak") return "\n";
  if (Array.isArray(content.content)) {
    if (!isDocNode(content)) extras(content, ["content"]);
    const isBlocks = content.content.some((c) => isDocNode(c) && BLOCK_NODES.has(c.type));
    const parts = content.content.map(plainTextOf);
    if (parts.some((p) => p === undefined)) return undefined;
    return isBlocks ? parts.join("\n") : parts.join("");
  }
  return isEmptyValue(content) ? "" : undefined;
}

/** Plain text of a value that must be text; unrecognised content becomes its JSON, flagged. */
function textOrJson(content: unknown): string {
  return plainTextOf(content) ?? jsonText(content);
}

function paragraph(inline: DocNode[]): DocNode {
  return inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" };
}

// ─── Nodes already in document form ──────────────────────────────────────────

/** A document node with empty text dropped and attribute-less nodes without an `attrs` key. */
function cleanNode(node: DocNode): DocNode {
  // A text run where a block was expected (under a node the schema may not know): kept, for the fitter to place.
  if (fitting && node.type === "text") return clone(node) as DocNode;
  const out: DocNode = { type: node.type };
  if (isRec(node.attrs) && Object.keys(node.attrs).length > 0) out.attrs = clone(node.attrs);
  if (INLINE_CONTAINERS.has(node.type)) {
    const inline = cleanInline(node.content);
    if (inline.length > 0) out.content = inline;
    return out;
  }
  if (Array.isArray(node.content)) {
    if (node.content.some((c) => c !== null && c !== undefined && !isDocNode(c))) flag();
    const children = node.content.filter(isDocNode).map(cleanNode);
    if (children.length > 0) out.content = children;
  }
  // A table with rows of different lengths or spans past its edge is read as an even table (no text dropped).
  return out.type === "table" ? repairTable(out) : out;
}

function withAttrs(node: DocNode, attrs: Rec): DocNode {
  const { attrs: _discarded, ...rest } = node;
  return Object.keys(attrs).length > 0 ? { ...rest, attrs } : rest;
}

// ─── Builders: one full document node per text block type ────────────────────

function clampLevel(raw: unknown): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_HEADING_LEVEL;
  return Math.min(4, Math.max(1, Math.trunc(n)));
}

function nodeAttrs(content: unknown, nodeName: string): Rec {
  return isDocNode(content) && content.type === nodeName && isRec(content.attrs) ? content.attrs : {};
}

function isNode(content: unknown, nodeName: string): content is DocNode {
  return isDocNode(content) && content.type === nodeName;
}

type ListItem =
  | { kind: "node"; node: DocNode }
  | { kind: "text"; text: string; checked: boolean }
  | { kind: "inline"; inline: DocNode[] };

/**
 * `checked` is read as a boolean. On a bullet or numbered list it has no place and is dropped
 * knowingly: legacy list rows share one `{text, checked}` shape for all three list types.
 * Any other value for it is not read.
 */
function checkedKey(rec: Rec): string[] {
  return typeof rec.checked === "boolean" ? ["checked"] : [];
}

const LIST_NODES: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);

function textItem(text: string, checked = false): ListItem {
  return { kind: "text", text, checked };
}

/** `main`'s `ListBlock.parseItems` for a stored string: one unchecked item per line, empty lines dropped. */
function itemPerLine(text: string): ListItem[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => textItem(line));
}

function listItems(content: unknown, itemName: string): ListItem[] {
  // A stored string or {text} is one item per line, as `main` shows it (fix round 1 of phase 9, C1); a
  // caller's is one item, its line breaks kept as hard breaks, and a {text, checked} keeps its state.
  let items: ListItem[];
  const scalar = scalarText(content);
  if (typeof content === "string" && source === "stored") {
    items = itemPerLine(content);
  } else if (scalar !== undefined) {
    items = [textItem(scalar)];
  } else if (Array.isArray(content)) {
    items = toItems(content, itemName);
  } else if (isDocNode(content)) {
    items = LIST_NODES.has(content.type) && Array.isArray(content.content) ? toItems(content.content, itemName) : [{ kind: "inline", inline: inlineFrom(content) }];
  } else if (isRec(content) && scalarText(content.text) !== undefined) {
    extras(content, ["text", ...checkedKey(content)]);
    items =
      source === "stored" && typeof content.text === "string"
        ? itemPerLine(content.text)
        : [textItem(scalarText(content.text) as string, content.checked === true)];
  } else if (isEmptyValue(content)) {
    items = [];
  } else {
    items = [textItem(jsonText(content))];
  }
  return items.length > 0 ? items : [textItem("")];
}

function toItems(entries: unknown[], itemName: string): ListItem[] {
  const out: ListItem[] = [];
  for (const entry of entries) {
    const scalar = scalarText(entry);
    if (scalar !== undefined) {
      out.push(textItem(scalar));
    } else if (entry === null || entry === undefined) {
      continue;
    } else if (isDocNode(entry) && (entry.type === "listItem" || entry.type === "taskItem")) {
      if (entry.type === itemName) out.push({ kind: "node", node: cleanNode(entry) });
      else out.push(textItem(textOrJson(entry), Boolean(entry.attrs?.checked)));
    } else if (isDocNode(entry)) {
      out.push({ kind: "inline", inline: inlineFrom(entry) });
    } else if (isStyledRun(entry)) {
      // `{text, styles}` or `{text, marks}`: one item, a run as a paragraph reads it (its text as typed, its marks kept).
      out.push({ kind: "inline", inline: cleanInlineItem(entry) });
    } else if (isRec(entry) && scalarText(entry.text) !== undefined) {
      extras(entry, ["text", ...checkedKey(entry)]);
      out.push(textItem(scalarText(entry.text) as string, entry.checked === true));
    } else if (isEmptyValue(entry)) {
      out.push(textItem(""));
    } else {
      out.push(textItem(jsonText(entry)));
    }
  }
  return out;
}

function buildList(type: string, content: unknown): DocNode {
  const listName = nodeNameFor(type);
  const itemName = type === "checkListItem" ? "taskItem" : "listItem";
  const children = listItems(content, itemName).map((item): DocNode => {
    if (item.kind === "node") return item.node;
    const body = [paragraph(item.kind === "inline" ? item.inline : md(item.text))];
    const checked = item.kind === "text" && item.checked;
    return itemName === "taskItem" ? { type: "taskItem", attrs: { checked }, content: body } : { type: "listItem", content: body };
  });
  const attrs = isNode(content, listName) && isRec(content.attrs) && Object.keys(content.attrs).length > 0 ? { attrs: clone(content.attrs) } : {};
  return { type: listName, ...attrs, content: children };
}

/**
 * A `{text}` run that carries a run's formatting without a `type`: `{text, styles}` or `{text, marks}`. As an
 * element of inline content a paragraph reads it as a run (`cleanInlineItem`); a list entry and a table cell do too.
 */
function isStyledRun(value: unknown): value is Rec {
  return isRec(value) && value.type === undefined && scalarText(value.text) !== undefined && (isRec(value.styles) || Array.isArray(value.marks));
}

/**
 * Whether a table cell holds inline runs (BlockNote's `[{type: "text", text, styles}]`, a run with `marks`, a link
 * run), alone or among strings, at any depth of its arrays. Such a cell is read as inline content, the way a
 * paragraph reads its runs: a run's text as typed and its formatting as marks, a string as Markdown. Any other cell
 * (a string, `{text}`, arrays of those) is read as one text, as before.
 */
function holdsRun(cell: unknown): boolean {
  if (Array.isArray(cell)) return cell.some(holdsRun);
  return isDocNode(cell) ? cell.type === "text" || cell.type === "link" : isStyledRun(cell);
}

/** The elements of a cell's arrays, in order (an array inside a cell array is read as its elements). */
function cellItems(cell: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(cell)) for (const item of cell) cellItems(item, out);
  else out.push(cell);
  return out;
}

/** One table cell: its text (read as Markdown when the cell is built), or the inline nodes of a cell that holds runs. */
type Cell = string | DocNode[];

function tableCell(cell: unknown): Cell {
  return holdsRun(cell) ? cellItems(cell).flatMap(cleanInlineItem) : cellText(cell);
}

/** Text of one table cell. */
function cellText(cell: unknown): string {
  const scalar = scalarText(cell);
  if (scalar !== undefined) return scalar;
  if (cell === null || cell === undefined) return "";
  if (Array.isArray(cell)) return cell.map(cellText).join("");
  if (isRec(cell) && scalarText(cell.text) !== undefined) {
    extras(cell, ["text"]);
    return scalarText(cell.text) as string;
  }
  return isEmptyValue(cell) ? "" : jsonText(cell);
}

function tableRow(row: unknown): Cell[] {
  if (Array.isArray(row)) return row.map(tableCell);
  if (isRec(row) && Array.isArray(row.cells)) {
    extras(row, ["cells"]);
    return row.cells.map(tableCell);
  }
  if (row === null || row === undefined) return [""];
  return [tableCell(row)];
}

function tableRows(content: unknown): Cell[][] {
  const fallback = [
    ["Column 1", "Column 2"],
    ["", ""],
  ];
  const scalar = scalarText(content);
  if (scalar !== undefined) return [[scalar]];
  if (isEmptyValue(content)) return fallback;
  if (isRec(content)) {
    // `{headers, rows}` (the gallery templates' tables): `headers`, when it is an array, is row 0 and the
    // header row; the stored rows are body rows. An empty `headers` adds no row (phase 8 fix round 1, I1).
    const rawHeaders = content.headers;
    const headerRows = Array.isArray(rawHeaders) && rawHeaders.length > 0 ? [rawHeaders] : [];
    const headersKey = Array.isArray(rawHeaders) ? ["headers"] : [];
    const rawRows = content.rows;
    const bodyRows = Array.isArray(rawRows) ? rawRows : [];
    if (headerRows.length + bodyRows.length > 0 && (bodyRows.length > 0 || isEmptyValue(rawRows))) {
      // `text` is not read next to `rows`, so it is reported.
      extras(content, ["rows", ...headersKey]);
      const rows = [...headerRows, ...bodyRows].map(tableRow);
      // The widest row by a loop (a spread of many rows overflows the stack), and short rows filled with
      // empty texts only within the table repair's filler limits (the table's and the budget's); past
      // them they stay short, as the repair leaves them (spec 079 T097 fix rounds 3 and 5).
      let width = 1;
      let cells = 0;
      for (const r of rows) {
        width = Math.max(width, r.length);
        cells += r.length;
      }
      let fillers = 0;
      for (const r of rows) fillers += width - r.length;
      if (!takesFillers({ cells, rows: rows.length, fillers })) return rows;
      return rows.map((r) => (r.length === width ? r : r.concat(Array<string>(width - r.length).fill(""))));
    }
    const text = scalarText(content.text);
    if (text !== undefined) {
      // An empty `rows` (and an empty `headers`) is consumed (nothing in it); anything else next to `text` is not read.
      extras(content, isEmptyValue(rawRows) ? ["text", "rows", ...headersKey] : ["text", ...headersKey]);
      return [[text]];
    }
    if (Array.isArray(rawRows)) {
      extras(content, ["rows", ...headersKey]);
      return fallback;
    }
  }
  return [[jsonText(content)]];
}

function buildTable(content: unknown): DocNode {
  if (isNode(content, "table")) return cleanNode(content);
  const rows = tableRows(content);
  return {
    type: "table",
    content: rows.map((row, rowIndex) => ({
      type: "tableRow",
      content: row.map((cell) => ({
        type: rowIndex === 0 ? "tableHeader" : "tableCell",
        content: [paragraph(typeof cell === "string" ? md(cell) : cell)],
      })),
    })),
  };
}

/** A nested block (inside a toggle or a column) as a document node. `main` shows a stored one's text as typed. */
function buildNested(sub: unknown): DocNode {
  const previous = literalBackslash;
  literalBackslash = source === "stored";
  try {
    return buildNestedNow(sub);
  } finally {
    literalBackslash = previous;
  }
}

function buildNestedNow(sub: unknown): DocNode {
  if (typeof sub === "string") return paragraph(md(sub));
  const scalar = scalarText(sub);
  if (scalar !== undefined) return paragraph([{ type: "text", text: scalar }]);
  if (sub === null || sub === undefined) return { type: "paragraph" };
  if (!isRec(sub)) return paragraph(literalText(sub));
  if (sub.type === "island" && isRec(sub.attrs) && isDocNode(sub)) return sub;
  const type = canonicalBlockType(typeof sub.type === "string" ? sub.type : "paragraph");
  const propsValue = sub["props"];
  const props = isRec(propsValue) ? propsValue : {};
  // A nested item is not a row: `id` and `direction` have nowhere to go and are dropped knowingly.
  const readsType = sub.type === undefined || typeof sub.type === "string";
  const consumed = ["id", "direction", ...(readsType ? ["type"] : []), ...(isRec(propsValue) ? ["props"] : [])];
  if (!TEXT_BLOCK_TYPES.has(type)) {
    extras(sub, [...consumed, "content"]);
    return {
      type: "island",
      attrs: { blockType: type, content: sub.content === undefined ? null : sub.content, props },
    };
  }
  const hasContent = sub.content !== undefined;
  extras(sub, [...consumed, hasContent ? "content" : "text"]);
  // A nested node keeps only the props that become attributes; any other prop would be lost.
  extras(props, NESTED_PROPS[type] ?? []);
  return buildTextNode(type, hasContent ? sub.content : sub.text, props);
}

/** The props of a nested block that become node attributes. */
const NESTED_PROPS: Readonly<Record<string, readonly string[]>> = {
  heading: ["level"],
  codeBlock: ["language"],
  callout: ["icon", "emoji", "color"],
  image: ["url", "alt", "width"],
  equation: ["expression"],
};

function toBlockList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === null || value === undefined ? [] : [value];
}

function buildToggle(content: unknown): DocNode {
  if (isNode(content, "toggle")) return cleanNode(content);
  let summary: DocNode[] = [];
  let blocks: unknown[] = [];
  const scalar = scalarText(content);
  if (scalar !== undefined) {
    summary = md(scalar);
  } else if (Array.isArray(content)) {
    blocks = content;
  } else if (isRec(content) && (content.text !== undefined || content.blocks !== undefined)) {
    extras(content, ["text", "blocks"]);
    const text = scalarText(content.text);
    summary = text === undefined ? (isEmptyValue(content.text) ? [] : literalText(content.text)) : md(text);
    blocks = toBlockList(content.blocks);
  } else if (!isEmptyValue(content)) {
    summary = literalText(content);
  }
  const children = blocks.map(buildNested);
  return {
    type: "toggle",
    content: [
      summary.length > 0 ? { type: "toggleSummary", content: summary } : { type: "toggleSummary" },
      children.length > 0 ? { type: "toggleBody", content: children } : { type: "toggleBody" },
    ],
  };
}

function buildColumn(col: unknown): DocNode {
  const emptyColumn: DocNode = { type: "column", content: [{ type: "paragraph" }] };
  if (typeof col === "string" || scalarText(col) !== undefined) return { type: "column", content: [buildNested(col)] };
  if (col === null || col === undefined) return emptyColumn;
  if (isRec(col) && col.blocks !== undefined && col.blocks !== null) {
    extras(col, ["blocks"]);
    const blocks = toBlockList(col.blocks).map(buildNested);
    return blocks.length > 0 ? { type: "column", content: blocks } : { type: "column" };
  }
  if (isRec(col) && scalarText(col.text) !== undefined) {
    extras(col, ["text"]);
    return { type: "column", content: [paragraph(md(scalarText(col.text) as string))] };
  }
  if (isRec(col) && isEmptyValue(col)) return emptyColumn;
  return { type: "column", content: [paragraph(literalText(col))] };
}

function buildColumnList(content: unknown): DocNode {
  if (isNode(content, "columnList")) return cleanNode(content);
  const emptyColumn = (): DocNode => ({ type: "column", content: [{ type: "paragraph" }] });
  const defaults = (): DocNode => ({ type: "columnList", content: [emptyColumn(), emptyColumn()] });
  if (isEmptyValue(content)) return defaults();
  if (isRec(content) && Array.isArray(content.columns)) {
    extras(content, ["columns"]);
    return content.columns.length === 0 ? defaults() : { type: "columnList", content: content.columns.map(buildColumn) };
  }
  if (isRec(content) && Object.hasOwn(content, "columns") && isEmptyValue(content.columns)) {
    extras(content, ["columns"]);
    return defaults();
  }
  // Not a shape columns were ever stored in: keep it visible in the first column.
  return { type: "columnList", content: [{ type: "column", content: [paragraph(literalText(content))] }, emptyColumn()] };
}

function buildCode(content: unknown, props: Rec): DocNode {
  const attrs = nodeAttrs(content, "codeBlock");
  // Code keeps only its characters (a hard break is a line break). What the schema does not have is
  // replaced by its text and reported, as in any other inline content.
  const codeChildren = (children: unknown): unknown =>
    Array.isArray(children)
      ? fitInline(children.map((c) => (isNode(c, "hardBreak") ? { type: "text", text: "\n" } : c)), "codeBlock", flagSchema)
      : children;
  const text = isNode(content, "codeBlock") ? (plainTextOf(codeChildren(content.content) ?? []) ?? jsonText(content.content)) : textOrJson(content);
  conflict(props.language, attrs.language);
  const language = props.language ?? attrs.language ?? DEFAULT_LANGUAGE;
  const node: DocNode = { type: "codeBlock", attrs: { ...omit(attrs, ["language"]), language } };
  if (text !== "") node.content = [{ type: "text", text }];
  return node;
}

function buildImage(content: unknown, props: Rec): DocNode {
  const attrs = nodeAttrs(content, "image");
  let fromContent: unknown;
  let alt: unknown;
  let rejected: string | undefined;
  const scalar = scalarText(content);
  if (scalar !== undefined) {
    fromContent = scalar;
  } else if (isRec(content) && !isDocNode(content) && (scalarText(content.url) !== undefined || scalarText(content.alt) !== undefined)) {
    // A key counts as read only when its value is text (or empty).
    const readable = (value: unknown) => scalarText(value) !== undefined || isEmptyValue(value);
    extras(content, [...(readable(content.url) ? ["url"] : []), ...(readable(content.alt) ? ["alt"] : [])]);
    fromContent = scalarText(content.url);
    alt = scalarText(content.alt);
  } else if (!isEmptyValue(content) && !isNode(content, "image")) {
    rejected = jsonText(content);
  }
  conflict(props.url, fromContent, attrs.url);
  conflict(props.alt, alt, attrs.alt);
  conflict(props.width, attrs.width);
  const baseAlt = props.alt ?? alt ?? attrs.alt ?? "";
  return {
    type: "image",
    attrs: {
      ...omit(attrs, ["url", "alt", "width"]),
      url: props.url ?? fromContent ?? attrs.url ?? "",
      alt: rejected === undefined ? baseAlt : [baseAlt, rejected].filter((x) => x !== "").join(" "),
      width: props.width ?? attrs.width ?? null,
    },
  };
}

function buildEquation(content: unknown, props: Rec): DocNode {
  const attrs = nodeAttrs(content, "equation");
  let fromContent: string | undefined;
  if (isNode(content, "equation")) {
    fromContent = undefined;
  } else if (isRec(content) && !isDocNode(content) && scalarText(content.text) === undefined && scalarText(content.expression) !== undefined) {
    extras(content, ["expression"]);
    fromContent = scalarText(content.expression);
  } else {
    fromContent = textOrJson(content);
  }
  conflict(fromContent, attrs.expression, props.expression);
  const expression = fromContent || attrs.expression || props.expression || "";
  return { type: "equation", attrs: { ...omit(attrs, ["expression"]), expression } };
}

/** A callout's paragraphs: a string or {text} splits on blank lines, one paragraph each. */
function calloutBody(content: unknown): DocNode[] {
  let source = scalarText(content);
  if (source === undefined && isRec(content) && !isDocNode(content) && scalarText(content.text) !== undefined) {
    extras(content, ["text"]);
    source = scalarText(content.text);
  }
  if (source === undefined) return [paragraph(inlineFrom(content))];
  return source.split("\n\n").map((part) => paragraph(md(part)));
}

/** The full document node (every attribute in place) for a text block type. */
function buildTextNode(type: string, content: unknown, props: Rec): DocNode {
  switch (type) {
    case "paragraph":
      return paragraph(inlineFrom(content));
    case "heading": {
      const attrs = nodeAttrs(content, "heading");
      if (props.level !== undefined && attrs.level !== undefined && clampLevel(props.level) !== clampLevel(attrs.level)) flag();
      const node: DocNode = {
        type: "heading",
        attrs: { ...omit(attrs, ["level"]), level: clampLevel(props.level ?? attrs.level) },
      };
      const inline = isNode(content, "heading") ? cleanInline(content.content) : inlineFrom(content);
      if (inline.length > 0) node.content = inline;
      return node;
    }
    case "bulletListItem":
    case "numberedListItem":
    case "checkListItem":
      return buildList(type, content);
    case "quote": {
      if (isNode(content, "blockquote")) return cleanNode(content);
      return { type: "blockquote", content: [paragraph(inlineFrom(content))] };
    }
    case "callout": {
      const attrs = nodeAttrs(content, "callout");
      conflict(props.icon, props.emoji, attrs.icon, attrs.emoji);
      conflict(props.color, attrs.color);
      const icon = props.icon ?? props.emoji ?? attrs.icon ?? attrs.emoji ?? DEFAULT_ICON;
      const color = props.color ?? attrs.color ?? DEFAULT_COLOR;
      const body = isNode(content, "callout") ? cleanNode(content).content : undefined;
      return {
        type: "callout",
        attrs: { ...omit(attrs, ["icon", "emoji", "color"]), icon, color },
        content: body ?? calloutBody(content),
      };
    }
    case "codeBlock":
      return buildCode(content, props);
    case "divider":
      // A rule holds no text: content on one cannot be kept, so it is reported.
      if (!isEmptyValue(content) && !isNode(content, "horizontalRule")) flag();
      return { type: "horizontalRule" };
    case "toggle":
      return buildToggle(content);
    case "columnList":
      return buildColumnList(content);
    case "table":
      return buildTable(content);
    case "image":
      return buildImage(content, props);
    case "equation":
      return buildEquation(content, props);
    default:
      return paragraph(inlineFrom(content));
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

function normalizeDirection(raw: unknown): "auto" | "ltr" | "rtl" {
  return raw === "ltr" || raw === "rtl" ? raw : "auto";
}

/** `props` of a block: the stored object, or an empty one when there is none. */
function propsOf(raw: unknown): Rec {
  return isRec(raw) ? raw : {};
}

/**
 * The canonical form of a stored block row, and whether anything in it was not
 * recognised: content that matched no known shape (kept as literal JSON text)
 * or object keys that nothing read. Islands (and types this code does not know)
 * keep `content` and `props` untouched, by reference, and are never reported.
 */
export function inspectBlock(raw: StoredBlock): Inspected {
  return inspectFrom(raw, "stored");
}

/** `inspectBlock` for content a caller sends now (see `BlockSource`): Markdown escapes kept, a list `{text}` one item. */
export function inspectInput(raw: StoredBlock): Inspected {
  return inspectFrom(raw, "input");
}

/**
 * What `inspectBlock` found. `unmarkedStyles`: the names of the run `styles` the document has no mark for (each also
 * makes the block `unrecognised`), sorted; a key that is not a BlockNote style name is named "(other)".
 */
export type Inspected = { block: CanonicalBlock; unrecognised: boolean; schemaOnly: boolean; unmarkedStyles: string[] };

function inspectFrom(raw: StoredBlock, from: BlockSource): Inspected {
  const state = { unrecognised: false, schema: false, styles: new Set<string>() };
  const previous = report;
  report = state;
  try {
    const block = normalizeText(raw, true, from);
    return {
      block,
      unrecognised: state.unrecognised || state.schema,
      schemaOnly: state.schema && !state.unrecognised,
      unmarkedStyles: [...state.styles].sort(),
    };
  } finally {
    report = previous;
  }
}

/**
 * `inspectBlock` on the readers' path: nothing fitted to the schema, and
 * `unrecognised` only for content kept as literal JSON or keys nothing reads.
 * The public read uses this: it reduces the raw row first and publishes no
 * more than it did before content was fitted (a node the schema does not have
 * stays, for the public allow-list to drop with everything under it).
 */
export function inspectForReading(raw: StoredBlock): { block: CanonicalBlock; unrecognised: boolean } {
  const state = { unrecognised: false, schema: false, styles: new Set<string>() };
  const previous = report;
  report = state;
  try {
    return { block: normalizeText(raw, false, "stored"), unrecognised: state.unrecognised };
  } finally {
    report = previous;
  }
}

/**
 * The canonical form as the readers (`read.ts`) see it: the same as
 * `normalizeBlock` except that nothing is fitted to the schema, so a reader
 * still finds what an older writer stored (a `pageMention` node, a mention's
 * `entityType`/`entityId`) and can tell when writing a block back would lose
 * it. Never stored: storage goes through `normalizeBlock`.
 */
export function normalizeForReading(raw: StoredBlock): CanonicalBlock {
  const previous = report;
  report = null;
  try {
    return normalizeText(raw, false, "stored");
  } finally {
    report = previous;
  }
}

/** The canonical form of a stored block row. Idempotent. See `inspectBlock`. */
export function normalizeBlock(raw: StoredBlock): CanonicalBlock {
  return inspectFrom(raw, "stored").block;
}

/** The canonical form of a block a caller sends now (see `BlockSource`). Idempotent. */
export function normalizeInput(raw: StoredBlock): CanonicalBlock {
  return inspectFrom(raw, "input").block;
}

function normalizeText(raw: StoredBlock, fit: boolean, from: BlockSource): CanonicalBlock {
  const previous = { fitting, source, literalBackslash };
  fitting = fit;
  source = from;
  // `main` reads a top-level paragraph's text as Markdown (escapes included) and shows every other text as typed.
  literalBackslash = from === "stored" && canonicalBlockType(raw.type) !== "paragraph";
  try {
    // One block: its tables are filled all or not at all (`fillingAsOneBlock`). A second run reads the same row, so
    // it reports the same.
    return fillingAsOneBlock(() => normalizeTextNow(raw, fit));
  } finally {
    fitting = previous.fitting;
    source = previous.source;
    literalBackslash = previous.literalBackslash;
  }
}

function normalizeTextNow(raw: StoredBlock, fit: boolean): CanonicalBlock {
  const type = canonicalBlockType(raw.type);
  const direction = normalizeDirection(raw.direction);
  const storedProps = propsOf(raw.props);

  if (!TEXT_BLOCK_TYPES.has(type) || ISLAND_BLOCK_TYPES.has(type)) {
    return { id: raw.id, type, content: raw.content, props: storedProps, direction };
  }

  if (!fit) return { id: raw.id, type, ...contentAndProps(type, buildTextNode(type, raw.content, storedProps), storedProps), direction };

  // A builder may rebuild the top node without its attributes: one the schema does not have is reported first.
  if (isNode(raw.content, nodeNameFor(type))) reportUnknownAttrs(raw.content, flagSchema);
  // A table is repaired again after fitting: the fitter may have emptied a row (spec 079 T097 fix round 1).
  const node = repairTables(fitToSchema(buildTextNode(type, raw.content, storedProps), flagSchema));
  let stored = written(type, node, storedProps);
  if (stored === null) {
    // Refused all the same: the block is rebuilt from its text alone, reported too.
    flagSchema();
    stored = written(type, fitToSchema(buildTextNode(type, { type: "text", text: textBelow(node) }, storedProps), flagSchema), storedProps);
  }
  if (stored === null) throw new Error(`normalizeBlock: a ${type} block of plain text has no stored form`);
  return { id: raw.id, type, content: stored.content, props: stored.props, direction };
}

/** A block's node as `content` and `props`: the lifted attributes (heading level, ...) become props. */
function contentAndProps(type: string, node: DocNode, storedProps: Rec): { content: DocNode; props: Rec } {
  const keys = PROP_ATTRS[type] ?? [];
  const attrs = node.attrs ?? {};

  const liftedProps: Rec = {};
  for (const key of keys) liftedProps[key] = attrs[key];

  let props: Rec = { ...storedProps };
  if (type === "callout") props = omit(props, ["emoji"]);
  if (type === "equation") props = omit(props, ["expression"]);
  props = { ...props, ...liftedProps };

  return { content: withAttrs(node, omit(attrs, [...keys, ...EDITOR_ATTRS])), props };
}

/**
 * The last step of fitting (Task 10 fix round 4): a fitted node written by the
 * conversion's own write form, `storedForm`, applied once. It is the same code
 * a projection of the live document runs (`nodeToBlock`), so the fitted row is
 * spelled exactly as a projection of it would spell it; nothing in this file or
 * in `fit-schema.ts` decides a spelling. Null when the schema does not accept
 * the node, or the conversion refuses it.
 */
function written(type: string, node: DocNode, storedProps: Rec): { content: DocNode; props: Rec } | null {
  if (!schemaAccepts(node)) return null;
  const { content, props } = contentAndProps(type, node, storedProps);
  try {
    return storedForm(type, rowNode(type, content, props));
  } catch {
    return null;
  }
}

/**
 * Whether a stored block already equals its own normalisation. Asked without
 * fillers: a block left short for want of budget is its own normal form (as is
 * the filled one), and asking never costs more than reading the block.
 */
export function isCanonical(raw: StoredBlock): boolean {
  const out = sharingFillers(fillerBudget(0), () => normalizeBlock(raw));
  return (
    raw.id === out.id &&
    raw.type === out.type &&
    raw.direction === out.direction &&
    deepEqual(raw.content, out.content) &&
    deepEqual(raw.props, out.props)
  );
}
