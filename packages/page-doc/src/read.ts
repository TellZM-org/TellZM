import { ISLAND_BLOCK_TYPES, TEXT_BLOCK_TYPES } from "./block-kinds.js";
import { deepEqual } from "./equal.js";
import { CONTROL, isSafeHref } from "./href.js";
import { inlineToMarkdown, inlineToMarkdownLines } from "./markdown-write.js";
import { normalizeForReading, normalizeInput } from "./normalize.js";
import { MAX_DEPTH, attrsOf, isNode, isRec, mentionText, str } from "./read-util.js";
import type { Mark, Rec } from "./read-util.js";
import { missingPlaces, oneFillerBudget, spanValue } from "./table-repair.js";
import type { CanonicalBlock, DocNode, StoredBlock } from "./types.js";

/**
 * The one set of readers over stored page blocks.
 *
 * Every function takes a stored block in any shape it was ever written, runs
 * `normalizeBlock` on it and reads the canonical form: a text block is one
 * document node (`content`) with its lifted attributes in `props`; an island
 * keeps `content` and `props` exactly as stored. They are pure functions over
 * JSON, never throw on JSON-shaped input, and recurse at most MAX_DEPTH levels.
 *
 * - `blockPlainText`   what a person reads, no Markdown markers (search, `PageBlock.plainText`)
 * - `blockToMarkdown`, `blocksToMarkdown`   Markdown for export and for the assistant
 * - `blockInlineMarkdown`   the `{text}` the assistant tools read and write back (see its comment)
 * - `blockToHtml`, `blocksToHtml`   HTML in which every text and attribute is escaped
 * - `blockMentions`    page, task and user mentions, once each, in document order
 * - `detectBlockDirection`   stored direction, else the first strong character
 */

function kids(node: DocNode): DocNode[] {
  return Array.isArray(node.content) ? node.content.filter(isNode) : [];
}

/** The canonical form of any stored block; a value that is not even a row becomes an empty paragraph. */
function canonical(block: StoredBlock): CanonicalBlock {
  if (!isRec(block)) return { id: "", type: "paragraph", content: null, props: {}, direction: "auto" };
  const type = typeof block.type === "string" ? block.type : "unknown";
  return normalizeForReading(type === block.type ? block : { ...block, type });
}

function isIslandBlock(b: CanonicalBlock): boolean {
  return !TEXT_BLOCK_TYPES.has(b.type) || ISLAND_BLOCK_TYPES.has(b.type);
}

/** The block's own document node with the props the node has no attribute for put back as attributes, so renderers read one place. */
function nodeOf(b: CanonicalBlock): DocNode {
  const node: DocNode = isNode(b.content) ? b.content : { type: "paragraph" };
  const lifted: Rec = {};
  if (b.type === "heading" && b.props.level !== undefined) lifted.level = b.props.level;
  if (b.type === "codeBlock" && b.props.language !== undefined) lifted.language = b.props.language;
  if (b.type === "callout") {
    if (b.props.icon !== undefined) lifted.icon = b.props.icon;
    if (b.props.color !== undefined) lifted.color = b.props.color;
  }
  if (b.type === "image") {
    for (const key of ["url", "alt", "width", "caption"]) if (b.props[key] !== undefined) lifted[key] = b.props[key];
  }
  return Object.keys(lifted).length > 0 ? { ...node, attrs: { ...attrsOf(node), ...lifted } } : node;
}

// ─── Plain text ──────────────────────────────────────────────────────────────

const INLINE_NODES: ReadonlySet<string> = new Set(["text", "hardBreak", "mention", "pageMention"]);

function mentionLabel(node: DocNode): string {
  const label = mentionText(node);
  return label ? `@${label}` : "";
}

/** The characters of inline nodes: a hard break is "\n", a mention is "@label". */
function inlinePlain(nodes: DocNode[] | undefined, depth = 0): string {
  if (!Array.isArray(nodes) || depth > MAX_DEPTH) return "";
  let out = "";
  for (const n of nodes) {
    if (!isNode(n)) continue;
    if (n.type === "text") out += str(n.text) ?? "";
    else if (n.type === "hardBreak") out += "\n";
    else if (n.type === "mention") out += mentionLabel(n);
    else if (Array.isArray(n.content)) out += inlinePlain(n.content, depth + 1);
  }
  return out;
}

function joinNonEmpty(parts: string[], sep: string): string {
  return parts.filter((p) => p !== "").join(sep);
}

/**
 * The text of a document node. Blocks inside it are separated by "\n", the cells
 * of a table row by a tab and the rows by "\n"; list items and table cells hold
 * no marker.
 */
