"use client";

/**
 * The page's text while its editor loads (spec 079, T100): the editor's code is
 * fetched on demand (`LazyPageDocEditor.tsx`) and a live page waits for its
 * join, so meanwhile the route's last answer is drawn as plain, read-only
 * elements with the editor's own content styles (`page-doc-content` in
 * globals.css) and the same frame: the gutter padding, the minimum height and,
 * for a person who may edit, the space the formatting toolbar takes. The editor
 * then takes the same place, so the text does not jump.
 *
 * Nothing here can be typed into, focused or selected as an editor: text typed
 * now would be thrown away when the editor replaces it. A block the editor
 * draws with its own component (an island: a form, a whiteboard, an embed) is
 * a quiet box; its height is only known once it is drawn.
 *
 * Free of the editor's code (no Tiptap, no `@axon/page-doc`): it is part of the
 * route's first load. It reads the stored blocks loosely: any shape a row was
 * ever written in gives its text or nothing, never an error.
 */
import type { ReactNode } from "react";
import type { PageBlockDTO, PageDTO } from "@axon/shared-types";

type Json = Record<string, unknown>;

const MAX_DEPTH = 32;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function children(node: Json): Json[] {
  return Array.isArray(node.content) ? node.content.filter(isRecord) : [];
}

function attrs(node: Json): Json {
  return isRecord(node.attrs) ? node.attrs : {};
}

const ISLAND_TYPES: ReadonlySet<string> = new Set([
  "embed", "button", "form", "progress", "guidance", "scorecard", "gate", "whiteboard", "whiteboard_embed", "diagram",
  "diagram_embed", "formula", "tableOfContents", "video", "file", "bookmark", "pageMention", "taskMention", "synced_ref", "column", "island",
]);

function islandBox(key: string | number): ReactNode {
  return <div key={key} data-island="" aria-hidden className="h-16 rounded-md border border-border bg-surface/40" />;
}

/** One inline node: text with its plain marks, a break, a mention as "@label". */
function inline(node: Json, key: number): ReactNode {
  if (node.type === "hardBreak") return <br key={key} />;
  if (node.type === "mention" || node.type === "pageMention") {
    const label = attrs(node).label;
    return typeof label === "string" && label !== "" ? `@${label}` : null;
  }
  if (node.type !== "text" || typeof node.text !== "string") return null;
  let out: ReactNode = node.text;
  const marks = Array.isArray(node.marks) ? node.marks.filter(isRecord) : [];
  for (const mark of marks) {
    if (mark.type === "bold") out = <strong>{out}</strong>;
    else if (mark.type === "italic") out = <em>{out}</em>;
    else if (mark.type === "strike") out = <s>{out}</s>;
    else if (mark.type === "code") out = <code>{out}</code>;
  }
  return <span key={key}>{out}</span>;
}

function inlines(node: Json): ReactNode[] {
  return children(node).map(inline);
}

/** A document node as the editor would draw it, text only. */
function draw(node: Json, key: string | number, depth: number): ReactNode {
  if (depth > MAX_DEPTH) return null;
  const inner = () => children(node).map((child, i) => draw(child, i, depth + 1));
  switch (node.type) {
    case "paragraph":
      return <p key={key}>{inlines(node)}</p>;
    case "heading": {
      const level = attrs(node).level;
      if (level === 1) return <h1 key={key}>{inlines(node)}</h1>;
      if (level === 3) return <h3 key={key}>{inlines(node)}</h3>;
      if (level === 4) return <h4 key={key}>{inlines(node)}</h4>;
      return <h2 key={key}>{inlines(node)}</h2>;
    }
    case "bulletList":
      return <ul key={key}>{inner()}</ul>;
    case "orderedList":
      return <ol key={key}>{inner()}</ol>;
    case "taskList":
      return (
        <ul key={key} data-type="taskList">
          {inner()}
        </ul>
      );
    case "taskItem":
      return (
        <li key={key} data-checked={attrs(node).checked === true ? "true" : "false"}>
          <label aria-hidden>
            <input type="checkbox" tabIndex={-1} disabled checked={attrs(node).checked === true} readOnly />
          </label>
          <div>{inner()}</div>
        </li>
      );
    case "listItem":
      return <li key={key}>{inner()}</li>;
    case "blockquote":
      return <blockquote key={key}>{inner()}</blockquote>;
    case "codeBlock":
      return (
        <pre key={key}>
          <code>{children(node).map((child) => (typeof child.text === "string" ? child.text : "")).join("")}</code>
        </pre>
      );
    case "horizontalRule":
      return <hr key={key} />;
    case "table":
      return (
        <table key={key}>
          <tbody>{inner()}</tbody>
        </table>
      );
    case "tableRow":
      return <tr key={key}>{inner()}</tr>;
    case "tableHeader":
      return <th key={key}>{inner()}</th>;
    case "tableCell":
      return <td key={key}>{inner()}</td>;
    case "island":
      return islandBox(key);
    case "text":
    case "hardBreak":
    case "mention":
      return inline(node, typeof key === "number" ? key : 0);
    default:
      // A callout, a toggle, columns, an image, an equation: their text, in a plain box.
      return <div key={key}>{children(node).length > 0 ? inner() : null}</div>;
  }
}

