/**
 * Pasted Markdown becomes formatted blocks (spec 079 T034).
 *
 * It applies to a paste of plain text: one whose clipboard has no HTML, or
 * whose HTML is plain text in disguise (a code editor or a terminal wraps the
 * text in spans and divs that only colour it). Shift-paste keeps the text as
 * it is. Inside a code block the text is never read as Markdown (ProseMirror
 * does not ask the parser there).
 *
 * The block reader understands headings (levels 1 to 4; deeper ones are level
 * 4), fenced code, horizontal rules, block quotes, bullet, numbered and task
 * lists nested by indentation, and paragraphs (their lines are joined by line
 * breaks). Inline text goes through the package's reader (`parseInlineMarkdown`);
 * a link whose target `isLinkHref` refuses keeps its text without the link.
 * Nothing here makes an island: what is pasted is text.
 *
 * The slice it produces then passes through the id plugin's `transformPasted`
 * like any other paste, so pasted blocks get new ids.
 */
import { Extension } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Schema } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { isLinkHref, parseInlineMarkdown } from "@axon/page-doc";
import type { DocNode } from "@axon/page-doc";

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;

type ListKind = "bulletList" | "orderedList" | "taskList";
type Item = { indent: number; kind: ListKind; checked: boolean; text: string };

/** Inline Markdown as text nodes, with links the page may hold. */
function inline(text: string): DocNode[] {
  return parseInlineMarkdown(text).map((node) => {
    if (node.marks === undefined) return node;
    const marks = node.marks.filter((mark) => mark.type !== "link" || isLinkHref(mark.attrs?.href));
    if (marks.length === node.marks.length) return node;
    return marks.length > 0 ? { ...node, marks } : { type: node.type, ...(node.text === undefined ? {} : { text: node.text }), ...(node.attrs === undefined ? {} : { attrs: node.attrs }) };
  });
}

function paragraph(lines: string[]): DocNode {
  const content = inline(lines.join("\n"));
  return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
}

function indentOf(raw: string): number {
  let width = 0;
  for (const ch of raw) width += ch === "\t" ? 4 : 1;
  return width;
}

function listItem(item: Item, nested: DocNode[]): DocNode {
  const body: DocNode[] = [paragraph([item.text]), ...nested];
  return item.kind === "taskList" ? { type: "taskItem", attrs: { checked: item.checked }, content: body } : { type: "listItem", content: body };
}

/** Consecutive items as lists: one list per run of the same kind at one indentation, deeper items nested in the item before them. */
function buildLists(items: Item[]): DocNode[] {
  const lists: DocNode[] = [];
  let i = 0;
  while (i < items.length) {
    const first = items[i];
    if (first === undefined) break;
    const { indent, kind } = first;
    const children: DocNode[] = [];
    while (i < items.length) {
      const item = items[i];
      if (item === undefined || item.indent !== indent || item.kind !== kind) break;
      i += 1;
      const deeper: Item[] = [];
      while (i < items.length) {
        const next = items[i];
        if (next === undefined || next.indent <= indent) break;
        deeper.push(next);
        i += 1;
      }
      children.push(listItem(item, buildLists(deeper)));
    }
    if (children.length === 0) {
      // An item less indented than the list it follows starts a list of its own.
      i += 1;
      lists.push({ type: first.kind, content: [listItem(first, [])] });
      continue;
    }
    lists.push({ type: kind, content: children });
  }
  return lists;
}

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line);
}

/** Markdown text as top-level document nodes. */
export function markdownBlocks(text: string): DocNode[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: DocNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "```";
      const language = fence[2] ?? "";
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith(marker)) {
        code.push(lines[i] ?? "");
        i += 1;
      }
      i += 1;
      const body = code.join("\n");
      blocks.push({
        type: "codeBlock",
        ...(language === "" ? {} : { attrs: { language } }),
        ...(body === "" ? {} : { content: [{ type: "text", text: body }] }),
      });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = Math.min((heading[1] ?? "#").length, 4);
      const content = inline(heading[2] ?? "");
      blocks.push({ type: "heading", attrs: { level }, ...(content.length > 0 ? { content } : {}) });
      i += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: "horizontalRule" });
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const match = QUOTE.exec(lines[i] ?? "");
        if (match === null) break;
        quoted.push(match[1] ?? "");
        i += 1;
      }
      const inner = markdownBlocks(quoted.join("\n"));
      blocks.push({ type: "blockquote", content: inner.length > 0 ? inner : [{ type: "paragraph" }] });
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const items: Item[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const match = LIST_ITEM.exec(current);
        if (match === null) {
          // A line indented under an item continues its text; anything else ends the list.
          const last = items[items.length - 1];
          if (last !== undefined && current.trim() !== "" && indentOf(/^\s*/.exec(current)?.[0] ?? "") > last.indent) {
            last.text = `${last.text}\n${current.trim()}`;
            i += 1;
            continue;
          }
          break;
        }
        const marker = match[2] ?? "-";
        const box = match[3];
        const kind: ListKind = box !== undefined ? "taskList" : /\d/.test(marker) ? "orderedList" : "bulletList";
        items.push({ indent: indentOf(match[1] ?? ""), kind, checked: box === "x" || box === "X", text: match[4] ?? "" });
        i += 1;
      }
      blocks.push(...buildLists(items));
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (current.trim() === "" || (para.length > 0 && startsBlock(current))) break;
      para.push(current);
      i += 1;
    }
    blocks.push(paragraph(para));
  }
  return blocks;
}

