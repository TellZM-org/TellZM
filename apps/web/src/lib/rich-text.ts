/**
 * Flatten Tiptap document JSON to plain text.
 *
 * Rich text is stored either as a plain string or as a Tiptap document. Several
 * places need to show it as text — a comment body, a read-only field, a table
 * cell — and each had grown its own answer: one stringified the document and
 * rendered raw JSON at the reader, another gave up and printed the literal
 * words "Rich text content". This is the single reader for all of them.
 */

/** Nodes whose children are blocks, and so are separated by a blank line. */
const BLOCK_CONTAINER = new Set([
  "doc",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
]);

export type RichTextRead = { text: string; mentions: string[] };

export function isTiptapDoc(value: unknown): value is { type?: string; content?: unknown[] } {
  if (!value || typeof value !== "object") return false;
  const v = value as { type?: unknown; content?: unknown };
  return v.type === "doc" || Array.isArray(v.content);
}

/**
 * Walk a Tiptap document to text, collecting mention labels so callers can
 * highlight them.
 *
 * Paragraphs and headings hold *inline* children, so their parts are joined
 * with nothing — separating them would split a sentence at every mention or
 * styled run. Only block containers get a blank line between children.
 */
export function readTiptapDoc(doc: unknown): RichTextRead {
  const mentions: string[] = [];

  const walk = (node: unknown): string => {
    if (!node || typeof node !== "object") return "";
    const n = node as {
      type?: string;
      text?: string;
      content?: unknown[];
      attrs?: { label?: unknown; name?: unknown };
    };

    if (n.type === "text" && typeof n.text === "string") return n.text;

    if (n.type === "mention") {
      const label =
        typeof n.attrs?.label === "string"
          ? n.attrs.label
          : typeof n.attrs?.name === "string"
            ? n.attrs.name
            : null;
      if (label) {
        mentions.push(label);
        return `@${label}`;
      }
      return "";
    }

    if (n.type === "hardBreak") return "\n";

    if (Array.isArray(n.content)) {
      const joiner = BLOCK_CONTAINER.has(n.type ?? "") ? "\n\n" : "";
      return n.content.map(walk).filter(Boolean).join(joiner);
    }
    return "";
  };

  return { text: walk(doc).trim(), mentions };
}

/**
 * Best-effort plain text for any rich-text value.
 * Returns "" for a shape we do not recognise — deliberately, because rendering
 * a JSON blob or a placeholder like "Rich text content" tells the reader less
 * than showing nothing does.
 */
export function richTextToPlain(value: unknown): string {
  if (typeof value === "string") return value;
  if (isTiptapDoc(value)) return readTiptapDoc(value).text;
  return "";
}

/**
 * Render a rich-text value to a safe HTML string that PRESERVES formatting —
 * bulleted/numbered lists, bold/italic, links — instead of flattening it to
 * plain text the way `richTextToPlain` does. Used by read-only displays (e.g. a
 * space entry's Description cell) so a list shows as a list.
 *
 * Safety: text is HTML-escaped and only a fixed whitelist of tags is emitted
 * (the stored doc is structured JSON from Tiptap/StarterKit with raw-HTML
 * passthrough disabled), so the result is safe for `dangerouslySetInnerHTML`.
 * List styling is inlined because Tailwind's preflight resets list markers and
 * cannot see classes inside a runtime-generated string.
 */
const HTML_ESCAPE: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPE[c] ?? c);
}

const UL_STYLE = 'style="list-style:disc;padding-left:1.5rem;margin:0.25rem 0"';
const OL_STYLE = 'style="list-style:decimal;padding-left:1.5rem;margin:0.25rem 0"';

type HtmlNode = {
  type?: string;
  text?: string;
  content?: unknown[];
  attrs?: Record<string, unknown>;
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
};

