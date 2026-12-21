"use client";

/**
 * Pure read-only block renderer for public published pages (spec 078 T217,
 * spec 079 task 8).
 *
 * The API sends canonical blocks (`content` is one document node, the
 * attributes that live in `props` are there); a block in any older shape is
 * accepted too, because every block goes through `normalizeBlock` of
 * `@axon/page-doc` before it is drawn.
 *
 * Security invariants:
 * - Reads ONLY `id`, `type`, `content`, `props`, `parent`, `order` (via
 *   `PublicBlock`).
 * - Never injects raw HTML from stored text (pure React elements only): text
 *   and attributes go through React, which escapes them.
 * - A link becomes an anchor only when its target passes the package's
 *   `isSafeHref` (http(s), mailto, tel, relative paths, #anchors; never
 *   javascript:, data:, vbscript: ...) and carries `rel="noopener noreferrer"`;
 *   an image source only when it passes `isSafeImageSrc` (http(s) or a
 *   root-relative path). Bookmarks allow ONLY `http:`, `https:`, and `mailto:`.
 * - Any block type not explicitly handled renders nothing (`null`), as does a
 *   placeholder (a block the API hid: content `null`).
 * - A mention is plain text, never a link.
 * - Makes zero network requests and zero member-only queries.
 *
 * The package is imported by file, not through its index: the index also loads
 * the editor (Tiptap, Yjs), which a public reader must not download.
 */
import React from "react";
import { CheckSquare, ExternalLink, List, Square } from "lucide-react";
import { normalizeBlock } from "@axon/page-doc/dist/normalize.js";
import { oneFillerBudget } from "@axon/page-doc/dist/table-repair.js";
import { blockPlainText, isSafeHref, isSafeImageSrc } from "@axon/page-doc/dist/read.js";
import type { CanonicalBlock, DocNode } from "@axon/page-doc";
import {
  sanitizeImageUrl,
  sanitizeLinkUrl,
  type PublicBlock,
} from "../../lib/public-page";

// Maps, not objects: a stored value such as "constructor" must not find a
// property inherited from Object.prototype.
const CALLOUT_COLORS: ReadonlyMap<string, string> = new Map([
  ["blue", "bg-info/10 border-info/30"],
  ["green", "bg-success/10 border-success/30"],
  ["yellow", "bg-warning/10 border-warning/30"],
  ["red", "bg-danger/10 border-danger/30"],
  ["purple", "bg-accent/10 border-accent/30"],
]);
const DEFAULT_CALLOUT_COLOR = "bg-info/10 border-info/30";

const HEADING_STYLES: ReadonlyMap<number, string> = new Map([
  [1, "text-3xl font-bold tracking-tight mt-6 mb-2"],
  [2, "text-2xl font-semibold tracking-tight mt-5 mb-2"],
  [3, "text-xl font-semibold mt-4 mb-1.5"],
  [4, "text-lg font-medium mt-3 mb-1"],
]);

const MAX_DEPTH = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function kids(node: DocNode): DocNode[] {
  return Array.isArray(node.content) ? node.content.filter((c): c is DocNode => isRecord(c) && typeof c.type === "string") : [];
}

function attrsOf(node: DocNode): Record<string, unknown> {
  return isRecord(node.attrs) ? node.attrs : {};
}

function clampLevel(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : 2;
  return Math.min(Math.max(Math.round(n), 1), 4);
}

/** The characters of a node, a hard break as a newline. */
function collectText(node: DocNode, depth = 0): string {
  if (depth > MAX_DEPTH) return "";
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  if (node.type === "hardBreak") return "\n";
  return kids(node).map((c) => collectText(c, depth + 1)).join("");
}

// ─── Inline ──────────────────────────────────────────────────────────────────

type Mark = NonNullable<DocNode["marks"]>[number];

const EXTERNAL_RE = /^(?:https?:)?\/\//i;