function nodePlain(node: DocNode, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  switch (node.type) {
    case "text":
    case "hardBreak":
    case "mention":
    case "pageMention":
      return inlinePlain([node]);
    case "paragraph":
    case "heading":
    case "toggleSummary":
    case "codeBlock":
      return inlinePlain(node.content);
    case "horizontalRule":
      return "";
    case "equation":
      return str(attrsOf(node).expression) ?? "";
    case "image": {
      const a = attrsOf(node);
      return joinNonEmpty([str(a.alt) ?? "", str(a.caption) ?? ""], "\n");
    }
    case "island": {
      const a = attrsOf(node);
      return islandLeaves(str(a.blockType) ?? "", a.content, a.props).join("\n");
    }
    case "table":
      return joinNonEmpty(
        kids(node).map((row) => kids(row).map((cell) => joinNonEmpty(kids(cell).map((c) => nodePlain(c, depth + 1)), "\n")).join("\t")),
        "\n",
      );
    default:
      return joinNonEmpty(kids(node).map((c) => nodePlain(c, depth + 1)), "\n");
  }
}

/**
 * The human-readable string leaves of an island's `content`, in document order.
 *
 * Key rule. A string is left out when
 *  - the key it sits under (an array element takes its parent's key) is an
 *    identifier, a URL, a colour, an icon or a type tag: `id`, `url`, `src`,
 *    `href`, `uri`, `color`, `icon`, `emoji`, `type`, `kind`, `status`, plural
 *    forms of those, any camelCase key ending in `Id`, `Ids`, `Url`,
 *    `Src`, `Href`, `Uri`, `Color`, `Icon`, `Type`, `Kind` or `Status`
 *    (`pageId`, `mediaUrl`, `sourceType`, ...), and any snake_case or
 *    kebab-case key whose last word is one of those (`page_id`, `image_url`,
 *    `media-id`, `row_type`), in any letter case;
 *  - it is blank, or is a whole URL (`scheme://...`, `mailto:`, `tel:`).
 * Numbers, booleans and null are not text. `props` is not read, except that a
 * page or task mention takes its `title` or `label` there when its content has
 * no text. A table of contents has no text.
 */
const SKIP_KEY = /^(?:ids?|urls?|src|href|uri|colou?r|icon|emoji|types?|kinds?|status)$/i;
const SKIP_KEY_SUFFIX = /(?:Ids?|Urls?|Src|Href|Uri|Colou?r|Icon|Type|Kind|Status)$/;
const SKIP_KEY_WORD = /[_-](?:ids?|urls?|src|href|uri|colou?r|icon|type|kind|status)$/i;
const WHOLE_URL = /^(?:[a-z][a-z0-9+.-]*:\/\/\S+|(?:mailto|tel):\S+)$/i;

function collectLeaves(value: unknown, key: string | undefined, out: string[], depth: number): void {
  if (depth > MAX_DEPTH) return;
  if (typeof value === "string") {
    if (key !== undefined && (SKIP_KEY.test(key) || SKIP_KEY_SUFFIX.test(key) || SKIP_KEY_WORD.test(key))) return;
    if (value.trim() === "" || WHOLE_URL.test(value.trim())) return;
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectLeaves(item, key, out, depth + 1);
  } else if (isRec(value)) {
    for (const k of Object.keys(value)) collectLeaves(value[k], k, out, depth + 1);
  }
}

function islandLeaves(blockType: string, content: unknown, props: unknown): string[] {
  if (blockType === "tableOfContents") return [];
  const out: string[] = [];
  collectLeaves(content, undefined, out, 0);
  if (out.length === 0 && (blockType === "pageMention" || blockType === "taskMention") && isRec(props)) {
    const title = str(props.title) ?? str(props.label);
    if (title && title.trim() !== "") out.push(title);
  }
  return out;
}

/** The text a person reads in the block: no Markdown markers; lines, items, cells and nested blocks separated as described on `nodePlain`. */
export function blockPlainText(block: StoredBlock): string {
  const b = canonical(block);
  if (isIslandBlock(b)) return islandLeaves(b.type, b.content, b.props).join("\n");
  return nodePlain(nodeOf(b), 0);
}

// ─── Escaping ────────────────────────────────────────────────────────────────

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export { isSafeHref };

function isExternal(href: string): boolean {
  return /^(?:https?:)?\/\//i.test(href);
}

