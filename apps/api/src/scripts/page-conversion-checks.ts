/**
 * The checks of the page conversion (spec 079 T051, research.md R-C1–R-C3), on
 * their own.
 *
 * The conversion rewrites stored blocks with the package's normaliser. A check
 * that read both sides with the package's readers would pass when the
 * normaliser dropped text on both sides, so nothing here imports
 * `@axon/page-doc` (a test pins that): the text a stored row holds is read by
 * an independent walk of the raw JSON, written from the shapes older writers
 * stored (data-model.md, research.md section B), and the canonical row is read
 * by a plain walk of its document node. A difference between the two is a
 * failure; the page is then left as it is. A reading that is wrong here can
 * only refuse a row, never let a loss through, because both sides must agree.
 *
 * Inline Markdown: a string an older writer stored as text is Markdown
 * (assistant tools write `{text: "**b**"}`). Its plain text is the string with
 * the markers the converter interprets removed (R-C2), by `stripInlineMarkdown`
 * below: the rules of the package's reader as its documentation states them
 * (bold, strike, italic with flanking, one or two backticks, safe links,
 * mention links, a line break per newline), implemented again here. Literal
 * text (a text node, code, an equation) is never read as Markdown.
 *
 * What `main` shows decides two things (phase 9 fix round 1), stated here on
 * their own from `main`'s components, not taken from the converter:
 *  - a backslash is an ordinary character in every stored text `main` shows
 *    as typed (headings, list items, quotes, callouts, table cells, toggle
 *    summaries, the blocks inside toggles and columns); only a top-level
 *    paragraph's text is Markdown there (`tiptap-markdown`, CommonMark), where
 *    a backslash before any ASCII punctuation escapes it (fix round 2, N2);
 *  - a list row's string or `{text}` is one item per line, empty lines
 *    dropped (`ListBlock.parseItems`).
 *
 * Formatting is compared with the text (phase 16 conversion fix): bold,
 * italic, strike and code, from a Markdown string's markers, a run's `styles`
 * (BlockNote's `{type: "text", text, styles}`) or its `marks`, against the
 * canonical node's marks. A conversion that kept the text and dropped its bold
 * fails the text check. A table cell that holds runs is read as inline content
 * (a run as typed, a string as Markdown); any other cell as one Markdown text.
 *
 * Nothing here returns or logs content: results are lengths, offsets and
 * names of checks.
 */

type Rec = Record<string, unknown>;

/** What a block's text reading holds. */
export type TextReading = {
  /** The characters a person reads, blocks and line breaks as "\n". */
  text: string;
  /** Link targets in order (also a file reference), each run once. */
  hrefs: string[];
  /** Mentioned ids in order. */
  mentions: string[];
  /** A Markdown string of the row had markers that were removed. */
  interpreted: boolean;
  /** A line of the row's Markdown text begins with a block marker (R-C3). */
  blockMarker: boolean;
  /** The row's stored text holds a backslash before a marker character that is kept as typed (C2). */
  keptBackslash: boolean;
  /** A stored top-level paragraph's Markdown escape hides a backslash, as main's Markdown does (fix round 2, N2). */
  hiddenBackslash: boolean;
  /** Per formatting mark, the characters that carry it (see `Formatting`). */
  formatting: Formatting;
};

/** The formatting a reading compares: the marks of the format that make text look different. Links are compared as `hrefs`. */
export const FORMAT_MARKS = ["bold", "italic", "strike", "code"] as const;
export type FormatMark = (typeof FORMAT_MARKS)[number];

/**
 * Per mark, the characters that carry it, in order, whitespace left out (a reading's line breaks and block
 * boundaries are not compared exactly, see `comparable`). A conversion that drops bold from a word changes the
 * bold characters; one that moves it to another word changes them too.
 */
export type Formatting = Record<FormatMark, string>;

function noFormatting(): Formatting {
  return { bold: "", italic: "", strike: "", code: "" };
}

function addFormatting(into: Formatting, text: string, marks: readonly FormatMark[]): void {
  if (marks.length === 0) return;
  const visible = text.replace(/\s+/g, "");
  if (visible === "") return;
  for (const mark of marks) into[mark] += visible;
}

// ─── The format, as stored (independent copy of the names) ──────────────────

const TEXT_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "callout",
  "codeBlock",
  "divider",
  "toggle",
  "columnList",
  "table",
  "image",
  "equation",
]);

const RENAMES: Readonly<Record<string, string>> = {
  bulletList: "bulletListItem",
  orderedList: "numberedListItem",
  numberedList: "numberedListItem",
  taskList: "checkListItem",
  blockquote: "quote",
  horizontalRule: "divider",
};

/** The type a stored `type` names once the six legacy names are renamed. */
export function storedTypeName(type: string): string {
  return Object.hasOwn(RENAMES, type) ? (RENAMES[type] as string) : type;
}

export function isTextType(type: string): boolean {
  return TEXT_TYPES.has(type);
}

/** The block type a document node stands for (an island: its `blockType`). */
const NODE_TO_TYPE: Readonly<Record<string, string>> = {
  paragraph: "paragraph",
  heading: "heading",
  bulletList: "bulletListItem",
  orderedList: "numberedListItem",
  taskList: "checkListItem",
  blockquote: "quote",
  callout: "callout",
  codeBlock: "codeBlock",
  horizontalRule: "divider",
  toggle: "toggle",
  columnList: "columnList",
  table: "table",
  image: "image",
  equation: "equation",
};

