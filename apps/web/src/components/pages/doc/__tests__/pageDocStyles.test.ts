/**
 * T108 — the page editor's content has styles for every text block kind and
 * mark. Phase 14 found the editor drew every block as plain text: it used the
 * typography plugin's `prose` classes, which this app does not install.
 *
 * The styles live in `app/globals.css` under `.page-doc-content`, built from
 * the theme's colour tokens so both themes follow. This test holds every node
 * and mark of the page schema to one of three answers: the stylesheet styles
 * it (and has a rule for its element), its React node view styles it, or it
 * draws nothing of its own. A node or mark added to the schema later fails
 * here until it is given one.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pageDocSchema } from "@axon/page-doc";

const STYLESHEET = readFileSync(path.resolve(__dirname, "../../../../../app/globals.css"), "utf8");

/** What the stylesheet styles, by schema name: the element selector each needs a rule for. */
const STYLED_HERE: ReadonlyMap<string, readonly string[]> = new Map([
  ["paragraph", ["p"]],
  ["heading", ["h1", "h2", "h3", "h4"]],
  ["blockquote", ["blockquote"]],
  ["bulletList", ['ul:not([data-type="taskList"])']],
  ["orderedList", ["ol"]],
  ["listItem", ["li"]],
  ["taskList", ['ul[data-type="taskList"]']],
  // Tiptap's task item view draws a bare <li> (no data-type) holding a <label> and the content <div>.
  ["taskItem", ['ul[data-type="taskList"] > li']],
  ["codeBlock", ["pre"]],
  ["horizontalRule", ["hr"]],
  ["table", ["table"]],
  ["tableHeader", ["th"]],
  ["tableCell", ["td"]],
  ["mention", ['span[data-type="mention"]']],
  ["bold", ["strong"]],
  ["italic", ["em"]],
  ["strike", ["s"]],
  ["code", ["code"]],
  ["link", ["a"]],
]);

/** Nodes whose React view (NodeViews.tsx, IslandView.tsx) draws them with its own classes. */
const STYLED_BY_VIEW: ReadonlySet<string> = new Set(["callout", "toggle", "toggleSummary", "toggleBody", "columnList", "column", "equation", "image", "island"]);

/** Nodes that draw nothing of their own. */
const NOTHING_TO_DRAW: ReadonlySet<string> = new Set(["doc", "text", "hardBreak", "tableRow"]);

/** Every selector of the stylesheet's rules, whitespace collapsed. */
function selectors(css: string): Set<string> {
  const out = new Set<string>();
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of withoutComments.matchAll(/([^{}]+)\{/g)) {
    for (const part of (match[1] ?? "").split(/,(?![^(]*\))/)) out.add(part.replace(/\s+/g, " ").trim());
  }
  return out;
}

const EDITOR_SOURCE = readFileSync(path.resolve(__dirname, "../PageDocEditor.tsx"), "utf8");

describe("page editor content styles (T108)", () => {
  it("puts the editor's content under .page-doc-content, with no typography-plugin classes", () => {
    const content = EDITOR_SOURCE.match(/<EditorContent[\s\S]*?\/>/)?.[0] ?? "";
    expect(content).toContain("page-doc-content");
    expect(content).not.toMatch(/\bprose\b|prose-/);
  });

  const all = selectors(STYLESHEET);

  it("gives every node and mark of the page schema an answer", () => {
    const names = [...Object.keys(pageDocSchema.nodes), ...Object.keys(pageDocSchema.marks)];
    const unanswered = names.filter((name) => !STYLED_HERE.has(name) && !STYLED_BY_VIEW.has(name) && !NOTHING_TO_DRAW.has(name));
    expect(unanswered).toEqual([]);
  });

  it.each([...STYLED_HERE])("has a rule for %s, kept out of islands", (_name, elements) => {
    for (const element of elements) {
      expect(all.has(`.page-doc-content ${element}:not([data-island] *)`), `.page-doc-content ${element}`).toBe(true);
    }
  });

  it("takes every colour from the theme's tokens", () => {
    const start = STYLESHEET.indexOf("/* ─── Page editor content");
    const end = STYLESHEET.indexOf("/* ─── end of page editor content");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const rules = STYLESHEET.slice(start, end);
    expect(rules).toMatch(/var\(--color-/);
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
});