/** An image source: http(s) or a root-relative path (not a protocol-relative one). */
export function isSafeImageSrc(src: string): boolean {
  return (/^https?:\/\//i.test(src) || /^\/(?![/\\])/.test(src)) && !CONTROL.test(src);
}

const LANGUAGE = /^[A-Za-z0-9_+-]{1,32}$/;

/** The code language to print, or undefined when there is none or it is not a plain word. */
function languageOf(raw: unknown): string | undefined {
  const lang = str(raw);
  return lang !== undefined && lang !== "plaintext" && LANGUAGE.test(lang) ? lang : undefined;
}

function dirAttr(direction: string): string {
  return direction === "ltr" || direction === "rtl" ? ` dir="${direction}"` : "";
}

// ─── Inline HTML ─────────────────────────────────────────────────────────────

function inlineHtml(nodes: DocNode[] | undefined, depth = 0): string {
  if (!Array.isArray(nodes) || depth > MAX_DEPTH) return "";
  let out = "";
  for (const n of nodes) {
    if (!isNode(n)) continue;
    if (n.type === "text") {
      let html = escapeHtml(str(n.text) ?? "");
      const marks: Mark[] = Array.isArray(n.marks) ? n.marks.filter((m): m is Mark => isRec(m) && typeof m.type === "string") : [];
      const has = (type: string) => marks.some((m) => m.type === type);
      if (has("code")) html = `<code>${html}</code>`;
      if (has("italic")) html = `<em>${html}</em>`;
      if (has("bold")) html = `<strong>${html}</strong>`;
      if (has("strike")) html = `<s>${html}</s>`;
      const linkMark = marks.find((m) => m.type === "link");
      const href = isRec(linkMark?.attrs) ? str(linkMark.attrs.href) : undefined;
      if (href !== undefined && isSafeHref(href)) {
        html = `<a href="${escapeHtml(href)}"${isExternal(href) ? ' rel="noopener noreferrer"' : ""}>${html}</a>`;
      }
      out += html;
    } else if (n.type === "hardBreak") {
      out += "<br>";
    } else if (n.type === "mention") {
      const label = mentionLabel(n);
      if (label) out += `<span class="mention">${escapeHtml(label)}</span>`;
    } else if (Array.isArray(n.content)) {
      out += inlineHtml(n.content, depth + 1);
    }
  }
  return out;
}

// ─── Islands ─────────────────────────────────────────────────────────────────

const LINK_ISLANDS: ReadonlySet<string> = new Set(["embed", "video", "file", "bookmark"]);
const MENTION_ISLANDS: ReadonlySet<string> = new Set(["pageMention", "taskMention"]);

/** The address a link island points at: props.url (as today), else content.url, else a string content. */
function islandUrl(blockType: string, content: unknown, props: unknown): string | undefined {
  if (!LINK_ISLANDS.has(blockType)) return undefined;
  const url = (isRec(props) ? str(props.url) : undefined) ?? (isRec(content) ? str(content.url) : str(content));
  return url !== undefined && url.trim() !== "" ? url : undefined;
}

function mentionIslandLabel(blockType: string, content: unknown, props: unknown): string {
  const c = isRec(content) ? content : {};
  const p = isRec(props) ? props : {};
  return str(c.text) ?? str(p.label) ?? str(p.title) ?? str(c.title) ?? str(c.label) ?? blockType;
}

const escapeMdBracket = (s: string): string => s.replace(/[\\[\]]/g, "\\$&");
const encodeMdUrl = (url: string): string => url.replace(/\s/g, (c) => encodeURIComponent(c)).replace(/\(/g, "%28").replace(/\)/g, "%29");

function islandMd(blockType: string, content: unknown, props: unknown): string {
  const url = islandUrl(blockType, content, props);
  if (url !== undefined) {
    const text = `${blockType}: ${url}`;
    return isSafeHref(url) ? `[${escapeMdBracket(text)}](${encodeMdUrl(url)})` : text;
  }
  if (MENTION_ISLANDS.has(blockType)) return `[→ ${escapeMdBracket(mentionIslandLabel(blockType, content, props))}]`;
  return islandLeaves(blockType, content, props).join("\n\n");
}

function islandHtml(blockType: string, content: unknown, props: unknown, dir: string): string {
  const url = islandUrl(blockType, content, props);
  if (url !== undefined) {
    const text = escapeHtml(`${blockType}: ${url}`);
    return isSafeHref(url) ? `<p${dir}><a href="${escapeHtml(url)}"${isExternal(url) ? ' rel="noopener noreferrer"' : ""}>${text}</a></p>` : `<p${dir}>${text}</p>`;
  }
  if (MENTION_ISLANDS.has(blockType)) return `<p${dir}><span class="mention">→ ${escapeHtml(mentionIslandLabel(blockType, content, props))}</span></p>`;
  const leaves = islandLeaves(blockType, content, props);
  if (leaves.length === 0) return "";
  const cls = /^[A-Za-z0-9_-]{1,40}$/.test(blockType) ? `island island-${blockType}` : "island";
  return `<div class="${cls}"${dir}>${leaves.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}</div>`;
}

// ─── Markdown ────────────────────────────────────────────────────────────────

const indentLines = (text: string, by: number | string): string => {
  const pad = typeof by === "number" ? " ".repeat(by) : by;
  return text
    .split("\n")
    .map((l) => (l === "" ? l : pad + l))
    .join("\n");
};

function levelOf(attrs: Rec): number {
  const raw = typeof attrs.level === "number" ? attrs.level : typeof attrs.level === "string" ? Number(attrs.level) : Number.NaN;
  return Number.isFinite(raw) ? Math.min(6, Math.max(1, Math.trunc(raw))) : 2;
}

/**
 * A line of a paragraph that a Markdown renderer would read as a block (heading, quote, list item,
 * rule, code fence) gets a backslash in front of its first marker character. Only blockToMarkdown does
 * this; `blockInlineMarkdown`, which the parser reads back, never does.
 */
const BLOCK_START: Array<[RegExp, string]> = [
  // a line of `=` or `-` underlines the line above it (a setext heading)
  [/^( {0,3})(=+\s*$)/, "$1\\$2"],
  [/^( {0,3})(-+\s*$)/, "$1\\$2"],
  [/^( {0,3})(#{1,6})(?=\s|$)/, "$1\\$2"],
  [/^( {0,3})>/, "$1\\>"],
  [/^( {0,3})([-+*])(?=\s|$)/, "$1\\$2"],
  [/^( {0,3})(\d{1,9})([.)])(?=\s|$)/, "$1$2\\$3"],
  [/^( {0,3})([-*_=])(?=(?:\s*\2){2,}\s*$)/, "$1\\$2"],
];

function escapeBlockStart(line: string): string {
  // a line indented by four spaces or a tab would be an indented code block
  const flat = line.replace(/^[ \t]*(?:\t| {4})[ \t]*/, "");
  for (const [re, to] of BLOCK_START) if (re.test(flat)) return flat.replace(re, to);
  return flat;
}

/**
 * A paragraph's Markdown for export. Each line is kept a paragraph line
 * (`escapeBlockStart`). A hard break is a backslash at the end of the line,
 * which CommonMark renders as a break (a bare newline is a space there); a
 * literal backslash before the break is doubled, and breaks at the end of the
 * paragraph are dropped (a trailing backslash would print). With `softBreaks`
 * the lines are joined by a space instead (a heading, a toggle's summary).
 */
function paragraphMd(nodes: DocNode[] | undefined, softBreaks = false): string {
  const lines = inlineToMarkdownLines(nodes ?? []);
  if (softBreaks) return lines.map(escapeBlockStart).join(" ");
  while (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines
    .map(escapeBlockStart)
    .map((line, i) => (i < lines.length - 1 ? `${line.endsWith("\\") ? `${line}\\` : line}\\` : line))
    .join("\n");
}

function mdBlocks(nodes: DocNode[], depth: number): string {
  return joinNonEmpty(nodes.map((n) => mdNode(n, depth)), "\n\n");
}

/** The inline Markdown of the first paragraphs of a node's children (a single-paragraph quote, callout or item). */
function mdQuote(text: string): string {
  return text
    .split("\n")
    .map((l) => (l === "" ? ">" : `> ${l}`))
    .join("\n");
}

function mdItemBody(item: DocNode, depth: number): string {
  return joinNonEmpty(kids(item).map((n) => mdNode(n, depth + 1)), "\n");
}

function mdListItem(item: DocNode, marker: string, depth: number): string {
  const body = mdItemBody(item, depth);
  const pad = marker.startsWith("-") ? 2 : marker.length;
  return body
    .split("\n")
    .map((l, i) => (i === 0 ? `${marker}${l}`.trimEnd() : l === "" ? l : " ".repeat(pad) + l))
    .join("\n");
}

function mdList(list: DocNode, depth: number): string {
  const items = kids(list);
  return items
    .map((item, i) => {
      if (list.type === "orderedList") return mdListItem(item, `${i + 1}. `, depth);
      if (list.type === "taskList") return mdListItem(item, attrsOf(item).checked === true ? "- [x] " : "- [ ] ", depth);
      return mdListItem(item, "- ", depth);
    })
    .join("\n");
}

function cellMd(cell: DocNode, depth: number): string {
  return joinNonEmpty(kids(cell).map((n) => mdNode(n, depth + 1)), " ")
    .replace(/\n+/g, " ")
    .replace(/\|/g, "\\|");
}

function mdTable(table: DocNode, depth: number): string {
  const rows = kids(table).map((row) => kids(row).map((cell) => cellMd(cell, depth)));
  let width = 0;
  for (const cells of rows) width = Math.max(width, cells.length);
  if (width === 0) return "";
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const full = (cells: string[]) => line(Array.from({ length: width }, (_, i) => cells[i] ?? ""));
  // Markdown allows a body row with fewer cells than the header. Those of a table left short (by its own limit or
  // for want of budget) are written as they are: filled up to the widest row, a small table would become megabytes
  // of empty cells (T097 fix rounds 4 and 5).
  const short = 0 < missingPlaces(kids(table).map((row) => kids(row).map((cell) => ({ colspan: spanValue(cell.attrs?.colspan), rowspan: spanValue(cell.attrs?.rowspan) }))));
  const lines: string[] = [];
  rows.forEach((cells, i) => {
    lines.push(short && i > 0 ? line(cells) : full(cells));
    if (i === 0) lines.push(line(Array.from({ length: width }, () => "---")));
  });
  return lines.join("\n");
}

function mdNode(node: DocNode, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  const a = attrsOf(node);
  switch (node.type) {
    case "paragraph":
      return paragraphMd(node.content);
    case "heading": {
      const text = inlineToMarkdown(node.content ?? []).replace(/\n/g, " ");
      return `${"#".repeat(levelOf(a))} ${text}`.trimEnd();
    }
    case "bulletList":
    case "orderedList":
    case "taskList":
      return mdList(node, depth);
    case "blockquote":
      return mdQuote(mdBlocks(kids(node), depth + 1));
    case "callout": {
      const icon = str(a.icon) ?? "💡";
      const body = mdBlocks(kids(node), depth + 1);
      return mdQuote(`${icon} ${body}`.trimEnd());
    }
    case "codeBlock": {
      const text = inlinePlain(node.content);
      let longest = 0;
      for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
      const fence = "`".repeat(Math.max(3, longest + 1));
      return `${fence}${languageOf(a.language) ?? ""}\n${text}\n${fence}`;
    }
    case "horizontalRule":
      return "---";
    case "toggle": {
      const [summary, body] = kids(node);
      const head = `- ${paragraphMd(summary?.content, true)}`.trimEnd();
      const inner = body ? mdBlocks(kids(body), depth + 1) : "";
      return inner === "" ? head : `${head}\n\n${indentLines(inner, 2)}`;
    }
    case "columnList":
      return joinNonEmpty(kids(node).map((c) => mdBlocks(kids(c), depth + 1)), "\n\n");
    case "column":
    case "toggleBody":
    case "listItem":
    case "taskItem":
    case "doc":
      return mdBlocks(kids(node), depth + 1);
    case "table":
      return mdTable(node, depth);
    case "image": {
      const url = str(a.url) ?? "";
      if (!isSafeImageSrc(url)) return "";
      return `![${escapeMdBracket(str(a.alt) || str(a.caption) || "")}](${encodeMdUrl(url)})`;
    }
    case "equation": {
      const expr = str(a.expression) ?? "";
      return expr === "" ? "" : `$$\n${expr}\n$$`;
    }
    case "island":
      return islandMd(str(a.blockType) ?? "", a.content, a.props);
    default:
      if (INLINE_NODES.has(node.type)) return inlineToMarkdown([node]);
      return Array.isArray(node.content) ? mdBlocks(kids(node), depth + 1) : "";
  }
}

// ─── HTML ────────────────────────────────────────────────────────────────────

/** Children of a quote or callout: one paragraph is shown inline, anything else as blocks. */
function htmlBody(children: DocNode[], depth: number): string {
  const only = children.length === 1 ? children[0] : undefined;
  if (only && only.type === "paragraph") return inlineHtml(only.content);
  return children.map((n) => htmlNode(n, "", depth + 1)).join("");
}

/** Children of a list item or table cell: paragraphs inline and separated by <br>, other blocks as they are. */
function htmlItem(children: DocNode[], depth: number): string {
  let out = "";
  let prevPara = false;
  for (const n of children) {
    const isPara = n.type === "paragraph";
    if (isPara) out += `${prevPara ? "<br>" : ""}${inlineHtml(n.content)}`;
    else out += htmlNode(n, "", depth + 1);
    prevPara = isPara;
  }
  return out;
}

function htmlItems(items: DocNode[], tag: "ul" | "ol", task: boolean, dirs: string[], depth: number): string {
  const lis = items
    .map((item, i) => {
      const box = task ? `<input type="checkbox" disabled${attrsOf(item).checked === true ? " checked" : ""}> ` : "";
      return `<li${dirs[i] ?? ""}>${box}${htmlItem(kids(item), depth)}</li>`;
    })
    .join("");
  return `<${tag}${task ? ' class="task-list"' : ""}>${lis}</${tag}>`;
}

function htmlTable(table: DocNode, dir: string, depth: number): string {
  const rows = kids(table);
  if (rows.length === 0) return "";
  const cells = (row: DocNode) =>
    kids(row)
      .map((c) => {
        const tag = c.type === "tableHeader" ? "th" : "td";
        return `<${tag}>${htmlItem(kids(c), depth)}</${tag}>`;
      })
      .join("");
  const rowHtml = (row: DocNode) => `<tr>${cells(row)}</tr>`;
  const first = rows[0] as DocNode;
  const headed = kids(first).length > 0 && kids(first).every((c) => c.type === "tableHeader");
  const body = (headed ? rows.slice(1) : rows).map(rowHtml).join("");
  return `<table${dir}>${headed ? `<thead>${rowHtml(first)}</thead>` : ""}${body === "" ? "" : `<tbody>${body}</tbody>`}</table>`;
}

function htmlNode(node: DocNode, dir: string, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  const a = attrsOf(node);
  switch (node.type) {
    case "paragraph":
      return `<p${dir}>${inlineHtml(node.content)}</p>`;
    case "heading": {
      const level = levelOf(a);
      return `<h${level}${dir}>${inlineHtml(node.content)}</h${level}>`;
    }
    case "bulletList":
      return htmlItems(kids(node), "ul", false, kids(node).map(() => dir), depth);
    case "orderedList":
      return htmlItems(kids(node), "ol", false, kids(node).map(() => dir), depth);
    case "taskList":
      return htmlItems(kids(node), "ul", true, kids(node).map(() => dir), depth);
    case "blockquote":
      return `<blockquote${dir}>${htmlBody(kids(node), depth)}</blockquote>`;
    case "callout": {
      const icon = escapeHtml(str(a.icon) ?? "💡");
      return `<aside class="callout"${dir}>${icon} ${htmlBody(kids(node), depth)}</aside>`;
    }
    case "codeBlock": {
      const lang = languageOf(a.language);
      return `<pre${dir}><code${lang ? ` class="language-${lang}"` : ""}>${escapeHtml(inlinePlain(node.content))}</code></pre>`;
    }
    case "horizontalRule":
      return `<hr${dir}>`;
    case "toggle": {
      const [summary, body] = kids(node);
      return `<details${dir}><summary>${inlineHtml(summary?.content)}</summary>${body ? kids(body).map((n) => htmlNode(n, "", depth + 1)).join("") : ""}</details>`;
    }
    case "columnList":
      return `<div class="columns"${dir}>${kids(node)
        .map((c) => `<div class="column">${kids(c).map((n) => htmlNode(n, "", depth + 1)).join("")}</div>`)
        .join("")}</div>`;
    case "column":
    case "toggleBody":
    case "listItem":
    case "taskItem":
    case "doc":
      return kids(node).map((n) => htmlNode(n, "", depth + 1)).join("");
    case "table":
      return htmlTable(node, dir, depth);
    case "image": {
      const url = str(a.url) ?? "";
      if (!isSafeImageSrc(url)) return "";
      const caption = str(a.caption) ?? "";
      return `<figure${dir}><img src="${escapeHtml(url)}" alt="${escapeHtml(str(a.alt) || caption)}">${caption === "" ? "" : `<figcaption>${escapeHtml(caption)}</figcaption>`}</figure>`;
    }
    case "equation": {
      const expr = str(a.expression) ?? "";
      return expr === "" ? "" : `<pre class="equation"${dir}>${escapeHtml(expr)}</pre>`;
    }
    case "island":
      return islandHtml(str(a.blockType) ?? "", a.content, a.props, dir);
    default:
      if (INLINE_NODES.has(node.type)) return inlineHtml([node]);
      return Array.isArray(node.content) ? kids(node).map((n) => htmlNode(n, "", depth + 1)).join("") : "";
  }
}

// ─── Blocks and pages ────────────────────────────────────────────────────────

const LIST_NODE: Readonly<Record<string, string>> = { bulletListItem: "bulletList", numberedListItem: "orderedList", checkListItem: "taskList" };

function listOf(b: CanonicalBlock): DocNode | undefined {
  const want = Object.hasOwn(LIST_NODE, b.type) ? LIST_NODE[b.type] : undefined;
  return want !== undefined && isNode(b.content) && b.content.type === want ? b.content : undefined;
}

function renderBlocks(blocks: StoredBlock[], format: "md" | "html"): string[] {
  // One read of one page: one budget of filler cells.
  const rows = oneFillerBudget(() => (Array.isArray(blocks) ? blocks : []).map(canonical));
  const out: string[] = [];
  let i = 0;
  while (i < rows.length) {
    const b = rows[i] as CanonicalBlock;
    const list = listOf(b);
    if (list) {
      // Consecutive rows of one list type are one list.
      const items: DocNode[] = [];
      const dirs: string[] = [];
      let j = i;
      while (j < rows.length && (rows[j] as CanonicalBlock).type === b.type) {
        const l = listOf(rows[j] as CanonicalBlock);
        if (!l) break;
        for (const item of kids(l)) {
          items.push(item);
          dirs.push(dirAttr((rows[j] as CanonicalBlock).direction));
        }
        j++;
      }
      if (format === "md") {
        out.push(mdList({ type: list.type, content: items }, 0));
      } else {
        const tag = list.type === "orderedList" ? "ol" : "ul";
        out.push(htmlItems(items, tag, list.type === "taskList", dirs, 0));
      }
      i = j;
      continue;
    }
    if (isIslandBlock(b)) {
      out.push(format === "md" ? islandMd(b.type, b.content, b.props) : islandHtml(b.type, b.content, b.props, dirAttr(b.direction)));
    } else {
      const node = nodeOf(b);
      out.push(format === "md" ? mdNode(node, 0) : htmlNode(node, dirAttr(b.direction), 0));
    }
    i++;
  }
  return out.filter((chunk) => chunk !== "");
}

/** Markdown of one block (a list row is a list of its own items). */
export function blockToMarkdown(block: StoredBlock): string {
  return renderBlocks([block], "md").join("\n\n");
}

/** HTML of one block: every text and attribute escaped, links only for safe targets, no style or handler from stored data. */
export function blockToHtml(block: StoredBlock): string {
  return renderBlocks([block], "html").join("\n");
}

/** Markdown of a page: blocks separated by one blank line, consecutive rows of one list type as one list. */
export function blocksToMarkdown(blocks: StoredBlock[]): string {
  return renderBlocks(blocks, "md").join("\n\n");
}

/** HTML of a page: one block per line, consecutive rows of one list type as one list. */
export function blocksToHtml(blocks: StoredBlock[]): string {
  return renderBlocks(blocks, "html").join("\n");
}

/** The text of a text block as the assistant tools write it, before the write-back check; null for a block that is not text of its own. */
function candidateText(b: CanonicalBlock): string | null {
  const node = nodeOf(b);
  const paragraphs = (nodes: DocNode[]) => nodes.filter((n) => n.type === "paragraph").map((n) => inlineToMarkdown(n.content ?? []));
  switch (b.type) {
    case "paragraph":
    case "heading":
      return inlineToMarkdown(node.content ?? []);
    case "bulletListItem":
    case "numberedListItem":
    case "checkListItem":
      return kids(node)
        .map((item) => paragraphs(kids(item)).join("\n\n"))
        .join("\n");
    case "quote":
    case "callout":
      return paragraphs(kids(node)).join("\n\n");
    case "codeBlock":
      return inlinePlain(node.content);
    case "equation":
      return str(attrsOf(node).expression) ?? "";
    default:
      return null;
  }
}

/** The stored `content` a tool writes back for `text`: `{text}`, and `checked` for a check row. */
function writeBackContent(b: CanonicalBlock, text: string): Rec {
  if (b.type !== "checkListItem") return { text };
  const item = kids(nodeOf(b))[0];
  return { text, checked: item !== undefined && attrsOf(item).checked === true };
}

/** The marks the Markdown writer may lose when it cannot spell them or has to move whitespace out of them. */
const LOSSY_MARKS: ReadonlySet<string> = new Set(["bold", "italic", "strike", "code"]);

/**
 * A document without the marks the Markdown writer is documented to lose
 * (bold, italic, strike, code), with neighbouring text that then has the same
 * marks merged (whitespace may move across a mark edge). Links, mentions and
 * every other node and attribute stay: two documents that are equal under this
 * differ at most in those four marks.
 */
function withoutLossyMarks(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const v = withoutLossyMarks(item, depth + 1);
      const last = out[out.length - 1];
      if (isRec(v) && v.type === "text" && isRec(last) && last.type === "text" && JSON.stringify(v.marks ?? []) === JSON.stringify(last.marks ?? [])) {
        out[out.length - 1] = { ...last, text: `${str(last.text) ?? ""}${str(v.text) ?? ""}` };
      } else {
        out.push(v);
      }
    }
    return out;
  }
  if (!isRec(value)) return value;
  const out: Rec = {};
  for (const [key, v] of Object.entries(value)) {
    if (key === "marks" && Array.isArray(v)) {
      const kept = v.filter((m) => !(isRec(m) && typeof m.type === "string" && LOSSY_MARKS.has(m.type)));
      if (kept.length > 0) out.marks = kept;
    } else {
      out[key] = withoutLossyMarks(v, depth + 1);
    }
  }
  return out;
}

/**
 * The `{text}` the assistant tools read and write back for a block: the inline
 * Markdown of its one run of text, with no block prefix (`##`, `-`, `>`), for
 * paragraph, heading, list rows, quote and callout (their paragraphs joined by
 * a blank line), and the raw text of a code block or an equation.
 *
 * Null unless that text is the whole block. The text is checked by
 * construction: it is written back through `normalizeBlock` and the result
 * must equal the block's own normalisation. The only differences allowed are
 * bold, italic, strike and code marks the writer cannot spell and whitespace
 * that moves across such a mark's edge (the documented classes of
 * markdown-write.ts). A mention or a link the writer cannot spell (an id with
 * a dot, a label with a bracket, an unsafe or spaced href, an unsupported kind
 * or extra attributes) is a reference the write-back would destroy: the result
 * is null and the caller uses the rich form. So is anything else that
 * differs: a quote or callout with a child that is not a paragraph, a list row
 * with several items or a nested list, a divider, table, toggle, columns,
 * image or island. The export (`blockToMarkdown`) still writes such a mention
 * as `@label` and such a link as its text.
 */
export function blockInlineMarkdown(block: StoredBlock): string | null {
  const b = canonical(block);
  if (isIslandBlock(b)) return null;
  const text = candidateText(b);
  if (text === null) return null;
  // Read back as the caller's input it is (escapes, one list item per row), not as a stored row.
  const back = normalizeInput({ id: b.id, type: b.type, content: writeBackContent(b, text), props: b.props, direction: b.direction });
  // Equal as values: the written-back block comes out of the stored form, whose keys are in the schema's order, not the reader's.
  const same = (x: CanonicalBlock, y: CanonicalBlock) => deepEqual({ ...x, content: withoutLossyMarks(x.content) }, { ...y, content: withoutLossyMarks(y.content) });
  return same(back, b) ? text : null;
}

// ─── Mentions ────────────────────────────────────────────────────────────────

type Mention = { kind: "page" | "task" | "user"; id: string };

const KINDS: ReadonlySet<string> = new Set(["page", "task", "user"]);

function asKind(value: unknown): Mention["kind"] | undefined {
  return typeof value === "string" && KINDS.has(value) ? (value as Mention["kind"]) : undefined;
}

/** A mention from a mention node: the editor's `kind`/`id`, or the older `entityType`/`entityId` or `pageId`. */
function mentionOfNode(node: Rec): Mention | undefined {
  if (node.type !== "mention" && node.type !== "pageMention") return undefined;
  const attrs = isRec(node.attrs) ? node.attrs : {};
  const kind = asKind(attrs.kind);
  const id = str(attrs.id);
  if (kind && id) return { kind, id };
  const entityKind = asKind(attrs.entityType);
  const entityId = str(attrs.entityId);
  if (entityKind && entityId) return { kind: entityKind, id: entityId };
  const pageId = str(attrs.pageId);
  if (pageId) return { kind: "page", id: pageId };
  // Without a kind, a pageMention is a page and the editor's mention is a user (its default kind).
  if (attrs.kind === undefined && attrs.entityType === undefined && id) return { kind: node.type === "pageMention" ? "page" : "user", id };
  return undefined;
}

/** Mention nodes inside an island's content, as page-backlink.service.ts scanned them: through arrays and `content`. */
function scanContent(value: unknown, out: Mention[], depth: number): void {
  if (depth > MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const v of value) scanContent(v, out, depth + 1);
  } else if (isRec(value)) {
    const m = mentionOfNode(value);
    if (m) out.push(m);
    if (value.content !== undefined) scanContent(value.content, out, depth + 1);
  }
}