/** Document nodes that are blocks (a block inside inline content is separated from its neighbours). */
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
  "media",
]);

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNode(value: unknown): value is Rec & { type: string } {
  return isRec(value) && typeof value["type"] === "string";
}

function scalar(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return undefined;
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isRec(value)) return Object.values(value).every((v) => v === null || v === undefined);
  return false;
}

/** Structural JSON equality; key order ignored; a missing key equals `undefined`. Independent of the package's. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => sameJson(v, b[i]));
  }
  if (isRec(a) && isRec(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) if (!sameJson(a[key], b[key])) return false;
    return true;
  }
  return false;
}

// ─── Inline Markdown, stripped ───────────────────────────────────────────────

const SAFE_TARGET = /^(?:https?:\/\/|mailto:|tel:|\/(?!\\)|\.\/|\.\.\/|#)/i;
const LINK = /\[([^[\]]+)\]\(([^\s()]+)\)/y;
const MENTION = /\[@([^[\]\r\n]+)\]\(mention:(page|task|user):([A-Za-z0-9_-]{1,64})\)/y;
/** What a backslash escapes where it escapes at all — a stored top-level paragraph, read by main as CommonMark: every ASCII punctuation character. */
const ESCAPABLE = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
const BLOCK_MARKER = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}(?:\s|$)|>|```)/;

type Marks = { link: boolean; bold: boolean; italic: boolean; strike: boolean };
type Stripped = { text: string; hrefs: string[]; mentions: string[]; formatting: Formatting };

/** The formatting marks a Markdown run is under. */
function markList(marks: Marks): FormatMark[] {
  const out: FormatMark[] = [];
  if (marks.bold) out.push("bold");
  if (marks.italic) out.push("italic");
  if (marks.strike) out.push("strike");
  return out;
}

/** Text the reader keeps, under the marks it is read with. */
function put(out: Stripped, text: string, marks: readonly FormatMark[]): void {
  out.text += text;
  addFormatting(out.formatting, text, marks);
}

/** Whether a backslash escapes in the string being stripped (set for one synchronous call). */
let escaping = true;

function letterOrDigit(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
}

function blank(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch);
}

function escapedAt(s: string, k: number): boolean {
  if (!escaping) return false;
  let n = 0;
  while (s[k - 1 - n] === "\\") n++;
  return n % 2 === 1;
}

/** Index of the closing double marker (`**` or `~~`) of a run opened before `from`, or -1. */
function closeDouble(s: string, ch: string, from: number): number {
  for (let k = from + 1; k < s.length - 1; k++) {
    if (s[k] === ch && s[k + 1] === ch && !blank(s[k - 1]) && !escapedAt(s, k)) return k;
  }
  return -1;
}

/** Index of the single marker that closes an italic run opened before `from`, or -1. */
function closeSingle(s: string, ch: string, from: number): number {
  for (let k = from + 1; k < s.length; k++) {
    if (s[k] !== ch) continue;
    if (blank(s[k - 1]) || s[k - 1] === ch || escapedAt(s, k)) continue;
    if (s[k + 1] === ch || letterOrDigit(s[k + 1])) continue;
    return k;
  }
  return -1;
}

/** Index of the next run of exactly `n` backticks at or after `from`, or -1. */
function closeCode(s: string, from: number, n: number): number {
  let k = s.indexOf("`", from);
  while (k !== -1) {
    let m = 1;
    while (s[k + m] === "`") m++;
    if (m === n) return k;
    k = s.indexOf("`", k + m);
  }
  return -1;
}

function stripLine(s: string, marks: Marks, out: Stripped): void {
  const plain = !marks.link && !marks.bold && !marks.italic && !marks.strike;
  // A closer that is not found from one point is not found from any later point: remember it (linear time).
  const none: Record<string, number> = {};
  const find = (key: string, from: number, search: () => number): number => {
    if (from >= (none[key] ?? Number.POSITIVE_INFINITY)) return -1;
    const at = search();
    if (at < 0) none[key] = from;
    return at;
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i] as string;
    if (escaping && ch === "\\" && s[i + 1] !== undefined && ESCAPABLE.includes(s[i + 1] as string)) {
      put(out, s[i + 1] as string, markList(marks));
      i += 2;
      continue;
    }
    if (ch === "`") {
      let n = 1;
      while (s[i + n] === "`") n++;
      if (plain && n <= 2) {
        const end = find(`code${n}`, i + n, () => closeCode(s, i + n, n));
        if (end > i + n) {
          // A code span is read only outside every other mark: it carries code alone.
          put(out, s.slice(i + n, end), ["code"]);
          i = end + n;
          continue;
        }
      }
      put(out, s.slice(i, i + n), markList(marks));
      i += n;
      continue;
    }
    if ((ch === "*" || ch === "~") && s[i + 1] === ch) {
      const open = ch === "*" ? marks.bold : marks.strike;
      const close = open || blank(s[i + 2]) ? -1 : find(ch + ch, i + 2, () => closeDouble(s, ch, i + 2));
      if (close > 0) {
        stripLine(s.slice(i + 2, close), ch === "*" ? { ...marks, bold: true } : { ...marks, strike: true }, out);
        i = close + 2;
        continue;
      }
      put(out, ch + ch, markList(marks));
      i += 2;
      continue;
    }
    if ((ch === "*" || ch === "_") && !marks.italic) {
      const next = s[i + 1];
      if (!letterOrDigit(s[i - 1]) && !blank(next) && next !== ch) {
        const close = find(ch, i + 1, () => closeSingle(s, ch, i + 1));
        if (close > i + 1) {
          stripLine(s.slice(i + 1, close), { ...marks, italic: true }, out);
          i = close + 1;
          continue;
        }
      }
    }
    if (ch === "[") {
      MENTION.lastIndex = i;
      const mention = MENTION.exec(s);
      if (mention) {
        // A mention is an atom: it carries no marks, whatever run it is written in.
        out.text += `@${mention[1] as string}`;
        out.mentions.push(mention[3] as string);
        i += mention[0].length;
        continue;
      }
      if (!marks.link) {
        LINK.lastIndex = i;
        const link = LINK.exec(s);
        if (link && SAFE_TARGET.test(link[2] as string)) {
          out.hrefs.push(link[2] as string);
          stripLine(link[1] as string, { ...marks, link: true }, out);
          i += link[0].length;
          continue;
        }
      }
    }
    put(out, ch, markList(marks));
    i += 1;
  }
}