function renderMarks(text: string, marks: Mark[] | undefined, keyPrefix: string): React.ReactNode {
  if (!Array.isArray(marks) || marks.length === 0) return text;
  let el: React.ReactNode = text;
  marks.forEach((mark, idx) => {
    if (!isRecord(mark) || typeof mark.type !== "string") return;
    const key = `${keyPrefix}-m${idx}`;
    switch (mark.type) {
      case "bold":
        el = <strong key={key} className="font-semibold text-text">{el}</strong>;
        break;
      case "italic":
        el = <em key={key} className="italic">{el}</em>;
        break;
      case "strike":
        el = <s key={key} className="line-through text-text-muted">{el}</s>;
        break;
      case "underline":
        el = <u key={key} className="underline">{el}</u>;
        break;
      case "code":
        el = (
          <code
            key={key}
            className="px-1.5 py-0.5 rounded bg-surface-2 border border-border font-mono text-[0.875em] text-text"
          >
            {el}
          </code>
        );
        break;
      case "link": {
        const raw = mark.attrs?.["href"];
        if (typeof raw === "string" && isSafeHref(raw)) {
          el = (
            <a
              key={key}
              href={raw}
              target={EXTERNAL_RE.test(raw) ? "_blank" : undefined}
              rel="noopener noreferrer nofollow"
              className="text-accent underline underline-offset-2 hover:text-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-sm"
            >
              {el}
            </a>
          );
        }
        break;
      }
      default:
        break;
    }
  });
  return el;
}

function mentionLabel(node: DocNode): string {
  const a = attrsOf(node);
  const label = typeof a["label"] === "string" ? a["label"] : typeof a["name"] === "string" ? a["name"] : "";
  return label;
}

function renderInline(nodes: DocNode[], keyPrefix: string): React.ReactNode[] {
  return nodes.map((n, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (n.type) {
      case "text":
        return <React.Fragment key={key}>{renderMarks(typeof n.text === "string" ? n.text : "", n.marks, key)}</React.Fragment>;
      case "hardBreak":
        return <br key={key} />;
      case "mention":
      case "pageMention": {
        // A mention is text, never a link: what it points at is not public.
        const label = mentionLabel(n);
        return label ? <span key={key} className="text-accent">@{label}</span> : null;
      }
      default:
        return null;
    }
  });
}

// ─── Blocks ──────────────────────────────────────────────────────────────────

const PARAGRAPH_CLASS = "text-sm md:text-base text-text leading-relaxed whitespace-pre-wrap";

function ratioToGridTemplate(ratio: unknown, columnCount: number): string {
  if (typeof ratio === "string" && SAFE_RATIO_RE.test(ratio)) {
    const parts = ratio.split(":");
    if (parts.length === columnCount) {
      return parts.map((n) => `${n}fr`).join(" ");
    }
  }
  return `repeat(${Math.max(columnCount, 1)}, minmax(0, 1fr))`;
}

const SAFE_RATIO_RE = /^[1-9](?::[1-9]){1,3}$/;

function renderBookmark(content: unknown, props: Record<string, unknown>, key: string): React.ReactNode {
  const candidate =
    props["url"] ??
    (isRecord(content) ? content["url"] : null) ??
    (typeof content === "string" ? content : null);
  const safeHref = sanitizeLinkUrl(candidate);
  if (!safeHref) return null;
  const label =
    (isRecord(content) && typeof content["text"] === "string" && content["text"]) ||
    (typeof props["title"] === "string" && props["title"]) ||
    safeHref;
  return (
    <a
      key={key}
      href={safeHref}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg border border-border bg-surface hover:border-accent/50 transition-colors no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <span className="text-sm text-text truncate">{label}</span>
      <ExternalLink size={14} className="text-text-muted flex-shrink-0" aria-hidden="true" />
    </a>
  );
}

/** The image source to draw: http(s) (normalised) or a root-relative path, else null. */
function safeImageSource(raw: unknown): string | null {
  if (typeof raw !== "string" || !isSafeImageSrc(raw)) return null;
  return raw.startsWith("/") ? raw : sanitizeImageUrl(raw);
}