function islandMentions(blockType: string, content: unknown, props: unknown, out: Mention[]): void {
  const c = isRec(content) ? content : {};
  const p = isRec(props) ? props : {};
  if (blockType === "pageMention") {
    for (const id of [str(c.pageId), str(p.pageId)]) if (id) out.push({ kind: "page", id });
  } else if (blockType === "taskMention") {
    for (const id of [str(c.taskId), str(p.taskId)]) if (id) out.push({ kind: "task", id });
  }
  scanContent(content, out, 0);
}

function nodeMentions(node: DocNode, out: Mention[], depth: number): void {
  if (depth > MAX_DEPTH) return;
  const m = mentionOfNode(node);
  if (m) out.push(m);
  if (node.type === "island") {
    const a = attrsOf(node);
    islandMentions(str(a.blockType) ?? "", a.content, a.props, out);
    return;
  }
  for (const child of kids(node)) nodeMentions(child, out, depth + 1);
}

/** Each distinct mention of a block once per (kind, id), in document order. */
export function blockMentions(block: StoredBlock): Mention[] {
  const b = canonical(block);
  const found: Mention[] = [];
  if (isIslandBlock(b)) islandMentions(b.type, b.content, b.props, found);
  else if (isNode(b.content)) nodeMentions(b.content, found, 0);
  const seen = new Set<string>();
  return found.filter((m) => {
    const key = `${m.kind}\u0000${m.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ─── Direction ───────────────────────────────────────────────────────────────

/** Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan, Mandaic, Arabic extensions and the Arabic presentation forms. */
const RTL_RANGE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LETTER = /\p{L}/u;

/**
 * The stored direction when it is `ltr` or `rtl`; otherwise the direction of
 * the first strong character of the block's text: a Hebrew or Arabic letter
 * (`rtl`), any other letter (`ltr`); digits, punctuation and spaces are
 * skipped; no letter at all is `auto`.
 */
export function detectBlockDirection(block: StoredBlock): "auto" | "ltr" | "rtl" {
  const b = canonical(block);
  if (b.direction === "ltr" || b.direction === "rtl") return b.direction;
  for (const ch of blockPlainText(block)) {
    if (!LETTER.test(ch)) continue;
    return RTL_RANGE.test(ch) ? "rtl" : "ltr";
  }
  return "auto";
}