/**
 * The plain text of a Markdown string once the markers the converter interprets
 * are removed. `escapes: false` (text `main` shows as typed): a backslash is an
 * ordinary character and escapes nothing.
 */
export function stripInlineMarkdown(source: string, opts: { escapes?: boolean } = {}): Stripped {
  const out: Stripped = { text: "", hrefs: [], mentions: [], formatting: noFormatting() };
  const previous = escaping;
  escaping = opts.escapes ?? true;
  try {
    source.split(/\r?\n/).forEach((line, index) => {
      if (index > 0) out.text += "\n";
      stripLine(line, { link: false, bold: false, italic: false, strike: false }, out);
    });
  } finally {
    escaping = previous;
  }
  return out;
}

// ─── A reader that collects ──────────────────────────────────────────────────

class Collect {
  parts: string[] = [];
  hrefs: string[] = [];
  mentions: string[] = [];
  interpreted = false;
  blockMarker = false;
  keptBackslash = false;
  hiddenBackslash = false;
  /** Whether a backslash escapes in the Markdown read now (only a top-level paragraph's text, see the file comment). */
  escapes = false;
  /** Uploads are read as text (the name a person sees) unless the caller reads them apart (`documentDifference`). */
  mediaAsText = true;
  media: string[] = [];
  formatting: Formatting = noFormatting();

  /** Text as typed, under the formatting marks it carries. */
  literal(text: string, marks: readonly FormatMark[] = []): void {
    this.parts.push(text);
    addFormatting(this.formatting, text, marks);
  }

  /** The formatting of another reading, appended (its text is appended apart). */
  addFormatting(formatting: Formatting): void {
    for (const mark of FORMAT_MARKS) this.formatting[mark] += formatting[mark];
  }