/** The children of a list item or table cell: paragraphs run inline, other blocks as they are. */
function renderItemBody(children: DocNode[], keyPrefix: string, depth: number): React.ReactNode[] {
  return children.map((child, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (child.type === "paragraph") {
      return (
        <span key={key} className="block whitespace-pre-wrap">
          {renderInline(kids(child), key)}
        </span>
      );
    }
    return renderNode(child, key, depth + 1);
  });
}

function renderList(list: DocNode, key: string, depth: number): React.ReactNode {
  const items = kids(list);
  if (items.length === 0) return null;
  if (list.type === "taskList") {
    return (
      <ul key={key} className="space-y-1.5 text-sm md:text-base text-text">
        {items.map((item, idx) => {
          const checked = attrsOf(item)["checked"] === true;
          return (
            <li key={`${key}-${idx}`} className="flex items-start gap-2">
              <span
                className="mt-0.5 flex-shrink-0 text-text-muted"
                aria-label={checked ? "Completed" : "Not completed"}
                role="img"
              >
                {checked ? <CheckSquare size={16} className="text-accent" /> : <Square size={16} />}
              </span>
              <span className={checked ? "line-through text-text-muted min-w-0" : "text-text min-w-0"}>
                {renderItemBody(kids(item), `${key}-${idx}`, depth)}
              </span>
            </li>
          );
        })}
      </ul>
    );
  }
  const ordered = list.type === "orderedList";
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag
      key={key}
      className={`${ordered ? "list-decimal" : "list-disc"} pl-6 space-y-1 text-sm md:text-base text-text`}
    >
      {items.map((item, idx) => (
        <li key={`${key}-${idx}`}>{renderItemBody(kids(item), `${key}-${idx}`, depth)}</li>
      ))}
    </Tag>
  );
}