/**
 * The paste as a slice, or null to leave the text to the default. One
 * paragraph is pasted into the line the cursor is in; anything else arrives
 * as whole blocks.
 */
export function markdownSlice(schema: Schema, text: string): Slice | null {
  const blocks = markdownBlocks(text);
  if (blocks.length === 0) return null;
  let fragment: Fragment;
  try {
    fragment = Fragment.fromJSON(schema, blocks);
    fragment.forEach((node) => node.check());
  } catch {
    return null;
  }
  const only = fragment.childCount === 1 ? fragment.firstChild : null;
  if (only !== null && only.type.name === "paragraph") return new Slice(fragment, 1, 1);
  return new Slice(fragment, 0, 0);
}

/** Text as it is: one paragraph per line, no formatting (what ProseMirror does with plain text). */
export function plainSlice(schema: Schema, text: string): Slice {
  const paragraphType = schema.nodes.paragraph;
  if (paragraphType === undefined) return Slice.empty;
  const lines = text.split(/(?:\r\n?|\n)+/);
  const fragment = Fragment.fromArray(lines.map((line) => paragraphType.create(null, line === "" ? null : schema.text(line))));
  return new Slice(fragment, 1, 1);
}

/** Elements that only wrap or colour text: HTML made of these and nothing else carries no structure. */
const DISGUISE_TAGS: ReadonlySet<string> = new Set(["HTML", "HEAD", "BODY", "META", "STYLE", "TITLE", "DIV", "SPAN", "P", "BR", "PRE", "FONT", "CODE"]);

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Whether an element's inline style formats its text: weight, italics,
 * underline or strike. Colour, font and size do not (a code editor's copy
 * carries those).
 */
function formatsText(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return false;
  const { style } = element;
  const weight = style.fontWeight.trim().toLowerCase();
  if (weight === "bold" || weight === "bolder" || (/^\d+$/.test(weight) && Number(weight) >= 600)) return true;
  const slant = style.fontStyle.trim().toLowerCase();
  if (slant === "italic" || slant.startsWith("oblique")) return true;
  const decoration = `${style.textDecoration} ${style.textDecorationLine}`.toLowerCase();
  return decoration.includes("underline") || decoration.includes("line-through");
}

/** Whether clipboard HTML is the plain text in disguise: only wrapping elements without formatting, and the same text. */
export function isPlainTextInDisguise(html: string, text: string): boolean {
  if (text.trim() === "") return false;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  for (const element of Array.from(parsed.querySelectorAll("*"))) {
    if (!DISGUISE_TAGS.has(element.tagName) || formatsText(element)) return false;
  }
  for (const element of Array.from(parsed.querySelectorAll("style, title, head"))) element.remove();
  return squash(parsed.body.textContent ?? "") === squash(text);
}

export const markdownPasteKey = new PluginKey("pageDocMarkdownPaste");

export const markdownPaste = Extension.create({
  name: "pageDocMarkdownPaste",

  addProseMirrorPlugins() {
    // Set while a disguised HTML paste is replayed as text: Markdown applies although ProseMirror marks it plain.
    let replaying = false;
    return [
      new Plugin({
        key: markdownPasteKey,
        props: {
          clipboardTextParser(text, _context, plain, view) {
            if (plain && !replaying) return plainSlice(view.state.schema, text);
            return markdownSlice(view.state.schema, text) ?? plainSlice(view.state.schema, text);
          },
          handlePaste(view, event) {
            if (!view.editable || replaying) return false;
            const data = event.clipboardData;
            if (data === null) return false;
            if (data.files !== undefined && data.files.length > 0) return false;
            const html = data.getData("text/html");
            const text = data.getData("text/plain");
            if (html === "" || text === "" || !isPlainTextInDisguise(html, text)) return false;
            replaying = true;
            try {
              view.pasteText(text);
            } finally {
              replaying = false;
            }
            return true;
          },
        },
      }),
    ];
  },
});