  markdown(source: string): void {
    if (source.split("\n").some((line) => BLOCK_MARKER.test(line))) this.blockMarker = true;
    if (!this.escapes && /\\[\\*_`[\]~]/.test(source)) this.keptBackslash = true;
    if (this.escapes && /\\[!-/:-@[-`{-~]/.test(source)) this.hiddenBackslash = true;
    const stripped = stripInlineMarkdown(source, { escapes: this.escapes });
    if (stripped.text !== source) this.interpreted = true;
    this.parts.push(stripped.text);
    this.hrefs.push(...stripped.hrefs);
    this.mentions.push(...stripped.mentions);
    this.addFormatting(stripped.formatting);
  }

  /** A block boundary. */
  br(): void {
    this.parts.push("\n");
  }

  href(target: unknown): void {
    if (typeof target === "string" && target !== "") this.hrefs.push(target);
  }

  /** Content that matches no stored shape: the converter keeps it as its JSON text (and reports the row). */
  json(value: unknown): void {
    this.parts.push(JSON.stringify(value) ?? String(value));
  }

  reading(): TextReading {
    return {
      text: this.parts.join(""),
      hrefs: this.hrefs,
      mentions: this.mentions,
      interpreted: this.interpreted,
      blockMarker: this.blockMarker,
      keptBackslash: this.keptBackslash,
      hiddenBackslash: this.hiddenBackslash,
      formatting: this.formatting,
    };
  }
}

// ─── Document nodes (stored ones and canonical ones alike) ───────────────────

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The name an upload of the paragraph editor (`media`) is shown by (research.md R-D6). */
export function mediaName(attrs: Rec): string {
  const src = nonEmptyText(attrs["src"]);
  const path = src === undefined ? "" : (src.split(/[?#]/)[0] ?? "");
  const last = nonEmptyText(path.split("/").filter((p) => p !== "").pop());
  return nonEmptyText(attrs["filename"]) ?? nonEmptyText(attrs["alt"]) ?? last ?? "file";
}

function marksHref(marks: unknown, c: Collect): void {
  if (!Array.isArray(marks)) return;
  for (const mark of marks) {
    if (isRec(mark) && mark["type"] === "link") c.href(isRec(mark["attrs"]) ? mark["attrs"]["href"] : undefined);
  }
}

/**
 * The formatting of a run or text node, as older writers stored it: BlockNote's `styles` (`{bold: true, ...}`) when
 * the run has them, else its `marks`. A style or mark of any other name is not formatting this reading compares.
 */
function runFormat(run: Rec): FormatMark[] {
  const styles = run["styles"];
  if (isRec(styles)) return FORMAT_MARKS.filter((mark) => Boolean(styles[mark]));
  const marks = run["marks"];
  if (!Array.isArray(marks)) return [];
  return FORMAT_MARKS.filter((mark) => marks.some((m) => isRec(m) && m["type"] === mark));
}

/** One element of inline content: a string (Markdown), a scalar, a run, a link run, an inline node. */
function readInlineItem(item: unknown, c: Collect): void {
  if (typeof item === "string") return c.markdown(item);
  const text = scalar(item);
  if (text !== undefined) return c.literal(text);
  if (item === null || item === undefined) return;
  if (!isRec(item)) return c.json(item);
  if (item["type"] === "link" && typeof item["href"] === "string") {
    c.href(item["href"]);
    if (item["content"] !== undefined) return readInline(item["content"], c);
    const label = scalar(item["text"]);
    if (label !== undefined) return c.markdown(label);
    return;
  }
  if ((item["type"] === "text" || item["type"] === undefined) && scalar(item["text"]) !== undefined) {
    c.literal(scalar(item["text"]) as string, runFormat(item));
    marksHref(item["marks"], c);
    return;
  }
  if (isNode(item)) return readNode(item, c);
  if (!isEmpty(item)) c.json(item);
}

function readInline(content: unknown, c: Collect): void {
  if (Array.isArray(content)) {
    for (const item of content) {
      if (isNode(item) && BLOCK_NODES.has(item.type)) {
        c.br();
        readNode(item, c);
        c.br();
      } else {
        readInlineItem(item, c);
      }
    }
    return;
  }
  readInlineItem(content, c);
}

/** A document node, stored or canonical: text is literal; strings inside are Markdown. */
function readNode(node: Rec & { type: string }, c: Collect): void {
  const attrs = isRec(node["attrs"]) ? node["attrs"] : {};
  switch (node.type) {
    case "text":
      if (scalar(node["text"]) !== undefined) c.literal(scalar(node["text"]) as string, runFormat(node));
      marksHref(node["marks"], c);
      return;
    case "hardBreak":
      c.literal("\n");
      return;
    case "mention": {
      const label = scalar(attrs["label"]) ?? "";
      c.literal(`@${label}`);
      if (typeof attrs["id"] === "string") c.mentions.push(attrs["id"]);
      return;
    }
    case "media":
      if (!c.mediaAsText) {
        c.media.push(typeof attrs["src"] === "string" ? attrs["src"] : "");
        return;
      }
      c.literal(mediaName(attrs));
      c.href(attrs["src"]);
      return;
    case "equation":
      c.literal(scalar(attrs["expression"]) ?? "");
      return;
    case "image":
      c.literal(scalar(attrs["url"]) ?? "");
      c.br();
      c.literal(scalar(attrs["alt"]) ?? "");
      return;
    case "island":
      // Islands are compared as data (`islandDifference`), not as text.
      return;
    default:
      break;
  }
  const children = node["content"];
  if (Array.isArray(children)) {
    for (const child of children) {
      if (isNode(child) && BLOCK_NODES.has(child.type)) {
        c.br();
        readNode(child, c);
        c.br();
      } else {
        readInlineItem(child, c);
      }
    }
  } else if (children !== undefined) {
    readInline(children, c);
  }
}

// ─── Stored rows, by type ────────────────────────────────────────────────────

/** Plain text of a value that holds literal text (code, equations): never Markdown. */
function literalText(value: unknown, c: Collect): void {
  const text = scalar(value);
  if (text !== undefined) return c.literal(text);
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const v of value) literalText(v, c);
    return;
  }
  if (!isRec(value)) return c.json(value);
  if (scalar(value["text"]) !== undefined) return c.literal(scalar(value["text"]) as string);
  if (value["type"] === "hardBreak") return c.literal("\n");
  if (Array.isArray(value["content"])) {
    const blocks = value["content"].some((v) => isNode(v) && BLOCK_NODES.has(v.type));
    value["content"].forEach((v, i) => {
      if (blocks && i > 0) c.br();
      literalText(v, c);
    });
    return;
  }
  if (!isEmpty(value)) c.json(value);
}

/** Text of a value that should hold inline content (paragraph, heading, quote, a list item's text ...). */
function readTextValue(content: unknown, c: Collect): void {
  if (typeof content === "string") return c.markdown(content);
  const text = scalar(content);
  if (text !== undefined) return c.literal(text);
  if (content === null || content === undefined) return;
  if (Array.isArray(content)) return readInline(content, c);
  if (!isRec(content)) return c.json(content);
  if (isNode(content)) return readNode(content, c);
  if (scalar(content["text"]) !== undefined) return c.markdown(scalar(content["text"]) as string);
  if (Array.isArray(content["content"])) return readInline(content["content"], c);
  if (!isEmpty(content)) c.json(content);
}

function readList(content: unknown, c: Collect): void {
  // One item per line (main's ListBlock): read line by line, so a line is never Markdown with its neighbour.
  const whole = typeof content === "string" ? content : isRec(content) && !isNode(content) && typeof content["text"] === "string" ? content["text"] : undefined;
  if (whole !== undefined) {
    for (const line of whole.split("\n")) {
      c.br();
      c.markdown(line);
    }
    return;
  }
  if (Array.isArray(content)) {
    for (const entry of content) {
      c.br();
      if (scalar(entry) !== undefined) c.markdown(scalar(entry) as string);
      else if (isNode(entry)) readNode(entry, c);
      else if (formattedRun(entry)) readInlineItem(entry, c);
      else if (isRec(entry) && scalar(entry["text"]) !== undefined) c.markdown(scalar(entry["text"]) as string);
      else if (!isEmpty(entry)) c.json(entry);
    }
    return;
  }
  readTextValue(content, c);
}

/** `{text, styles}` or `{text, marks}` without a `type`: a run that carries its formatting, its text as typed. */
function formattedRun(value: unknown): boolean {
  return isRec(value) && value["type"] === undefined && scalar(value["text"]) !== undefined && (isRec(value["styles"]) || Array.isArray(value["marks"]));
}

/**
 * A table cell that holds runs, at any depth of its arrays: BlockNote's `{type: "text", text, styles}`, a run with
 * marks, a link run. Such a cell is inline content (each string Markdown, each run as typed with its formatting);
 * any other cell is one text, read as Markdown.
 */
function cellHoldsRuns(cell: unknown): boolean {
  if (Array.isArray(cell)) return cell.some(cellHoldsRuns);
  if (isNode(cell)) return cell.type === "text" || cell.type === "link";
  return formattedRun(cell);
}

function cellElements(cell: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(cell)) for (const item of cell) cellElements(item, out);
  else out.push(cell);
  return out;
}

function cellText(cell: unknown): string {
  const text = scalar(cell);
  if (text !== undefined) return text;
  if (cell === null || cell === undefined) return "";
  if (Array.isArray(cell)) return cell.map(cellText).join("");
  if (isRec(cell) && scalar(cell["text"]) !== undefined) return scalar(cell["text"]) as string;
  return isEmpty(cell) ? "" : (JSON.stringify(cell) ?? "");
}

function rowCells(row: unknown): unknown[] {
  if (Array.isArray(row)) return row;
  if (isRec(row) && Array.isArray(row["cells"])) return row["cells"];
  if (row === null || row === undefined) return [""];
  return [row];
}

/** The two header cells an empty table is given (the converter's documented default). */
const EMPTY_TABLE_TEXT = ["Column 1", "Column 2"];

function readTable(content: unknown, c: Collect): void {
  if (isNode(content)) return readNode(content, c);
  const text = scalar(content);
  if (text !== undefined) return c.markdown(text);
  if (isEmpty(content)) {
    for (const t of EMPTY_TABLE_TEXT) {
      c.br();
      c.literal(t);
    }
    return;
  }
  if (!isRec(content)) return c.json(content);
  const headers = Array.isArray(content["headers"]) && content["headers"].length > 0 ? [content["headers"]] : [];
  const rows = Array.isArray(content["rows"]) ? content["rows"] : [];
  const all = [...headers, ...rows];
  if (all.length > 0) {
    for (const row of all) {
      for (const cell of rowCells(row)) {
        c.br();
        if (cellHoldsRuns(cell)) for (const item of cellElements(cell)) readInlineItem(item, c);
        else c.markdown(cellText(cell));
      }
    }
    return;
  }
  if (scalar(content["text"]) !== undefined) return c.markdown(scalar(content["text"]) as string);
  if (Array.isArray(content["rows"])) {
    for (const t of EMPTY_TABLE_TEXT) {
      c.br();
      c.literal(t);
    }
    return;
  }
  c.json(content);
}

/** A block inside a toggle or a column (`main` shows its text as typed). Islands carry no text here (they are compared as data). */
function readNested(sub: unknown, c: Collect): void {
  const previous = c.escapes;
  c.escapes = false;
  try {
    readNestedNow(sub, c);
  } finally {
    c.escapes = previous;
  }
}

function readNestedNow(sub: unknown, c: Collect): void {
  c.br();
  if (typeof sub === "string") return c.markdown(sub);
  const text = scalar(sub);
  if (text !== undefined) return c.literal(text);
  if (sub === null || sub === undefined) return;
  if (!isRec(sub)) return c.json(sub);
  if (sub["type"] === "island") return;
  const type = storedTypeName(typeof sub["type"] === "string" ? sub["type"] : "paragraph");
  if (!TEXT_TYPES.has(type)) return;
  const props = isRec(sub["props"]) ? sub["props"] : {};
  readStored(type, sub["content"] !== undefined ? sub["content"] : sub["text"], props, c);
}

function blockList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === null || value === undefined ? [] : [value];
}