function applyMarks(escaped: string, marks?: HtmlNode["marks"]): string {
  let out = escaped;
  for (const m of marks ?? []) {
    switch (m.type) {
      case "bold":
      case "strong":
        out = `<strong>${out}</strong>`;
        break;
      case "italic":
      case "em":
        out = `<em>${out}</em>`;
        break;
      case "strike":
        out = `<s>${out}</s>`;
        break;
      case "code":
        out = `<code>${out}</code>`;
        break;
      case "link": {
        const href = typeof m.attrs?.href === "string" ? m.attrs.href : "";
        // Only safe schemes — never javascript:/data:.
        if (/^(https?:|mailto:)/i.test(href)) {
          out = `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${out}</a>`;
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * Only http(s) URLs and single-slash root-relative paths may become an `<img>`
 * src or a link href. This is an allowlist, not a blocklist: `javascript:`,
 * `data:`, `vbscript:` (in any casing), protocol-relative `//host/…` and bare
 * relative paths are all refused. A `media` node's src is written by whoever
 * saved the entry — the editor, an import, or an MCP tool — so it is data, not
 * trusted markup.
 */
function isSafeMediaSrc(src: string): boolean {
  return /^https?:\/\//i.test(src) || /^\/(?!\/)/.test(src);
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)(\?|#|$)/i;

/**
 * The editor's `media` node: a pasted/dropped/uploaded file, stored as an atom
 * (no children) with `{ src, mimeType, filename }`. Images render inline;
 * anything else renders as a file chip. Mirrors `MediaNode.renderHTML` so the
 * saved view shows what the editor showed.
 */
function renderMediaNode(attrs: Record<string, unknown> | undefined): string {
  const src = typeof attrs?.src === "string" ? attrs.src.trim() : "";
  if (!isSafeMediaSrc(src)) return "";
  const filename = typeof attrs?.filename === "string" && attrs.filename ? attrs.filename : null;
  const mimeType = typeof attrs?.mimeType === "string" && attrs.mimeType ? attrs.mimeType : null;
  const alt = typeof attrs?.alt === "string" && attrs.alt ? attrs.alt : (filename ?? "");
  const isImage = mimeType ? mimeType.startsWith("image/") : IMAGE_EXT.test(src);
  const href = escapeHtml(src);

  if (isImage) {
    return (
      `<div style="margin:0.5rem 0">` +
      `<a href="${href}" target="_blank" rel="noopener noreferrer">` +
      `<img src="${href}" alt="${escapeHtml(alt)}" loading="lazy" ` +
      `style="max-width:100%;max-height:32rem;height:auto;border-radius:0.375rem;border:1px solid rgba(128,128,128,0.35)">` +
      `</a></div>`
    );
  }
  return (
    `<div style="margin:0.25rem 0">` +
    `<a href="${href}" target="_blank" rel="noopener noreferrer" ` +
    `style="display:inline-flex;align-items:center;gap:0.375rem;padding:0.25rem 0.5rem;font-size:0.75rem;` +
    `text-decoration:none;border:1px solid rgba(128,128,128,0.35);border-radius:0.25rem">` +
    `📎 ${escapeHtml(filename ?? "Attachment")}</a></div>`
  );
}

function renderChildren(content: unknown[] | undefined): string {
  if (!Array.isArray(content)) return "";
  return content.map(renderHtmlNode).join("");
}

function renderHtmlNode(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as HtmlNode;

  if (n.type === "text" && typeof n.text === "string") {
    return applyMarks(escapeHtml(n.text), n.marks);
  }
  if (n.type === "hardBreak") return "<br>";
  // An atom node: it has no children, so the generic fall-through below would
  // render it as nothing — which is exactly how pasted screenshots vanished.
  if (n.type === "media") return renderMediaNode(n.attrs);
  if (n.type === "mention") {
    const label =
      typeof n.attrs?.label === "string"
        ? n.attrs.label
        : typeof n.attrs?.name === "string"
          ? n.attrs.name
          : null;
    return label ? `<span class="text-accent">@${escapeHtml(label)}</span>` : "";
  }

  switch (n.type) {
    case "paragraph":
      return `<p>${renderChildren(n.content)}</p>`;
    case "heading": {
      const lvl = Number(n.attrs?.level);
      const h = lvl >= 1 && lvl <= 6 ? lvl : 3;
      return `<h${h}>${renderChildren(n.content)}</h${h}>`;
    }
    case "bulletList":
      return `<ul ${UL_STYLE}>${renderChildren(n.content)}</ul>`;
    case "orderedList":
      return `<ol ${OL_STYLE}>${renderChildren(n.content)}</ol>`;
    case "listItem": {
      // A list item usually wraps a single paragraph; render that paragraph's
      // inline content directly so the item stays tight (<li>text</li>), while
      // still rendering nested lists and multi-block items normally.
      const kids = Array.isArray(n.content) ? n.content : [];
      const inner = kids
        .map((c) => {
          const cn = c as HtmlNode;
          return cn?.type === "paragraph" ? renderChildren(cn.content) : renderHtmlNode(c);
        })
        .join("");
      return `<li>${inner}</li>`;
    }
    case "blockquote":
      return `<blockquote style="border-left:3px solid currentColor;opacity:0.8;padding-left:0.75rem;margin:0.25rem 0">${renderChildren(n.content)}</blockquote>`;
    case "codeBlock":
      return `<pre><code>${renderChildren(n.content)}</code></pre>`;
    case "doc":
      return renderChildren(n.content);
    default:
      return renderChildren(n.content);
  }
}

export function richTextToHtml(value: unknown): string {
  if (typeof value === "string") {
    if (value.trim().length === 0) return "";
    return renderHtmlNode(plainToTiptapDoc(value));
  }
  if (isTiptapDoc(value)) return renderHtmlNode(value);
  return "";
}

/**
 * The inverse of `richTextToPlain`: turn plain text into a Tiptap document.
 *
 * Rich-text values are stored in two shapes. The editor writes a Tiptap
 * document; everything else — the MCP tools, imports, anything that sets a
 * description from a script — writes a bare string with `\n` line breaks.
 *
 * Handing that string straight to the editor loses the line structure: Tiptap
 * treats a string as HTML, and HTML collapses newlines to spaces, so a
 * six-point description arrives as one run-on paragraph. Converting first
 * keeps the breaks the author typed.
 *
 * A blank line starts a new paragraph; a single newline inside a paragraph
 * becomes a hard break, which is the distinction people actually type.
 */
export function plainToTiptapDoc(text: string): { type: "doc"; content: unknown[] } {
  const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n{2,}/);

  const content = paragraphs.map((para) => {
    const lines = para.split("\n");
    const inline: unknown[] = [];
    lines.forEach((line, i) => {
      if (i > 0) inline.push({ type: "hardBreak" });
      // A text node with an empty string is invalid in ProseMirror, so an
      // empty line contributes only its break.
      if (line.length > 0) inline.push({ type: "text", text: line });
    });
    return inline.length > 0
      ? { type: "paragraph", content: inline }
      : { type: "paragraph" };
  });

  return { type: "doc", content };
}

/**
 * Normalise any stored rich-text value into something the editor can render.
 * Documents pass through untouched; strings are converted; anything else
 * becomes an empty document rather than being cast into one it is not.
 */
export function toTiptapDoc(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.trim().length === 0
      ? null
      : (plainToTiptapDoc(value) as unknown as Record<string, unknown>);
  }
  if (isTiptapDoc(value)) return value as Record<string, unknown>;
  return null;
}
