import { blocksToHtml, blocksToMarkdown, type StoredBlock } from "@axon/page-doc";
import { withAbsoluteFileUrls } from "../../lib/stored-file-address.js";

/**
 * Render a page's blocks to Markdown or HTML for export.
 *
 * The blocks are read by `@axon/page-doc`, which accepts every shape a row was
 * ever stored in (a Tiptap node, an old `{text}` object, a string, a list of
 * inline runs ...); this file adds only the title and the HTML document around
 * them. No block content is read here.
 *
 * - Markdown is text, not HTML: a raw `<` in a paragraph stays a `<`. Anything
 *   that turns exported Markdown into HTML must escape or sanitise it first.
 *   The HTML export below does not go through Markdown.
 * - HTML comes from `blocksToHtml`: every text and attribute is escaped, a link
 *   is an anchor only when its target is safe, and no style or handler from a
 *   stored row reaches the output.
 */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A title is one line of a heading. */
function oneLine(title: string): string {
  return title.replace(/\s*[\r\n]+\s*/g, " ");
}

export function renderPageAsMarkdown(title: string, blocks: StoredBlock[]): string {
  const body = blocksToMarkdown(withAbsoluteFileUrls(blocks));
  return `# ${oneLine(title)}\n${body === "" ? "" : `\n${body}\n`}`;
}

export function renderPageAsHtml(title: string, blocks: StoredBlock[]): string {
  const body = [`<h1>${escapeHtml(title)}</h1>`, blocksToHtml(withAbsoluteFileUrls(blocks))].filter((chunk) => chunk !== "");
  const css = `body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#111}h1{font-size:2rem;margin-bottom:1rem}h2{font-size:1.5rem;margin-top:2rem}blockquote{border-left:3px solid #ddd;margin:1rem 0;padding:.25rem 1rem;color:#444}pre{background:#f5f5f5;border:1px solid #eee;padding:.75rem 1rem;border-radius:6px;overflow-x:auto}code{background:#f5f5f5;padding:.1rem .25rem;border-radius:3px}aside.callout{background:#f7f7fa;border-left:3px solid #7c6ff7;padding:.75rem 1rem;border-radius:6px;margin:1rem 0}hr{border:none;border-top:1px solid #ddd;margin:2rem 0}figure{margin:1.5rem 0;text-align:center}figure img{max-width:100%;height:auto}figcaption{font-size:.85rem;color:#666;margin-top:.5rem}ul.task-list{list-style:none;padding-left:0}table{border-collapse:collapse;margin:1rem 0}th,td{border:1px solid #ddd;padding:.35rem .6rem;text-align:left}.columns{display:flex;gap:1rem}.columns .column{flex:1;min-width:0}.mention{color:#5b50d6}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${css}</style></head><body>${body.join("\n")}</body></html>`;
}