function readToggle(content: unknown, c: Collect): void {
  if (isNode(content)) return readNode(content, c);
  const text = scalar(content);
  if (text !== undefined) return c.markdown(text);
  if (Array.isArray(content)) {
    for (const sub of content) readNested(sub, c);
    return;
  }
  if (isRec(content) && (content["text"] !== undefined || content["blocks"] !== undefined)) {
    const summary = scalar(content["text"]);
    if (summary !== undefined) c.markdown(summary);
    else if (!isEmpty(content["text"])) c.json(content["text"]);
    for (const sub of blockList(content["blocks"])) readNested(sub, c);
    return;
  }
  if (!isEmpty(content)) c.json(content);
}

function readColumns(content: unknown, c: Collect): void {
  if (isNode(content)) return readNode(content, c);
  if (isEmpty(content)) return;
  if (isRec(content) && (Array.isArray(content["columns"]) || isEmpty(content["columns"]))) {
    for (const col of blockList(content["columns"])) {
      c.br();
      if (typeof col === "string" || scalar(col) !== undefined) readNested(col, c);
      else if (col === null || col === undefined) continue;
      else if (isRec(col) && col["blocks"] !== undefined && col["blocks"] !== null) for (const sub of blockList(col["blocks"])) readNested(sub, c);
      else if (isRec(col) && scalar(col["text"]) !== undefined) c.markdown(scalar(col["text"]) as string);
      else if (!isEmpty(col)) c.json(col);
    }
    return;
  }
  c.json(content);
}