function renderTable(table: DocNode, key: string, depth: number): React.ReactNode {
  const rows = kids(table);
  if (rows.length === 0) return null;
  const cells = (row: DocNode, ri: number) =>
    kids(row).map((cell, ci) =>
      cell.type === "tableHeader" ? (
        <th key={`${key}-${ri}-${ci}`} className="px-3 py-2 text-xs font-medium text-text-muted">
          {renderItemBody(kids(cell), `${key}-${ri}-${ci}`, depth)}
        </th>
      ) : (
        <td key={`${key}-${ri}-${ci}`} className="px-3 py-2 text-text">
          {renderItemBody(kids(cell), `${key}-${ri}-${ci}`, depth)}
        </td>
      ),
    );
  const first = rows[0] as DocNode;
  const headed = kids(first).length > 0 && kids(first).every((c) => c.type === "tableHeader");
  const bodyRows = headed ? rows.slice(1) : rows;
  return (
    <div key={key} className="overflow-x-auto border border-border rounded-lg">
      <table className="w-full text-sm text-left">
        {headed && (
          <thead>
            <tr className="border-b border-border bg-surface-2">{cells(first, 0)}</tr>
          </thead>
        )}
        <tbody>
          {bodyRows.map((row, ri) => (
            <tr key={`${key}-r${ri}`} className="border-b border-border last:border-0">
              {cells(row, ri + 1)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderChildren(nodes: DocNode[], keyPrefix: string, depth: number): React.ReactNode[] {
  return nodes.map((n, idx) => renderNode(n, `${keyPrefix}-${idx}`, depth + 1));
}

/** One document node as React. `id` is set on a top-level heading, which the table of contents links to. */
function renderNode(node: DocNode, key: string, depth: number, id?: string): React.ReactNode {
  if (depth > MAX_DEPTH || !isRecord(node) || typeof node.type !== "string") return null;
  const a = attrsOf(node);
  switch (node.type) {
    case "paragraph": {
      const inline = kids(node);
      if (inline.length === 0) return null;
      return (
        <p key={key} className={PARAGRAPH_CLASS}>
          {renderInline(inline, key)}
        </p>
      );
    }
    case "heading": {
      if (collectText(node) === "") return null;
      const level = clampLevel(a["level"]);
      const cls = `${HEADING_STYLES.get(level) ?? HEADING_STYLES.get(2)} text-text`;
      const inner = renderInline(kids(node), key);
      if (level === 1) return <h1 key={key} id={id} className={cls}>{inner}</h1>;
      if (level === 2) return <h2 key={key} id={id} className={cls}>{inner}</h2>;
      if (level === 3) return <h3 key={key} id={id} className={cls}>{inner}</h3>;
      return <h4 key={key} id={id} className={cls}>{inner}</h4>;
    }
    case "bulletList":
    case "orderedList":
    case "taskList":
      return renderList(node, key, depth);
    case "blockquote": {
      if (collectText(node) === "") return null;
      return (
        <blockquote
          key={key}
          className="border-l-4 border-accent pl-4 py-2 text-sm md:text-base text-text italic space-y-2"
        >
          {renderChildren(kids(node), key, depth)}
        </blockquote>
      );
    }
    case "callout": {
      if (collectText(node) === "") return null;
      const rawIcon = a["icon"];
      const icon = typeof rawIcon === "string" && rawIcon.trim() ? rawIcon : "💡";
      const colorKey = typeof a["color"] === "string" ? a["color"] : "blue";
      const colorCls = CALLOUT_COLORS.get(colorKey) ?? DEFAULT_CALLOUT_COLOR;
      return (
        <div key={key} className={`flex gap-3 rounded-lg border p-4 ${colorCls}`}>
          <span className="text-lg flex-shrink-0" aria-hidden="true">
            {icon}
          </span>
          <div className="flex-1 min-w-0 space-y-2">{renderChildren(kids(node), key, depth)}</div>
        </div>
      );
    }
    case "codeBlock": {
      const language = typeof a["language"] === "string" && a["language"].trim() ? a["language"].trim() : "plaintext";
      return (
        <div key={key} className="rounded-lg border border-border bg-surface overflow-hidden">
          <div className="px-3 py-1.5 border-b border-border bg-surface-2 text-[11px] font-mono text-text-muted">
            {language}
          </div>
          <pre className="px-4 py-3 text-sm text-text font-mono whitespace-pre-wrap overflow-x-auto">
            <code>{collectText(node)}</code>
          </pre>
        </div>
      );
    }
    case "horizontalRule":
      return <hr key={key} className="border-border my-4" />;
    case "image": {
      const safeSrc = safeImageSource(a["url"]);
      if (!safeSrc) return null;
      const alt = typeof a["alt"] === "string" ? a["alt"] : "";
      const rawWidth = a["width"];
      const width = typeof rawWidth === "number" && Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : undefined;
      return (
        <figure key={key} className="my-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={safeSrc}
            alt={alt}
            style={width ? { maxWidth: width } : undefined}
            className="rounded-lg max-w-full h-auto border border-border"
          />
          {alt && <figcaption className="text-xs text-text-muted mt-1.5">{alt}</figcaption>}
        </figure>
      );
    }
    case "table":
      return renderTable(node, key, depth);
    case "toggle": {
      const [summaryNode, bodyNode] = kids(node);
      const summary = summaryNode ? collectText(summaryNode) : "";
      const body = bodyNode ? kids(bodyNode) : [];
      const rendered = body.map((n, idx) => renderNode(n, `${key}-b${idx}`, depth + 1)).filter((n) => n !== null);
      if (!summary && rendered.length === 0) return null;
      return (
        <details key={key} className="rounded-lg border border-border bg-surface group">
          <summary className="px-4 py-2.5 text-sm font-medium text-text cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg">
            {summaryNode && summary ? renderInline(kids(summaryNode), `${key}-s`) : "Details"}
          </summary>
          {rendered.length > 0 && (
            <div className="px-4 pb-4 pt-1 space-y-3 border-t border-border">
              {rendered.map((r, idx) => (
                <div key={idx}>{r}</div>
              ))}
            </div>
          )}
        </details>
      );
    }
    case "columnList": {
      const columns = kids(node);
      if (columns.length === 0) return null;
      return (
        <div key={key} className="grid gap-4" style={{ gridTemplateColumns: ratioToGridTemplate(a["ratio"], columns.length) }}>
          {columns.map((col, ci) => (
            <div key={ci} className="space-y-3 min-w-0">
              {kids(col).map((n, ni) => {
                const rendered = renderNode(n, `${key}-c${ci}-${ni}`, depth + 1);
                return rendered ? <div key={ni}>{rendered}</div> : null;
              })}
            </div>
          ))}
        </div>
      );
    }
    case "equation": {
      const expression = typeof a["expression"] === "string" ? a["expression"] : "";
      if (!expression) return null;
      return (
        <div
          key={key}
          className="px-4 py-3 bg-surface-2 border border-border rounded-lg font-mono text-sm text-text text-center overflow-x-auto"
        >
          {expression}
        </div>
      );
    }
    case "island": {
      // An island nested in a toggle or a column: the API sends only a bookmark's address and label.
      if (a["blockType"] !== "bookmark") return null;
      return renderBookmark(a["content"], isRecord(a["props"]) ? a["props"] : {}, key);
    }
    default:
      return null;
  }
}

// ─── Top-level blocks ────────────────────────────────────────────────────────

/** Types drawn from a document node. Everything else (but bookmark and table of contents) renders nothing. */
const NODE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "callout",
  "codeBlock",
  "divider",
  "image",
  "table",
  "toggle",
  "equation",
  "columnList",
]);

const LIST_ROW_TYPES: ReadonlySet<string> = new Set(["bulletListItem", "numberedListItem", "checkListItem"]);

/** Rows that carry no content of their own when the API hid them (content null); an image or a divider can have none and still be drawn. */
const MAY_HAVE_NO_CONTENT: ReadonlySet<string> = new Set(["image", "divider"]);

const canonicalCache = new WeakMap<PublicBlock, CanonicalBlock>();

function canonicalOf(block: PublicBlock): CanonicalBlock {
  const cached = canonicalCache.get(block);
  if (cached) return cached;
  const canonical = normalizeBlock({ id: block.id, type: block.type, content: block.content, props: block.props });
  canonicalCache.set(block, canonical);
  return canonical;
}

/** The block's node with the props the node has no attribute for put back as attributes, so the node renderer reads one place. */
function liftedNode(b: CanonicalBlock): DocNode {
  const node: DocNode = isRecord(b.content) && typeof b.content["type"] === "string" ? (b.content as DocNode) : { type: "paragraph" };
  const lifted: Record<string, unknown> = {};
  if (b.type === "heading" && b.props["level"] !== undefined) lifted["level"] = b.props["level"];
  if (b.type === "codeBlock" && b.props["language"] !== undefined) lifted["language"] = b.props["language"];
  if (b.type === "callout") {
    if (b.props["icon"] !== undefined) lifted["icon"] = b.props["icon"];
    if (b.props["color"] !== undefined) lifted["color"] = b.props["color"];
  }
  if (b.type === "image") {
    for (const key of ["url", "alt", "width"]) if (b.props[key] !== undefined) lifted[key] = b.props[key];
  }
  if (b.type === "columnList" && b.props["ratio"] !== undefined) lifted["ratio"] = b.props["ratio"];
  return Object.keys(lifted).length > 0 ? { ...node, attrs: { ...attrsOf(node), ...lifted } } : node;
}

/** The list a list row holds, or null for a row that holds none (a hidden one). */
function listOf(block: PublicBlock): DocNode | null {
  if (!LIST_ROW_TYPES.has(block.type) || block.content === null || block.content === undefined) return null;
  const node = liftedNode(canonicalOf(block));
  return node.type === "bulletList" || node.type === "orderedList" || node.type === "taskList" ? node : null;
}

function isHidden(block: PublicBlock): boolean {
  return (block.content === null || block.content === undefined) && !MAY_HAVE_NO_CONTENT.has(block.type);
}

function plainOf(block: PublicBlock): string {
  return blockPlainText({ id: block.id, type: block.type, content: block.content, props: block.props });
}

function renderSingleBlock(block: PublicBlock, allBlocks: readonly PublicBlock[]): React.ReactNode {
  if (block.type === "bookmark") return renderBookmark(block.content, block.props, block.id);

  if (block.type === "tableOfContents") {
    const headings = allBlocks.filter((b) => b.type === "heading" && plainOf(b).trim().length > 0);
    if (headings.length === 0) return null;
    return (
      <nav aria-label="Table of contents" className="rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2 mb-2.5 text-sm font-medium text-text">
          <List size={15} className="text-text-muted" aria-hidden="true" />
          <span>Table of Contents</span>
        </div>
        <ul className="space-y-1">
          {headings.map((h) => {
            const level = clampLevel(canonicalOf(h).props["level"]);
            return (
              <li key={h.id} style={{ paddingLeft: `${(level - 1) * 12}px` }}>
                <a
                  href={`#${h.id}`}
                  className="text-sm text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-sm"
                >
                  {plainOf(h)}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
    );
  }

  if (!NODE_BLOCK_TYPES.has(block.type) || isHidden(block)) return null;
  if (block.type === "divider") return <hr className="border-border my-4" />;
  return renderNode(liftedNode(canonicalOf(block)), block.id, 0, block.type === "heading" ? block.id : undefined);
}

export function PublicBlockRenderer({ blocks }: { blocks: readonly PublicBlock[] }) {
  // One read of one page: every block is read on one budget of filler cells (`FILLER_BUDGET`), in the order of the
  // page, before any is drawn. Each is read once (`canonicalCache`), so drawing again costs a lookup for each.
  oneFillerBudget(() => blocks.forEach(canonicalOf));
  const byId = new Set(blocks.map((b) => b.id));
  const childrenMap = new Map<string | null, PublicBlock[]>();

  for (const block of blocks) {
    const parentKey = block.parent && byId.has(block.parent) && block.parent !== block.id
      ? block.parent
      : null;
    const list = childrenMap.get(parentKey);
    if (list) {
      list.push(block);
    } else {
      childrenMap.set(parentKey, [block]);
    }
  }

  const visited = new Set<string>();

  const renderTree = (parentKey: string | null): React.ReactNode => {
    const siblings = childrenMap.get(parentKey);
    if (!siblings || siblings.length === 0) return null;

    const out: React.ReactNode[] = [];
    let i = 0;
    while (i < siblings.length) {
      const block = siblings[i] as PublicBlock;
      if (visited.has(block.id)) {
        i++;
        continue;
      }

      // Consecutive rows of one list type are one list; a row with children of its own ends the run.
      const run: PublicBlock[] = [block];
      const firstList = listOf(block);
      if (firstList) {
        let j = i;
        while (
          !childrenMap.has((siblings[j] as PublicBlock).id) &&
          j + 1 < siblings.length &&
          (siblings[j + 1] as PublicBlock).type === block.type &&
          !visited.has((siblings[j + 1] as PublicBlock).id) &&
          listOf(siblings[j + 1] as PublicBlock)
        ) {
          j++;
          run.push(siblings[j] as PublicBlock);
        }
        i = j + 1;
      } else {
        i++;
      }
      for (const b of run) visited.add(b.id);

      let content: React.ReactNode;
      if (firstList) {
        const lists = run.map((b) => listOf(b) as DocNode);
        content = renderList({ type: firstList.type, content: lists.flatMap((l) => kids(l)) }, block.id, 0);
      } else {
        content = renderSingleBlock(block, blocks);
      }
      const nested = renderTree((run[run.length - 1] as PublicBlock).id);

      if (!content && !nested) continue;

      out.push(
        <div key={block.id} className="space-y-3">
          {content}
          {nested && (
            <div className="pl-5 border-l border-border/60 space-y-3">
              {nested}
            </div>
          )}
        </div>,
      );
    }
    return out;
  };

  return <div className="space-y-4">{renderTree(null)}</div>;
}