/** The text of a row written before the document format (`{ text }`, a string, a list of runs). */
function legacyText(content: unknown): string {
  if (typeof content === "string") return content;
  if (isRecord(content) && typeof content.text === "string") return content.text;
  if (Array.isArray(content)) return content.map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : typeof part === "string" ? part : "")).join("");
  return "";
}

function drawRow(row: PageBlockDTO): ReactNode {
  if (ISLAND_TYPES.has(row.type)) return islandBox(row.id);
  const content = row.content;
  if (isRecord(content) && typeof content.type === "string") {
    // A document node (a list item row holds its own list); a heading's level may live in its props.
    return draw(row.type === "heading" && isRecord(row.props) && typeof row.props.level === "number" ? { ...content, attrs: { ...attrs(content), level: row.props.level } } : content, row.id, 0);
  }
  const text = legacyText(content);
  if (row.type === "divider") return <hr key={row.id} />;
  if (row.type === "heading") return <h2 key={row.id}>{text}</h2>;
  if (row.type === "quote") return <blockquote key={row.id}>{text}</blockquote>;
  if (row.type === "bulletListItem")
    return (
      <ul key={row.id}>
        <li>{text}</li>
      </ul>
    );
  if (row.type === "numberedListItem")
    return (
      <ol key={row.id}>
        <li>{text}</li>
      </ol>
    );
  return <p key={row.id}>{text}</p>;
}

/** The top-level rows in their order. */
function topLevel(blocks: PageBlockDTO[] | undefined): PageBlockDTO[] {
  return (blocks ?? []).filter((row) => row.parentBlockId === null).sort((a, b) => a.position - b.position);
}

/**
 * `doc`, when given, is drawn instead of the route's rows: the document of an earlier saver of this page whose save
 * is still out, which holds newer text than the route's answer (spec 079, batch C review).
 */
export function PageTextPlaceholder({ page, editable, doc }: { page: PageDTO; editable?: boolean; doc?: unknown }) {
  const showToolbar = editable ?? page.canEdit === true;
  const text = isRecord(doc) ? children(doc).map((node, i) => draw(node, i, 0)) : topLevel(page.blocks).map(drawRow);
  return (
    <div className="relative" data-page-doc-placeholder="" aria-busy="true">
      {showToolbar && (
        // The formatting toolbar's frame, without its buttons: the editor's toolbar takes exactly this space.
        <div aria-hidden className="sticky top-0 z-30 mb-2 border-b border-border bg-bg/95">
          <div className="flex items-center px-2 py-1">
            <span className="inline-flex min-h-8 min-w-8 [@media(pointer:coarse)]:min-h-11" />
          </div>
        </div>
      )}
      <div className="relative px-14">
        <div className="page-doc-content">
          <div className="page-doc-text min-h-[40vh] py-2 whitespace-pre-wrap break-words">{text}</div>
        </div>
      </div>
    </div>
  );
}