function readImage(content: unknown, props: Rec, c: Collect): void {
  const attrs = isNode(content) && content.type === "image" && isRec(content["attrs"]) ? content["attrs"] : {};
  const fromContent = scalar(content) ?? (isRec(content) && !isNode(content) ? scalar(content["url"]) : undefined);
  const altFromContent = isRec(content) && !isNode(content) ? scalar(content["alt"]) : undefined;
  c.literal(scalar(props["url"]) ?? fromContent ?? scalar(attrs["url"]) ?? "");
  c.br();
  c.literal(scalar(props["alt"]) ?? altFromContent ?? scalar(attrs["alt"]) ?? "");
}

function readEquation(content: unknown, props: Rec, c: Collect): void {
  if (isNode(content) && content.type === "equation") {
    const attrs = isRec(content["attrs"]) ? content["attrs"] : {};
    return c.literal(scalar(attrs["expression"]) ?? scalar(props["expression"]) ?? "");
  }
  if (isRec(content) && !isNode(content) && scalar(content["text"]) === undefined && scalar(content["expression"]) !== undefined) {
    return c.literal(scalar(content["expression"]) as string);
  }
  if (isEmpty(content) && scalar(props["expression"]) !== undefined) return c.literal(scalar(props["expression"]) as string);
  literalText(content, c);
}

function readStored(type: string, content: unknown, props: Rec, c: Collect): void {
  switch (type) {
    case "codeBlock":
      if (isNode(content) && content.type === "codeBlock") return literalText(content["content"], c);
      return literalText(content, c);
    case "equation":
      return readEquation(content, props, c);
    case "image":
      return readImage(content, props, c);
    case "divider":
      return;
    case "bulletListItem":
    case "numberedListItem":
    case "checkListItem":
      return readList(content, c);
    case "table":
      return readTable(content, c);
    case "toggle":
      return readToggle(content, c);
    case "columnList":
      return readColumns(content, c);
    default:
      return readTextValue(content, c);
  }
}

/** The text of a stored row of a text type, read from its raw JSON. */
export function readStoredText(row: { type: string; content: unknown; props: unknown }): TextReading {
  const c = new Collect();
  const type = storedTypeName(row.type);
  c.escapes = type === "paragraph";
  readStored(type, row.content, isRec(row.props) ? row.props : {}, c);
  return c.reading();
}

/**
 * Items a stored list row shows on `main` (`ListBlock.parseItems`): a string or
 * `{text}` one per non-empty line, an array one per entry, a list node one per
 * item; at least one. Null for a row that is not a list.
 */
export function storedListItems(row: { type: string; content: unknown }): number | null {
  const type = storedTypeName(row.type);
  if (type !== "bulletListItem" && type !== "numberedListItem" && type !== "checkListItem") return null;
  const content = row.content;
  const lines = (text: string) => text.split("\n").filter((line) => line !== "").length;
  let n: number;
  if (typeof content === "string") n = lines(content);
  else if (Array.isArray(content)) n = content.filter((e) => e !== null && e !== undefined).length;
  else if (isNode(content) && Array.isArray(content["content"])) n = content["content"].filter((e) => isNode(e) && (e.type === "listItem" || e.type === "taskItem")).length || 1;
  else if (isRec(content) && typeof content["text"] === "string") n = lines(content["text"]);
  else n = 1;
  return Math.max(n, 1);
}

/** Items of a canonical list block (its list node's children). */
export function canonicalListItems(block: { content: unknown }): number {
  return isNode(block.content) && Array.isArray(block.content["content"]) ? block.content["content"].length : 0;
}

/** The text of a canonical row of a text type: a walk of its document node (and an image's props). */
export function readCanonicalText(block: { type: string; content: unknown; props: unknown }): TextReading {
  const c = new Collect();
  const props = isRec(block.props) ? block.props : {};
  if (block.type === "image") {
    c.literal(scalar(props["url"]) ?? "");
    c.br();
    c.literal(scalar(props["alt"]) ?? "");
  } else if (block.type === "equation" && isNode(block.content)) {
    readNode(block.content, c);
  } else if (isNode(block.content)) {
    readNode(block.content, c);
  } else {
    c.json(block.content);
  }
  return c.reading();
}

// ─── Comparisons ─────────────────────────────────────────────────────────────

/** Line breaks and block boundaries compare as one "\n"; the ends are trimmed; everything else exactly. */
function comparable(text: string): string {
  return text.replace(/\r?\n(?:\s*\r?\n)*/g, "\n").trim();
}

function collapseRuns(values: string[]): string[] {
  return values.filter((v, i) => i === 0 || values[i - 1] !== v);
}

/** Null when the two readings hold the same text, links and mentions; else a description without content. */
export function textDifference(before: TextReading, after: TextReading): string | null {
  const a = comparable(before.text);
  const b = comparable(after.text);
  if (a !== b) {
    let at = 0;
    while (at < a.length && at < b.length && a[at] === b[at]) at++;
    return `text differs at character ${at} (${a.length} characters before, ${b.length} after)`;
  }
  const ha = collapseRuns(before.hrefs);
  const hb = collapseRuns(after.hrefs);
  if (ha.length !== hb.length || ha.some((h, i) => h !== hb[i])) {
    return `link targets differ (${ha.length} before, ${hb.length} after)`;
  }
  if (before.mentions.length !== after.mentions.length || before.mentions.some((m, i) => m !== after.mentions[i])) {
    return `mentions differ (${before.mentions.length} before, ${after.mentions.length} after)`;
  }
  for (const mark of FORMAT_MARKS) {
    const a = before.formatting[mark];
    const b = after.formatting[mark];
    if (a !== b) return `formatting differs: ${mark} on ${[...a].length} characters before, ${[...b].length} after`;
  }
  return null;
}

/** Null when an island's content and props are kept (a missing or null `props` may become `{}`). */
export function islandDifference(before: { content: unknown; props: unknown }, after: { content: unknown; props: unknown }): string | null {
  if (!sameJson(before.content, after.content)) return "island content changed";
  const props = before.props === null || before.props === undefined ? {} : before.props;
  if (!sameJson(props, after.props)) return "island props changed";
  return null;
}

/**
 * Every prop key a stored text row carries must still be there, except the two
 * the format moves: a callout's `emoji` (now `icon`) and an equation's
 * `expression` (now in the node).
 */
export function propsDifference(type: string, before: unknown, after: unknown): string | null {
  if (!isRec(before)) return null;
  const kept = isRec(after) ? after : {};
  const moved = type === "callout" ? ["emoji"] : type === "equation" ? ["expression"] : [];
  const lost = Object.keys(before).filter((k) => !moved.includes(k) && before[k] !== undefined && !Object.hasOwn(kept, k));
  return lost.length > 0 ? `${lost.length} stored prop(s) missing` : null;
}

// ─── Nested blocks of toggles and columns ────────────────────────────────────

type Nested = { kind: string; empty: boolean; island?: { content: unknown; props: unknown } };

function nestedOfStored(sub: unknown): Nested {
  if (typeof sub === "string" || scalar(sub) !== undefined) return { kind: "paragraph", empty: scalar(sub) === "" };
  if (!isRec(sub)) return { kind: "paragraph", empty: sub === null || sub === undefined };
  if (sub["type"] === "island" && isRec(sub["attrs"])) {
    const attrs = sub["attrs"];
    return { kind: `island:${String(attrs["blockType"])}`, empty: false, island: { content: attrs["content"], props: attrs["props"] } };
  }
  const type = storedTypeName(typeof sub["type"] === "string" ? sub["type"] : "paragraph");
  if (!TEXT_TYPES.has(type)) {
    return { kind: `island:${type}`, empty: false, island: { content: sub["content"] === undefined ? null : sub["content"], props: isRec(sub["props"]) ? sub["props"] : {} } };
  }
  const c = new Collect();
  readStored(type, sub["content"] !== undefined ? sub["content"] : sub["text"], isRec(sub["props"]) ? sub["props"] : {}, c);
  return { kind: type, empty: type === "paragraph" && comparable(c.reading().text) === "" };
}

function nestedOfNode(node: unknown): Nested {
  if (!isNode(node)) return { kind: "?", empty: false };
  if (node.type === "island") {
    const attrs = isRec(node["attrs"]) ? node["attrs"] : {};
    return { kind: `island:${String(attrs["blockType"])}`, empty: false, island: { content: attrs["content"], props: attrs["props"] } };
  }
  const kind = NODE_TO_TYPE[node.type] ?? `node:${node.type}`;
  const c = new Collect();
  readNode(node, c);
  return { kind, empty: kind === "paragraph" && comparable(c.reading().text) === "" };
}

/** Columns (or the one toggle body) of a stored toggle or column list, each a list of nested blocks. */
function storedGroups(type: string, content: unknown): Nested[][] | null {
  if (isNode(content)) return nodeGroups(type, content);
  if (type === "toggle") {
    if (Array.isArray(content)) return [content.map(nestedOfStored)];
    if (isRec(content)) return [blockList(content["blocks"]).map(nestedOfStored)];
    return [[]];
  }
  if (isRec(content) && Array.isArray(content["columns"])) {
    return content["columns"].map((col) => {
      if (typeof col === "string" || scalar(col) !== undefined) return [nestedOfStored(col)];
      if (isRec(col) && col["blocks"] !== undefined && col["blocks"] !== null) return blockList(col["blocks"]).map(nestedOfStored);
      if (isRec(col) && scalar(col["text"]) !== undefined) return [nestedOfStored(scalar(col["text"]))];
      return [];
    });
  }
  return [];
}

function nodeGroups(type: string, node: unknown): Nested[][] | null {
  if (!isNode(node)) return null;
  const children = Array.isArray(node["content"]) ? node["content"] : [];
  if (type === "toggle") {
    const body = children.find((ch) => isNode(ch) && ch.type === "toggleBody");
    return [isNode(body) && Array.isArray(body["content"]) ? body["content"].map(nestedOfNode) : []];
  }
  return children.map((col) => (isNode(col) && Array.isArray(col["content"]) ? col["content"].map(nestedOfNode) : []));
}

/**
 * Null when the canonical toggle or column list holds the same nested blocks,
 * of the same types, in the same columns, as the stored one; else a
 * description. Empty paragraphs (which the converter may add to an empty
 * column) and columns left empty by that are not counted. Nested islands keep
 * their content and props.
 */
export function nestedDifference(type: string, storedContent: unknown, canonicalContent: unknown): string | null {
  const before = storedGroups(type, storedContent);
  const after = nodeGroups(type, canonicalContent);
  if (before === null || after === null) return "nested blocks unreadable";
  const meaningful = (groups: Nested[][]) => groups.map((g) => g.filter((n) => !n.empty)).filter((g) => g.length > 0);
  const a = meaningful(before);
  const b = meaningful(after);
  if (a.length !== b.length) return `nested groups differ (${a.length} before, ${b.length} after)`;
  for (let g = 0; g < a.length; g++) {
    const ga = a[g] as Nested[];
    const gb = b[g] as Nested[];
    if (ga.length !== gb.length) return `nested blocks differ in group ${g} (${ga.length} before, ${gb.length} after)`;
    for (let i = 0; i < ga.length; i++) {
      const x = ga[i] as Nested;
      const y = gb[i] as Nested;
      if (x.kind !== y.kind) return `nested block ${i} of group ${g} changed type`;
      if (x.island && y.island && islandDifference(x.island, y.island) !== null) return `nested island ${i} of group ${g} changed`;
    }
  }
  return null;
}

// ─── A paragraph that holds a whole document (C3) ────────────────────────────

const DOC_CHILD_KIND: Readonly<Record<string, string>> = {
  paragraph: "paragraph",
  heading: "heading",
  bulletList: "bulletListItem",
  orderedList: "numberedListItem",
  taskList: "checkListItem",
  blockquote: "quote",
  codeBlock: "codeBlock",
  horizontalRule: "divider",
};

function holdsMedia(node: unknown): boolean {
  if (!isNode(node)) return false;
  if (node.type === "media") return true;
  return Array.isArray(node["content"]) && node["content"].some(holdsMedia);
}

/** The block kinds one child of a stored document shows as: a container holding uploads is cut around each of them. */
function childKinds(child: unknown, kind: string, out: string[]): void {
  if (!isNode(child)) return;
  if (child.type === "media") {
    out.push(mediaIsImage(isRec(child["attrs"]) ? child["attrs"] : {}) ? "image" : "paragraph");
    return;
  }
  if (!holdsMedia(child)) {
    out.push(kind);
    return;
  }
  // Pieces of the container between uploads; an empty piece is no block.
  let piece = false;
  const walk = (node: Rec & { type: string }) => {
    for (const c of Array.isArray(node["content"]) ? node["content"] : []) {
      if (!isNode(c)) continue;
      if (c.type === "media") {
        if (piece) out.push(kind);
        piece = false;
        childKinds(c, kind, out);
      } else if (holdsMedia(c)) {
        walk(c);
      } else {
        piece = true;
      }
    }
  };
  walk(child);
  if (piece) out.push(kind);
}

/** The kinds of block a stored paragraph document shows on `main`, in order, one per top-level block (a list: one per item, T107). */
export function documentKinds(doc: unknown): string[] {
  const out: string[] = [];
  const children = isNode(doc) && Array.isArray(doc["content"]) ? doc["content"] : [];
  for (const child of children) {
    if (!isNode(child)) continue;
    const kind = DOC_CHILD_KIND[child.type] ?? "paragraph";
    // A list shows as one row per item (T107); each item is cut around its own uploads.
    const items = Array.isArray(child["content"]) ? child["content"] : [];
    if (LIST_NODES.has(child.type) && items.length > 1) {
      for (const item of items) childKinds({ ...child, content: [item] }, kind, out);
      continue;
    }
    childKinds(child, kind, out);
  }
  return out;
}

const LIST_NODES: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);

/**
 * Null when the rows a paragraph document was split into hold what the stored
 * document holds: the same block kinds in order, the same text and links
 * (uploads aside) and the same uploads in order. `parts` are the canonical
 * rows; an upload's part names its file (`upload`).
 */
export function documentDifference(
  stored: { content: unknown },
  parts: Array<{ type: string; content: unknown; props: unknown; upload?: string }>,
): string | null {
  const kinds = documentKinds(stored.content);
  if (kinds.length !== parts.length || kinds.some((k, i) => k !== parts[i]?.type)) {
    return `block kinds differ (${kinds.length} blocks before, ${parts.length} after)`;
  }
  const before = new Collect();
  before.escapes = true;
  before.mediaAsText = false;
  if (isNode(stored.content)) readNode(stored.content, before);
  const after = new Collect();
  for (const part of parts) {
    if (part.upload !== undefined) {
      after.media.push(part.upload);
      continue;
    }
    after.br();
    const reading = readCanonicalText(part);
    after.literal(reading.text);
    after.hrefs.push(...reading.hrefs);
    after.mentions.push(...reading.mentions);
    after.addFormatting(reading.formatting);
  }
  const text = textDifference(before.reading(), after.reading());
  if (text !== null) return text;
  if (before.media.length !== after.media.length || before.media.some((m, i) => m !== after.media[i])) {
    return `uploads differ (${before.media.length} before, ${after.media.length} after)`;
  }
  return null;
}

// ─── The media split (T053) ──────────────────────────────────────────────────

/** Whether an upload of the paragraph editor is an image: its MIME type, else its file name (the editor's own rule). */
export function mediaIsImage(attrs: Rec): boolean {
  const mime = attrs["mimeType"];
  if (typeof mime === "string" && mime !== "") return mime.startsWith("image/");
  const src = typeof attrs["src"] === "string" ? attrs["src"] : "";
  return /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(src);
}

export { SAFE_TARGET as LINK_TARGET };
