import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  blockInlineMarkdown,
  blockMentions,
  blockPlainText,
  blockToHtml,
  blockToMarkdown,
  blocksToHtml,
  blocksToMarkdown,
  detectBlockDirection,
  inlineToMarkdown,
  normalizeBlock,
  normalizeInput,
  parseInlineMarkdown,
  ISLAND_BLOCK_TYPES,
  TEXT_BLOCK_TYPES,
} from "../index.js";
import type { DocNode, StoredBlock } from "../index.js";
import { allFixtures, allLegacyFixtures, buildAllShapesPage, buildMixedPage, islandFixtures, productionFixtures } from "./fixtures.js";
import { expectInProportion } from "./timing.js";

// ─── Builders ────────────────────────────────────────────────────────────────

type Marks = NonNullable<DocNode["marks"]>;
const t = (text: string, marks?: Marks): DocNode => (marks ? { type: "text", text, marks } : { type: "text", text });
const bold: Marks = [{ type: "bold" }];
const italic: Marks = [{ type: "italic" }];
const strike: Marks = [{ type: "strike" }];
const code: Marks = [{ type: "code" }];
const link = (href: string, ...more: Marks[]): Marks => [{ type: "link", attrs: { href } }, ...more.flat()];
const br: DocNode = { type: "hardBreak" };
const para = (...inline: DocNode[]): DocNode => (inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" });
const mention = (kind: string, id: string, label?: string): DocNode => ({ type: "mention", attrs: label === undefined ? { kind, id } : { kind, id, label } });

function blk(type: string, content: unknown, props: Record<string, unknown> = {}, direction?: string, id = "b"): StoredBlock {
  return direction === undefined ? { id, type, content, props } : { id, type, content, props, direction };
}
const para1 = (...inline: DocNode[]) => blk("paragraph", para(...inline));
const bulletRow = (text: string) => blk("bulletListItem", { text });
const numberRow = (text: string) => blk("numberedListItem", { text });
// An array row: main shows the checked state of an array entry (a stored {text, checked} shows unchecked there).
const checkRow = (text: string, checked = false) => blk("checkListItem", [{ text, checked }]);

/** The characters of inline nodes, a hard break as "\n" and a mention as "@label". */
function textOf(nodes: DocNode[]): string {
  return nodes.map((n) => (n.type === "hardBreak" ? "\n" : n.type === "mention" ? `@${String(n.attrs?.label ?? "")}` : (n.text ?? ""))).join("");
}

/** Adjacent text nodes with the same marks merged, as `parseInlineMarkdown` returns them. */
function merged(nodes: DocNode[]): DocNode[] {
  const out: DocNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (last && last.type === "text" && n.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(n.marks ?? [])) {
      out[out.length - 1] = { ...last, text: `${last.text ?? ""}${n.text ?? ""}` };
    } else {
      out.push(n);
    }
  }
  return out;
}

/**
 * Splits HTML into open tags (with their attributes parsed under a strict grammar), close tags and text.
 * Fails when a `<` or `>` is left over: that is markup nobody escaped.
 */
function tagsOf(html: string): { tags: { name: string; attrs: Record<string, string | true> }[]; text: string } {
  const tags: { name: string; attrs: Record<string, string | true> }[] = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*>/g;
  const text = html.replace(re, (_all, close: string, name: string, attrText: string) => {
    if (!close) {
      const attrs: Record<string, string | true> = {};
      for (const m of attrText.matchAll(/\s+([a-zA-Z-]+)(?:="([^"]*)")?/g)) attrs[m[1] as string] = m[2] ?? true;
      tags.push({ name: name.toLowerCase(), attrs });
    }
    return "";
  });
  expect(text, html).not.toMatch(/[<>]/);
  return { tags, text };
}

// ─── Paragraphs, headings, inline marks ─────────────────────────────────────

describe("paragraph and heading", () => {
  const b = para1(t("b", bold), t(" "), t("t", link("https://x")));

  it("renders bold and a link in Markdown, HTML and plain text", () => {
    expect(blockToMarkdown(b)).toBe("**b** [t](https://x)");
    expect(blockToHtml(b)).toBe('<p><strong>b</strong> <a href="https://x" rel="noopener noreferrer">t</a></p>');
    expect(blockPlainText(b)).toBe("b t");
  });

  it("reads the same from a legacy {text} row", () => {
    const legacy = blk("paragraph", { text: "**b** [t](https://x)" });
    expect(blockToMarkdown(legacy)).toBe("**b** [t](https://x)");
    expect(blockToHtml(legacy)).toBe(blockToHtml(b));
    expect(blockPlainText(legacy)).toBe("b t");
  });

  it("renders italic, code and hard breaks", () => {
    const p = para1(t("i", italic), br, t("c", code));
    expect(blockToMarkdown(p)).toBe("*i*\\\n`c`");
    expect(blockToHtml(p)).toBe("<p><em>i</em><br><code>c</code></p>");
    expect(blockPlainText(p)).toBe("i\nc");
  });

  it("renders a heading with its level", () => {
    const h = blk("heading", { type: "heading", content: [t("T")] }, { level: 2 });
    expect(blockToMarkdown(h)).toBe("## T");
    expect(blockToHtml(h)).toBe("<h2>T</h2>");
    expect(blockPlainText(h)).toBe("T");
    expect(blockToMarkdown(blk("heading", { text: "T" }, { level: 4 }))).toBe("#### T");
    expect(blockToHtml(blk("heading", { text: "T" }, { level: 3 }))).toBe("<h3>T</h3>");
    expect(blockToMarkdown(blk("heading", "T"))).toBe("## T");
  });

  it("renders no empty paragraph in a page", () => {
    expect(blocksToMarkdown([para1(t("a")), blk("paragraph", null), para1(t("b"))])).toBe("a\n\nb");
  });

  it("separates blocks with one blank line", () => {
    expect(blocksToMarkdown([blk("heading", { text: "T" }, { level: 1 }), para1(t("a")), blk("divider", null)])).toBe("# T\n\na\n\n---");
    expect(blocksToHtml([blk("heading", { text: "T" }, { level: 1 }), para1(t("a"))])).toBe("<h1>T</h1>\n<p>a</p>");
  });

  it("renders a mention as @label", () => {
    const p = para1(t("see "), mention("page", "p1", "Plan"));
    expect(blockPlainText(p)).toBe("see @Plan");
    expect(blockToMarkdown(p)).toBe("see [@Plan](mention:page:p1)");
    expect(blockToHtml(p)).toBe('<p>see <span class="mention">@Plan</span></p>');
  });
});

// ─── Lists ───────────────────────────────────────────────────────────────────

describe("blockToMarkdown keeps paragraph text from becoming a block of its own", () => {
  const md = (text: string) => blockToMarkdown({ id: "p", type: "paragraph", content: { text }, props: {} });
  it("puts a backslash before a line start that Markdown would read as heading, quote, list, rule or fence", () => {
    expect(md("# not a heading")).toBe("\\# not a heading");
    expect(md("> q")).toBe("\\> q");
    expect(md("- x")).toBe("\\- x");
    expect(md("1. x")).toBe("1\\. x");
    expect(md("2) x")).toBe("2\\) x");
    expect(md("---")).toBe("\\---");
    expect(md("~~~")).toBe("\\~\\~\\~");
    expect(md("a\n# b")).toBe("a\\\n\\# b");
  });
  it("leaves a # that is not followed by a space alone", () => {
    expect(md("#hashtag")).toBe("#hashtag");
  });
});

describe("lists", () => {
  it("renders the three list types", () => {
    expect(blocksToMarkdown([bulletRow("a"), bulletRow("b")])).toBe("- a\n- b");
    expect(blocksToMarkdown([numberRow("a"), numberRow("b")])).toBe("1. a\n2. b");
    expect(blocksToMarkdown([checkRow("a"), checkRow("b", true)])).toBe("- [ ] a\n- [x] b");
    expect(blocksToHtml([bulletRow("a"), bulletRow("b")])).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(blocksToHtml([numberRow("a"), numberRow("b")])).toBe("<ol><li>a</li><li>b</li></ol>");
    expect(blocksToHtml([checkRow("a"), checkRow("b", true)])).toBe(
      '<ul class="task-list"><li><input type="checkbox" disabled> a</li><li><input type="checkbox" disabled checked> b</li></ul>',
    );
  });

  it("renders one block with one list type for a single row", () => {
    expect(blockToMarkdown(bulletRow("a"))).toBe("- a");
    expect(blockToMarkdown(numberRow("a"))).toBe("1. a");
    expect(blockToHtml(checkRow("a", true))).toBe('<ul class="task-list"><li><input type="checkbox" disabled checked> a</li></ul>');
  });

  it("renders consecutive rows of the same list type as ONE list (production stores one row per item)", () => {
    const rows = Array.from({ length: 50 }, (_, i) => bulletRow(`item ${i}`));
    const md = blocksToMarkdown(rows);
    expect(md.split("\n")).toHaveLength(50);
    expect(md).not.toContain("\n\n");
    const html = blocksToHtml(rows);
    expect(html.match(/<ul>/g)).toHaveLength(1);
    expect(html.match(/<li>/g)).toHaveLength(50);
  });

  it("counts numbered items up from 1 within a run and restarts after another block", () => {
    const md = blocksToMarkdown([numberRow("a"), numberRow("b"), numberRow("c"), para1(t("p")), numberRow("d"), numberRow("e")]);
    expect(md).toBe("1. a\n2. b\n3. c\n\np\n\n1. d\n2. e");
    const html = blocksToHtml([numberRow("a"), para1(t("p")), numberRow("b")]);
    expect(html).toBe("<ol><li>a</li></ol>\n<p>p</p>\n<ol><li>b</li></ol>");
  });

  it("counts a row that holds several items", () => {
    const multi = blk("numberedListItem", ["a", "b"]);
    expect(blocksToMarkdown([multi, numberRow("c")])).toBe("1. a\n2. b\n3. c");
  });

  it("does not merge different list types or lists across other blocks", () => {
    expect(blocksToMarkdown([bulletRow("a"), numberRow("b")])).toBe("- a\n\n1. b");
    expect(blocksToMarkdown([bulletRow("a"), para1(t("p")), bulletRow("b")])).toBe("- a\n\np\n\n- b");
    expect(blocksToHtml([bulletRow("a"), checkRow("b")])).toBe('<ul><li>a</li></ul>\n<ul class="task-list"><li><input type="checkbox" disabled> b</li></ul>');
  });

  it("indents the lines after an item's hard break and nested lists", () => {
    const row = blk("bulletListItem", {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [para(t("a"), br, t("b")), { type: "bulletList", content: [{ type: "listItem", content: [para(t("nested"))] }] }],
        },
      ],
    });
    expect(blockToMarkdown(row)).toBe("- a\\\n  b\n  - nested");
    expect(blockToHtml(row)).toBe("<ul><li>a<br>b<ul><li>nested</li></ul></li></ul>");
    expect(blockPlainText(row)).toBe("a\nb\nnested");
  });

  it("gives plain text with no markers, one line per item", () => {
    expect(blockPlainText(blk("bulletListItem", ["a", "b"]))).toBe("a\nb");
    expect(blockPlainText(checkRow("done", true))).toBe("done");
  });
});

// ─── Quote, callout, code, divider, table, image, equation ──────────────────

describe("quote, callout, code, divider, table, image, equation", () => {
  it("renders a quote", () => {
    const q = blk("quote", { text: "q **b**" });
    expect(blockToMarkdown(q)).toBe("> q **b**");
    expect(blockToHtml(q)).toBe("<blockquote>q <strong>b</strong></blockquote>");
    expect(blockPlainText(q)).toBe("q b");
  });

  it("renders a callout with its icon (the default when none)", () => {
    const c = blk("callout", { text: "Careful" });
    expect(blockToMarkdown(c)).toBe("> 💡 Careful");
    expect(blockToHtml(c)).toBe('<aside class="callout">💡 Careful</aside>');
    expect(blockPlainText(c)).toBe("Careful");
    expect(blockToMarkdown(blk("callout", { text: "x" }, { emoji: "⚠️" }))).toBe("> ⚠️ x");
    expect(blockToHtml(blk("callout", "x", { icon: "<b>" }))).toBe('<aside class="callout">&lt;b&gt; x</aside>');
  });

  it("keeps every paragraph of a callout", () => {
    const c = blk("callout", { text: "one\n\ntwo" });
    expect(blockToMarkdown(c)).toBe("> 💡 one\n>\n> two");
    expect(blockToHtml(c)).toBe('<aside class="callout">💡 <p>one</p><p>two</p></aside>');
    expect(blockPlainText(c)).toBe("one\ntwo");
  });

  it("fences code with its language and never reads Markdown inside", () => {
    const c = blk("codeBlock", { text: "const a = **1**;\n\nb()" }, { language: "ts" });
    expect(blockToMarkdown(c)).toBe("```ts\nconst a = **1**;\n\nb()\n```");
    expect(blockToHtml(c)).toBe('<pre><code class="language-ts">const a = **1**;\n\nb()</code></pre>');
    expect(blockPlainText(c)).toBe("const a = **1**;\n\nb()");
  });

  it("omits the language of plain code and uses a longer fence than any backtick run inside", () => {
    expect(blockToMarkdown(blk("codeBlock", "x"))).toBe("```\nx\n```");
    expect(blockToHtml(blk("codeBlock", "x"))).toBe("<pre><code>x</code></pre>");
    expect(blockToMarkdown(blk("codeBlock", "a ``` b"))).toBe("````\na ``` b\n````");
  });

  it("renders a divider", () => {
    expect(blockToMarkdown(blk("divider", null))).toBe("---");
    expect(blockToHtml(blk("divider", null))).toBe("<hr>");
    expect(blockPlainText(blk("divider", null))).toBe("");
  });

  it("renders a table as a pipe table, header row first", () => {
    const tb = blk("table", { rows: [["a", "b"], ["c", "d|e"]] });
    expect(blockToMarkdown(tb)).toBe("| a | b |\n| --- | --- |\n| c | d\\|e |");
    expect(blockToHtml(tb)).toBe("<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>c</td><td>d|e</td></tr></tbody></table>");
    expect(blockPlainText(tb)).toBe("a\tb\nc\td|e");
  });

  it("renders a header-only table without a body", () => {
    const tb = blk("table", { rows: [["only", "row"]] });
    expect(blockToHtml(tb)).toBe("<table><thead><tr><th>only</th><th>row</th></tr></thead></table>");
    expect(blockToMarkdown(tb)).toBe("| only | row |\n| --- | --- |");
  });

  it("renders an image from props", () => {
    const im = blk("image", null, { url: "https://cdn.test/cat.png", alt: "A cat", width: 320 });
    expect(blockToMarkdown(im)).toBe("![A cat](https://cdn.test/cat.png)");
    expect(blockToHtml(im)).toBe('<figure><img src="https://cdn.test/cat.png" alt="A cat"></figure>');
    expect(blockPlainText(im)).toBe("A cat");
    const captioned = blk("image", null, { url: "/uploads/a.png", alt: "A", caption: "Cap <1>" });
    expect(blockToHtml(captioned)).toBe('<figure><img src="/uploads/a.png" alt="A"><figcaption>Cap &lt;1&gt;</figcaption></figure>');
  });

  it("renders nothing for an image without a usable url", () => {
    expect(blockToMarkdown(blk("image", null, { alt: "x" }))).toBe("");
    expect(blockToHtml(blk("image", null, { alt: "x" }))).toBe("");
    expect(blockToHtml(blk("image", null, { url: "javascript:alert(1)", alt: "x" }))).toBe("");
    expect(blockToHtml(blk("image", null, { url: "//evil.test/a.png", alt: "x" }))).toBe("");
    expect(blockToHtml(blk("image", null, { url: "data:image/png;base64,AAAA", alt: "x" }))).toBe("");
  });

  it("renders an equation", () => {
    const e = blk("equation", "E = mc²");
    expect(blockToMarkdown(e)).toBe("$$\nE = mc²\n$$");
    expect(blockToHtml(e)).toBe('<pre class="equation">E = mc²</pre>');
    expect(blockPlainText(e)).toBe("E = mc²");
  });
});

// ─── Toggle and columns ─────────────────────────────────────────────────────

describe("toggle and columns keep all nested text", () => {
  const toggle = blk("toggle", {
    text: "More **info**",
    blocks: [
      { type: "paragraph", content: "Child text", props: {} },
      { type: "heading", content: "Sub", props: { level: 3 } },
      { type: "codeBlock", content: "x = 1", props: { language: "py" } },
    ],
  });

  it("renders the summary and every nested block", () => {
    expect(blockPlainText(toggle)).toBe("More info\nChild text\nSub\nx = 1");
    expect(blockToHtml(toggle)).toBe(
      '<details><summary>More <strong>info</strong></summary><p>Child text</p><h3>Sub</h3><pre><code class="language-py">x = 1</code></pre></details>',
    );
    const md = blockToMarkdown(toggle);
    expect(md).toBe("- More **info**\n\n  Child text\n\n  ### Sub\n\n  ```py\n  x = 1\n  ```");
  });

  it("renders columns in order", () => {
    const cols = blk("columnList", {
      columns: [{ blocks: [{ type: "paragraph", content: "Left", props: {} }] }, { blocks: [{ type: "paragraph", content: "Right", props: {} }, { type: "divider", content: null, props: {} }] }],
    });
    expect(blockPlainText(cols)).toBe("Left\nRight");
    expect(blockToMarkdown(cols)).toBe("Left\n\nRight\n\n---");
    expect(blockToHtml(cols)).toBe('<div class="columns"><div class="column"><p>Left</p></div><div class="column"><p>Right</p><hr></div></div>');
  });

  it("renders a nested island the way the top-level island renders", () => {
    const nested = blk("toggle", { text: "T", blocks: [{ type: "embed", content: {}, props: { url: "https://e.test/x" } }] });
    expect(blockToHtml(nested)).toContain('<a href="https://e.test/x" rel="noopener noreferrer">embed: https://e.test/x</a>');
    expect(blockToMarkdown(nested)).toContain("[embed: https://e.test/x](https://e.test/x)");
  });
});

// ─── Islands ────────────────────────────────────────────────────────────────

describe("islands", () => {
  it("renders the link blocks as page-render.service.ts does today, with a safe href", () => {
    for (const type of ["embed", "video", "file", "bookmark"]) {
      const b = blk(type, {}, { url: "https://e.test/x?a=1" });
      expect(blockToMarkdown(b), type).toBe(`[${type}: https://e.test/x?a=1](https://e.test/x?a=1)`);
      expect(blockToHtml(b), type).toBe(`<p><a href="https://e.test/x?a=1" rel="noopener noreferrer">${type}: https://e.test/x?a=1</a></p>`);
    }
  });

  it("reads the url from content when the props have none (video, file, bookmark as stored)", () => {
    const b = blk("video", { url: "https://video.test/v.mp4" }, { caption: "Intro" });
    expect(blockToMarkdown(b)).toBe("[video: https://video.test/v.mp4](https://video.test/v.mp4)");
  });

  it("renders nothing for an embed without a url, as today", () => {
    expect(blockToMarkdown(blk("embed", {}, { sourceType: "task", sourceId: "t1" }))).toBe("");
    expect(blockToHtml(blk("embed", {}, { sourceType: "task", sourceId: "t1" }))).toBe("");
  });

  it("renders an unsafe link as text, never as an anchor", () => {
    const b = blk("bookmark", { url: "javascript:alert(1)" });
    expect(blockToHtml(b)).toBe("<p>bookmark: javascript:alert(1)</p>");
    expect(blockToHtml(b)).not.toContain("<a");
    expect(blockToMarkdown(b)).toBe("bookmark: javascript:alert(1)");
  });

  it("escapes a url that would break the Markdown link", () => {
    const b = blk("file", { url: "https://e.test/a b(c)" });
    expect(blockToMarkdown(b)).toBe("[file: https://e.test/a b(c)](https://e.test/a%20b%28c%29)");
  });

  it("renders a page or task mention block as [→ label]", () => {
    expect(blockToMarkdown(blk("pageMention", { text: "Plan" }, { pageId: "p1" }))).toBe("[→ Plan]");
    expect(blockToHtml(blk("pageMention", { text: "Plan" }, { pageId: "p1" }))).toBe('<p><span class="mention">→ Plan</span></p>');
    expect(blockToMarkdown(blk("taskMention", {}, { label: "Fix it", taskId: "t1" }))).toBe("[→ Fix it]");
    expect(blockToMarkdown(blk("taskMention", {}, { taskId: "t1" }))).toBe("[→ taskMention]");
  });

  it("renders the text of an island with no special rendering, escaped", () => {
    const g = blk("guidance", { quickNotes: "n <b>", recipe: "r" });
    expect(blockToHtml(g)).toBe('<div class="island island-guidance"><p>n &lt;b&gt;</p><p>r</p></div>');
    // Markdown is a text format: the characters stay as they are (a renderer sanitises, the symmetry rule forbids an escape here)
    expect(blockToMarkdown(g)).toBe("n <b>\n\nr");
  });

  it("renders nothing for an island without text", () => {
    expect(blockToHtml(blk("whiteboard_embed", {}, { whiteboardId: "w1" }))).toBe("");
    expect(blockToMarkdown(blk("whiteboard_embed", {}, { whiteboardId: "w1" }))).toBe("");
    expect(blockPlainText(blk("whiteboard_embed", {}, { whiteboardId: "w1" }))).toBe("");
  });
});

// ─── Plain text of islands ──────────────────────────────────────────────────

describe("plain text of an island: the human-readable string leaves of content, in order", () => {
  const at = (id: string) => (islandFixtures.concat(productionFixtures).find((f) => f.raw.id === id) as { raw: StoredBlock }).raw;

  it("guidance: recipe and notes, not the links", () => {
    expect(blockPlainText(at("pr-g-1"))).toBe("n\nr");
    expect(blockPlainText(at("pr-g-2"))).toBe("dt\nn\nr");
    expect(blockPlainText(at("isl-guidance"))).toBe("Notes");
  });

  it("gate: description, item labels, title; never the checked flags", () => {
    expect(blockPlainText(at("pr-ga-1"))).toBe("Before launch\nA\nGate");
    expect(blockPlainText(at("pr-ga-2"))).toBe("A\nGate");
    expect(blockPlainText(at("isl-gate"))).toBe("Gate Review\nRequirement 1");
  });

  it("scorecard: texts of the dimensions, verdicts and title; not numbers or colours", () => {
    expect(blockPlainText(at("pr-sc-1"))).toBe("d\nQuality\nReview");
    expect(blockPlainText(at("isl-scorecard"))).toBe("Scorecard\nItem 1\nPass");
  });

  it("progress: phase labels and descriptions, not the status", () => {
    expect(blockPlainText(at("pr-pg-1"))).toBe("Phase 1");
    expect(blockPlainText(at("isl-progress"))).toBe("Phase 1\nPhase 2");
  });

  it("skips identifiers, urls, colours, icons, type tags and numbers at any depth, under the key rule", () => {
    const b = blk("guidance", {
      id: "x1",
      pageId: "p1",
      taskIds: ["a", "b"],
      url: "https://u.test",
      src: "s.png",
      href: "/h",
      color: "red",
      icon: "star",
      type: "t",
      kind: "k",
      status: "active",
      mediaUrl: "https://m.test",
      title: "Keep",
      count: 3,
      done: true,
      nested: { label: "L", imageSrc: "i.png", items: [{ text: "Item", sourceType: "task", kind: "x" }, "Bare"] },
    });
    expect(blockPlainText(b)).toBe("Keep\nL\nItem\nBare");
  });

  it("skips a leaf that is a whole URL and an empty string, keeps URLs inside a sentence", () => {
    expect(blockPlainText(blk("video", "https://video.test/v.mp4"))).toBe("");
    expect(blockPlainText(blk("guidance", { a: "see https://x.test now", b: "https://x.test/only", c: "" }))).toBe("see https://x.test now");
  });

  it("reads a string content as the text, except a table of contents tag", () => {
    expect(blockPlainText(blk("tableOfContents", "toc"))).toBe("");
    expect(blockPlainText(blk("column", "legacy text"))).toBe("legacy text");
    expect(blockPlainText(blk("column", { text: "legacy column" }))).toBe("legacy column");
  });

  it("reads page and task mention texts and, when the content has none, the title in props", () => {
    expect(blockPlainText(at("pr-pm-1"))).toBe("Plan");
    expect(blockPlainText(blk("pageMention", {}, { pageId: "p1", title: "From props" }))).toBe("From props");
    expect(blockPlainText(blk("taskMention", { taskId: "t1" }, { label: "A task" }))).toBe("A task");
    expect(blockPlainText(blk("pageMention", { text: "Content wins" }, { pageId: "p1", title: "From props" }))).toBe("Content wins");
  });

  it("does not read props of other islands", () => {
    expect(blockPlainText(blk("embed", {}, { sourceType: "task", title: "Hidden" }))).toBe("");
    expect(blockPlainText(blk("button", {}, { label: "Click me" }))).toBe("");
  });

  it("reads a nested island inside a toggle or a column", () => {
    const nested = blk("toggle", { text: "T", blocks: [{ type: "guidance", content: { recipe: "Nested recipe", id: "x" }, props: {} }] });
    expect(blockPlainText(nested)).toBe("T\nNested recipe");
  });

  it("stops at a depth limit instead of overflowing the stack", () => {
    let deep: unknown = { text: "bottom" };
    for (let i = 0; i < 5000; i++) deep = { x: deep };
    expect(() => blockPlainText(blk("guidance", deep))).not.toThrow();
  });
});

// ─── Escaping and hostile input ─────────────────────────────────────────────

describe("blockToHtml never emits unescaped data", () => {
  it("escapes <script> in text and keeps it literal in plain text", () => {
    const b = para1(t("<script>alert(1)</script>"));
    expect(blockPlainText(b)).toBe("<script>alert(1)</script>");
    expect(blockToHtml(b)).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
  });

  it("escapes & < > \" ' in text", () => {
    expect(blockToHtml(para1(t(`a & b < c > d " e ' f`)))).toBe("<p>a &amp; b &lt; c &gt; d &quot; e &#39; f</p>");
  });

  it("escapes a quote and an angle bracket in a link href", () => {
    const b = para1(t("x", link('https://e.test/?a="b"&c=<d>')));
    const html = blockToHtml(b);
    expect(html).toBe('<p><a href="https://e.test/?a=&quot;b&quot;&amp;c=&lt;d&gt;" rel="noopener noreferrer">x</a></p>');
  });

  it('cannot break out of an attribute with `" onmouseover="`', () => {
    const html = blockToHtml(para1(t("x", link('https://e.test/" onmouseover="alert(1)'))));
    expect(html).toContain('href="https://e.test/&quot; onmouseover=&quot;alert(1)"');
    const { tags } = tagsOf(html);
    expect(tags.map((tag) => Object.keys(tag.attrs).sort())).toEqual([[], ["href", "rel"]]);
  });

  it("escapes a quote and an angle bracket in an image alt and url", () => {
    const html = blockToHtml(blk("image", null, { url: 'https://e.test/a.png?x="y">', alt: 'a"><script>alert(1)</script>' }));
    expect(html).toBe('<figure><img src="https://e.test/a.png?x=&quot;y&quot;&gt;" alt="a&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"></figure>');
    expect(blockToMarkdown(blk("image", null, { url: "https://e.test/a.png", alt: "a]b[c" }))).toBe("![a\\]b\\[c](https://e.test/a.png)");
  });

  it("renders a javascript: link stored directly as a link mark as text, no anchor", () => {
    for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "ftp://f.test/a", "java\nscript:alert(1)"]) {
      const b = para1(t("click", link(href)));
      expect(blockToHtml(b), href).toBe("<p>click</p>");
      expect(blockToMarkdown(b), href).toBe("click");
      expect(blockPlainText(b), href).toBe("click");
    }
  });

  it("gives mailto, tel, relative and fragment links no rel, external links rel=noopener noreferrer", () => {
    const html = (href: string) => blockToHtml(para1(t("x", link(href))));
    expect(html("mailto:a@e.test")).toBe('<p><a href="mailto:a@e.test">x</a></p>');
    expect(html("tel:+15550100")).toBe('<p><a href="tel:+15550100">x</a></p>');
    expect(html("/docs/a")).toBe('<p><a href="/docs/a">x</a></p>');
    expect(html("#top")).toBe('<p><a href="#top">x</a></p>');
    expect(html("HTTP://E.TEST")).toBe('<p><a href="HTTP://E.TEST" rel="noopener noreferrer">x</a></p>');
    expect(html("//evil.test/x")).toBe('<p><a href="//evil.test/x" rel="noopener noreferrer">x</a></p>');
  });

  it("puts a code language in a class only when it matches ^[A-Za-z0-9_+-]{1,32}$", () => {
    const html = (language: string) => blockToHtml(blk("codeBlock", "x", { language }));
    expect(html("c++")).toBe('<pre><code class="language-c++">x</code></pre>');
    expect(html("type_script-2")).toBe('<pre><code class="language-type_script-2">x</code></pre>');
    expect(html('"><img src=x onerror=alert(1)>')).toBe("<pre><code>x</code></pre>");
    expect(html("a".repeat(33))).toBe("<pre><code>x</code></pre>");
    expect(html("a b")).toBe("<pre><code>x</code></pre>");
    expect(html("")).toBe("<pre><code>x</code></pre>");
    expect(blockToMarkdown(blk("codeBlock", "x", { language: '"><img onerror=1>' }))).toBe("```\nx\n```");
    expect(blockToMarkdown(blk("codeBlock", "x", { language: "c++" }))).toBe("```c++\nx\n```");
  });

  it("escapes HTML in the strings of an island's content and in an island type used as a class", () => {
    const g = blk("guidance", { recipe: '<img src=x onerror="alert(1)">', quickNotes: "</div><script>x()</script>" });
    const html = blockToHtml(g);
    expect(html).toBe(
      '<div class="island island-guidance"><p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p><p>&lt;/div&gt;&lt;script&gt;x()&lt;/script&gt;</p></div>',
    );
    // the type is only used in a class when it is a plain word
    expect(blockToHtml(blk('x"><script>', { text: "hello" }))).toBe('<div class="island"><p>hello</p></div>');
  });

  it("escapes the callout icon, the equation, the table cells, the toggle summary and the mention label", () => {
    expect(blockToHtml(blk("equation", "a<b"))).toBe('<pre class="equation">a&lt;b</pre>');
    expect(blockToHtml(blk("table", { rows: [["<i>"]] }))).toBe("<table><thead><tr><th>&lt;i&gt;</th></tr></thead></table>");
    expect(blockToHtml(blk("toggle", "<u>x</u>"))).toBe("<details><summary>&lt;u&gt;x&lt;/u&gt;</summary></details>");
    expect(blockToHtml(para1(mention("page", "p", "<b>")))).toBe('<p><span class="mention">@&lt;b&gt;</span></p>');
    expect(blockToHtml(blk("pageMention", { text: "<b>" }))).toBe('<p><span class="mention">→ &lt;b&gt;</span></p>');
  });

  it("emits no event handler, no style and only known tags for any fixture or hostile block", () => {
    const hostile: StoredBlock[] = [
      para1(t('<img src=x onerror="alert(1)">', link("javascript:alert(1)"))),
      blk("callout", { text: "<script>1</script>" }, { icon: '"><script>', color: "red;background:url(x)" }),
      blk("image", null, { url: 'x" onerror="1', alt: "z", width: '1" style="x' }),
      blk("heading", { text: "h" }, { level: '2"><script>' }),
      blk("columnList", { columns: [{ blocks: [{ type: "guidance", content: { recipe: "<svg onload=1>" }, props: {} }] }] }),
    ];
    const allowed = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "input", "strong", "em", "code", "s", "a", "pre", "blockquote", "aside", "hr", "figure", "img", "figcaption", "details", "summary", "table", "thead", "tbody", "tr", "th", "td", "div", "span", "br"]);
    const attrNames = new Set(["href", "rel", "src", "alt", "class", "dir", "type", "disabled", "checked"]);
    for (const b of [...hostile, ...allFixtures.map((f) => f.raw), ...buildAllShapesPage()]) {
      for (const html of [blockToHtml(b), blocksToHtml([b, b])]) {
        const { tags } = tagsOf(html);
        for (const tag of tags) {
          expect(allowed.has(tag.name), `${tag.name} in ${html}`).toBe(true);
          for (const name of Object.keys(tag.attrs)) expect(attrNames.has(name), `${name} in ${html}`).toBe(true);
          for (const [name, value] of Object.entries(tag.attrs)) {
            if (name === "dir") expect(["ltr", "rtl"]).toContain(value);
            if (name === "type") expect(value).toBe("checkbox");
            if (name === "href") expect(value as string, html).toMatch(/^(?:https?:\/\/|mailto:|tel:|\/|\.\/|\.\.\/|#)/i);
          }
        }
      }
    }
  });
});

// ─── Direction ──────────────────────────────────────────────────────────────

describe("detectBlockDirection", () => {
  const dir = (text: string, direction?: string) => detectBlockDirection(blk("paragraph", { text }, {}, direction));

  it("returns the stored direction when it is ltr or rtl", () => {
    expect(dir("مرحبا", "ltr")).toBe("ltr");
    expect(dir("Hello", "rtl")).toBe("rtl");
    expect(dir("", "rtl")).toBe("rtl");
  });

  it("detects from the first strong character otherwise", () => {
    expect(dir("مرحبا بالعالم")).toBe("rtl");
    expect(dir("שלום עולם")).toBe("rtl");
    expect(dir("Hello world")).toBe("ltr");
    expect(dir("123 ... مرحبا")).toBe("rtl");
    expect(dir("!!! 42 hello")).toBe("ltr");
    expect(dir("Hello مرحبا")).toBe("ltr");
    expect(dir("مرحبا Hello")).toBe("rtl");
    expect(dir("Привет")).toBe("ltr");
    expect(dir("ﻣﺮﺣﺒﺎ")).toBe("rtl");
  });

  it("is auto when there is no strong character", () => {
    expect(dir("")).toBe("auto");
    expect(dir("   ")).toBe("auto");
    expect(dir("123 456")).toBe("auto");
    expect(dir("!?...")).toBe("auto");
    expect(dir("sideways", "sideways")).toBe("ltr");
    expect(detectBlockDirection(blk("divider", null))).toBe("auto");
  });

  it("reads the text of a block of any type, a heading, a list or an island", () => {
    expect(detectBlockDirection(blk("heading", { text: "عنوان" }, { level: 2 }))).toBe("rtl");
    expect(detectBlockDirection(blk("bulletListItem", { text: "عنصر" }))).toBe("rtl");
    expect(detectBlockDirection(blk("guidance", { recipe: "وصفة" }))).toBe("rtl");
    expect(detectBlockDirection(blk("embed", {}, { sourceId: "abc" }))).toBe("auto");
  });
});

describe("the stored direction becomes a dir attribute on the block's outer element", () => {
  it("only when it is rtl or ltr", () => {
    expect(blockToHtml(blk("paragraph", { text: "a" }, {}, "rtl"))).toBe('<p dir="rtl">a</p>');
    expect(blockToHtml(blk("paragraph", { text: "a" }, {}, "ltr"))).toBe('<p dir="ltr">a</p>');
    expect(blockToHtml(blk("paragraph", { text: "a" }, {}, "auto"))).toBe("<p>a</p>");
    expect(blockToHtml(blk("paragraph", { text: "a" }, {}, "sideways"))).toBe("<p>a</p>");
    expect(blockToHtml(blk("paragraph", { text: "a" }))).toBe("<p>a</p>");
  });

  it("on every kind of outer element", () => {
    const html = (type: string, content: unknown, props: Record<string, unknown> = {}) => blockToHtml(blk(type, content, props, "rtl"));
    expect(html("heading", { text: "h" }, { level: 2 })).toBe('<h2 dir="rtl">h</h2>');
    expect(html("quote", "q")).toBe('<blockquote dir="rtl">q</blockquote>');
    expect(html("callout", "c")).toBe('<aside class="callout" dir="rtl">💡 c</aside>');
    expect(html("codeBlock", "x")).toBe('<pre dir="rtl"><code>x</code></pre>');
    expect(html("divider", null)).toBe('<hr dir="rtl">');
    expect(html("equation", "x")).toBe('<pre class="equation" dir="rtl">x</pre>');
    expect(html("table", { rows: [["a"]] })).toBe('<table dir="rtl"><thead><tr><th>a</th></tr></thead></table>');
    expect(html("image", null, { url: "/a.png", alt: "a" })).toBe('<figure dir="rtl"><img src="/a.png" alt="a"></figure>');
    expect(html("toggle", "s")).toBe('<details dir="rtl"><summary>s</summary></details>');
    expect(html("guidance", { recipe: "r" })).toBe('<div class="island island-guidance" dir="rtl"><p>r</p></div>');
    expect(html("bulletListItem", "a")).toBe('<ul><li dir="rtl">a</li></ul>');
    expect(html("embed", {}, { url: "https://e.test" })).toBe('<p dir="rtl"><a href="https://e.test" rel="noopener noreferrer">embed: https://e.test</a></p>');
  });

  it("per list row inside one merged list", () => {
    expect(blocksToHtml([blk("bulletListItem", "a", {}, "rtl"), blk("bulletListItem", "b", {}, "ltr"), blk("bulletListItem", "c")])).toBe(
      '<ul><li dir="rtl">a</li><li dir="ltr">b</li><li>c</li></ul>',
    );
  });
});

// ─── Mentions ───────────────────────────────────────────────────────────────

describe("blockMentions", () => {
  it("finds an inline mention of each kind, once per (kind, id), in document order", () => {
    const b = para1(mention("page", "p1", "A"), t(" "), mention("user", "u1", "U"), mention("page", "p1", "A again"), mention("task", "t1"), mention("page", "p2"), mention("task", "p1"));
    expect(blockMentions(b)).toEqual([
      { kind: "page", id: "p1" },
      { kind: "user", id: "u1" },
      { kind: "task", id: "t1" },
      { kind: "page", id: "p2" },
      { kind: "task", id: "p1" },
    ]);
  });

  it("finds mentions at any depth: callout, quote, list item, table cell, toggle summary and body, column", () => {
    const m = (id: string) => mention("page", id);
    const blocks: [StoredBlock, string[]][] = [
      [blk("callout", { type: "callout", attrs: { icon: "x", color: "blue" }, content: [para(m("c1")), para(m("c2"))] }), ["c1", "c2"]],
      [blk("quote", { type: "blockquote", content: [para(m("q1"))] }), ["q1"]],
      [blk("bulletListItem", { type: "bulletList", content: [{ type: "listItem", content: [para(m("l1")), { type: "bulletList", content: [{ type: "listItem", content: [para(m("l2"))] }] }] }] }), ["l1", "l2"]],
      [blk("table", { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [para(m("h1"))] }, { type: "tableCell", content: [para(m("h2"))] }] }] }), ["h1", "h2"]],
      [blk("toggle", { type: "toggle", content: [{ type: "toggleSummary", content: [m("s1")] }, { type: "toggleBody", content: [para(m("b1")), { type: "callout", content: [para(m("b2"))] }] }] }), ["s1", "b1", "b2"]],
      [blk("columnList", { type: "columnList", content: [{ type: "column", content: [para(m("k1"))] }, { type: "column", content: [para(m("k2"))] }] }), ["k1", "k2"]],
      [blk("heading", { type: "heading", content: [m("h")] }, { level: 2 }), ["h"]],
      [blk("checkListItem", { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [para(m("t1"))] }] }), ["t1"]],
    ];
    for (const [b, ids] of blocks) expect(blockMentions(b).map((x) => x.id), b.type).toEqual(ids);
  });

  it("finds a pageMention island by content.pageId and by props.pageId", () => {
    expect(blockMentions(blk("pageMention", { pageId: "c1" }))).toEqual([{ kind: "page", id: "c1" }]);
    expect(blockMentions(blk("pageMention", { text: "Plan" }, { pageId: "p1" }))).toEqual([{ kind: "page", id: "p1" }]);
    expect(blockMentions(blk("pageMention", { pageId: "c1" }, { pageId: "p1" }))).toEqual([
      { kind: "page", id: "c1" },
      { kind: "page", id: "p1" },
    ]);
    expect(blockMentions(blk("pageMention", { pageId: "same" }, { pageId: "same" }))).toEqual([{ kind: "page", id: "same" }]);
  });

  it("finds a taskMention island by taskId", () => {
    expect(blockMentions(blk("taskMention", { taskId: "t1" }))).toEqual([{ kind: "task", id: "t1" }]);
    expect(blockMentions(blk("taskMention", {}, { taskId: "t2" }))).toEqual([{ kind: "task", id: "t2" }]);
  });

  it("finds a pageMention island nested inside a column or a toggle", () => {
    const nested = blk("columnList", {
      columns: [
        { blocks: [{ type: "paragraph", content: "x", props: {} }, { type: "pageMention", content: { pageId: "n1" }, props: {} }] },
        { blocks: [{ type: "pageMention", content: {}, props: { pageId: "n2" } }, { type: "taskMention", content: { taskId: "nt" }, props: {} }] },
      ],
    });
    expect(blockMentions(nested)).toEqual([
      { kind: "page", id: "n1" },
      { kind: "page", id: "n2" },
      { kind: "task", id: "nt" },
    ]);
    const inToggle = blk("toggle", { text: "T", blocks: [{ type: "pageMention", content: { pageId: "tg" }, props: {} }] });
    expect(blockMentions(inToggle)).toEqual([{ kind: "page", id: "tg" }]);
  });

  it("keeps the shapes page-backlink.service.ts recognises today: attrs.entityType/entityId, attrs.pageId, mention nodes inside an island's array content", () => {
    const legacy = para1({ type: "mention", attrs: { entityType: "page", entityId: "e1" } }, { type: "pageMention", attrs: { pageId: "e2" } }, { type: "mention", attrs: { entityType: "task", entityId: "e3" } });
    expect(blockMentions(legacy)).toEqual([
      { kind: "page", id: "e1" },
      { kind: "page", id: "e2" },
      { kind: "task", id: "e3" },
    ]);
    const inIsland = blk("embed", [{ type: "mention", attrs: { entityType: "page", entityId: "i1" } }, { type: "paragraph", content: [{ type: "pageMention", attrs: { pageId: "i2" } }] }]);
    expect(blockMentions(inIsland)).toEqual([
      { kind: "page", id: "i1" },
      { kind: "page", id: "i2" },
    ]);
  });

  it("treats a mention without a kind as a user mention (the schema's default) and ignores unknown kinds and empty ids", () => {
    expect(blockMentions(para1({ type: "mention", attrs: { id: "page-1", label: "Plan" } }))).toEqual([{ kind: "user", id: "page-1" }]);
    expect(blockMentions(para1(mention("doc", "d1"), mention("page", ""), { type: "mention", attrs: { kind: "page", id: 7 } }, { type: "mention" }))).toEqual([]);
  });

  it("finds nothing in blocks without mentions, and does not read props of text blocks or other islands", () => {
    expect(blockMentions(para1(t("plain")))).toEqual([]);
    expect(blockMentions(blk("paragraph", { text: "x" }, { pageId: "p1" }))).toEqual([]);
    expect(blockMentions(blk("embed", {}, { pageId: "p1", sourceId: "s" }))).toEqual([]);
    expect(blockMentions(blk("guidance", { recipe: "r", pageId: "p9" }))).toEqual([]);
    expect(blockMentions(blk("divider", null))).toEqual([]);
  });
});

// ─── The Markdown ⇄ {text} symmetry (assistant tools) ───────────────────────

describe("assistant symmetry: normalizeInput({content: {text: blockInlineMarkdown(b)}, props}) equals normalizeBlock(b)", () => {
  const tricky = [
    "plain words",
    "5 * 3 = 15",
    "snake_case_name and __init__",
    "**not bold",
    "a * b * c",
    "`unclosed",
    "[not a link](https://e.test) literal",
    "back\\slash and C:\\dir\\*file",
    "trailing backslash\\",
    "\\\\ double and \\* star",
    "*lead star",
    "_under_ and *star*",
    "x ** y ** z",
    "see [1] and [2]",
    "(parens) and ] alone",
    "مرحبا بالعالم **",
    "emoji 🎉 *ok*",
    "line one\nline two\n\nline four",
    "  leading and trailing  ",
    "***",
    "_",
    "*",
    "`",
    "[",
    "]",
    "\\",
  ];

  const symmetric = (b: StoredBlock, content: (md: string) => unknown = (md) => ({ text: md })) => {
    const md = blockInlineMarkdown(b);
    expect(md, JSON.stringify(b)).not.toBeNull();
    // direction and props are not part of the text: the tool keeps them as they are
    const rewritten: StoredBlock = { id: b.id, type: b.type, content: content(md as string), props: b.props, ...(b.direction !== undefined ? { direction: b.direction } : {}) };
    expect(normalizeInput(rewritten), JSON.stringify(md)).toEqual(normalizeBlock(b));
  };

  it("holds for the literal characters of text with Markdown-looking content, in every text block type", () => {
    for (const s of tricky) {
      for (const type of ["paragraph", "heading", "bulletListItem", "numberedListItem", "quote", "callout"]) {
        const node = type === "heading" ? { type: "heading", attrs: { level: 3 }, content: [] } : null;
        const lines = s.split("\n");
        const inline = lines.flatMap((line, i) => (i === 0 ? [] : [br]).concat(line === "" ? [] : [t(line)]));
        // build the stored block from a node so the characters are literal, not parsed
        const stored =
          type === "paragraph"
            ? blk(type, para(...inline))
            : type === "heading"
              ? blk(type, { ...(node as DocNode), content: inline }, { level: 3 })
              : type === "bulletListItem"
                ? blk(type, { type: "bulletList", content: [{ type: "listItem", content: [para(...inline)] }] })
                : type === "numberedListItem"
                  ? blk(type, { type: "orderedList", content: [{ type: "listItem", content: [para(...inline)] }] })
                  : type === "quote"
                    ? blk(type, { type: "blockquote", content: [para(...inline)] })
                    : blk(type, { type: "callout", attrs: { icon: "💡", color: "blue" }, content: [para(...inline)] }, { icon: "💡", color: "blue" });
        // `{text}` reads a blank line in a callout as a paragraph break: a callout whose one paragraph holds two hard breaks in a row is not covered
        if (type === "callout" && s.includes("\n\n")) continue;
        symmetric(stored);
      }
    }
  });

  it("a callout paragraph with two hard breaks in a row has no {text} (the blank line would become a paragraph break)", () => {
    const b = blk("callout", { type: "callout", attrs: { icon: "💡", color: "blue" }, content: [para(t("a"), br, br, t("b"))] }, { icon: "💡", color: "blue" });
    expect(blockInlineMarkdown(b)).toBeNull();
  });

  it("holds for marks: bold, italic, code, links, hard breaks and Markdown characters inside marked text", () => {
    const inlines: DocNode[][] = [
      [t("a "), t("b", bold), t(" c "), t("i", italic), t(" "), t("c*d", code), t(" "), t("l", link("https://e.test/x"))],
      [t("x*y", bold), t(" and "), t("snake_case", italic)],
      [t("a "), t("[b]", bold), t(" 5 * 3")],
      [t("l_1_", link("https://e.test/a_b_c", bold)), br, t("next line")],
      [t("a "), t("b", link("/rel", bold, italic)), t(" end")],
      [t("a\\"), t("b", bold)],
      [t("*"), t("b", bold), t("*")],
      [t("x"), br, br, t("y")],
    ];
    for (const inline of inlines) {
      symmetric(blk("paragraph", para(...inline)));
      symmetric(blk("heading", { type: "heading", content: inline }, { level: 2 }));
      symmetric(blk("bulletListItem", { type: "bulletList", content: [{ type: "listItem", content: [para(...inline)] }] }));
      symmetric(blk("quote", { type: "blockquote", content: [para(...inline)] }));
    }
  });

  it("holds for a checked item when the tool passes checked next to text", () => {
    const b = blk("checkListItem", { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [para(t("done "), t("really", bold))] }] });
    symmetric(b, (md) => ({ text: md, checked: true }));
    symmetric(checkRow("a * b", false));
  });

  it("holds for code and equation, whose text is raw", () => {
    symmetric(blk("codeBlock", { text: "a = **1**\n\n\tb\\n" }, { language: "py" }));
    symmetric(blk("equation", "a_1 * b^2 \\frac{x}{y}"));
  });

  it("holds for a multi-paragraph callout written as paragraphs separated by a blank line", () => {
    const b = blk("callout", { type: "callout", attrs: { icon: "⚠️", color: "red" }, content: [para(t("one *")), para(t("two", bold))] }, { icon: "⚠️", color: "red" });
    symmetric(b);
  });

  it("holds for every fixture whose content is a single paragraph, item, or code or equation text", () => {
    let checked = 0;
    for (const f of allFixtures) {
      const b = normalizeBlock(f.raw);
      const node = b.content as DocNode;
      const single = (n: DocNode | undefined) => n?.content?.length === 1 && n.content[0]?.type === "paragraph";
      const symmetricShape =
        ["paragraph", "heading", "codeBlock", "equation"].includes(b.type) ||
        (["bulletListItem", "numberedListItem", "checkListItem"].includes(b.type) && node.content?.length === 1 && single(node.content[0])) ||
        (b.type === "quote" && single(node)) ||
        (b.type === "callout" && single(node));
      if (!symmetricShape) continue;
      checked++;
      const isCheck = b.type === "checkListItem";
      const checkedState = isCheck && node.content?.[0]?.attrs?.checked === true;
      symmetric(b, (md) => (isCheck ? { text: md, checked: checkedState } : { text: md }));
    }
    expect(checked).toBeGreaterThan(30);
  });

  it("holds for inline content with mentions and strike, in every text block type", () => {
    const inline = [t("see "), mention("page", "p1", "Plan"), t(" and "), t("old", strike), t(" "), mention("user", "u_2", "a*b"), t(" "), t("x", [...bold, ...strike]), br, mention("task", "t-3", "Fix it")];
    const wrap: Record<string, (i: DocNode[]) => StoredBlock> = {
      paragraph: (i) => blk("paragraph", para(...i)),
      heading: (i) => blk("heading", { type: "heading", attrs: { level: 3 }, content: i.filter((n) => n.type !== "hardBreak") }, { level: 3 }),
      bulletListItem: (i) => blk("bulletListItem", { type: "bulletList", content: [{ type: "listItem", content: [para(...i)] }] }),
      numberedListItem: (i) => blk("numberedListItem", { type: "orderedList", content: [{ type: "listItem", content: [para(...i)] }] }),
      quote: (i) => blk("quote", { type: "blockquote", content: [para(...i)] }),
      callout: (i) => blk("callout", { type: "callout", attrs: { icon: "💡", color: "blue" }, content: [para(...i)] }, { icon: "💡", color: "blue" }),
    };
    for (const [type, make] of Object.entries(wrap)) {
      const b = make(inline);
      const md = blockInlineMarkdown(b) as string;
      expect(md, type).toContain("[@Plan](mention:page:p1)");
      expect(md, type).toContain("~~old~~");
      symmetric(b);
      // and the mention is still found (its backlink survives the tool round trip)
      const back = normalizeInput({ id: "b", type, content: { text: md }, props: b.props });
      expect(blockMentions(back), type).toEqual([
        { kind: "page", id: "p1" },
        { kind: "user", id: "u_2" },
        { kind: "task", id: "t-3" },
      ]);
    }
  });

  it("gives no text for blocks that are not a single piece of text", () => {
    for (const type of ["divider", "table", "toggle", "columnList", "image", "embed", "guidance"]) {
      expect(blockInlineMarkdown(blk(type, {})), type).toBeNull();
    }
  });
});

// ─── inlineToMarkdown: property tests ───────────────────────────────────────

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["alpha", "b2", "x*y", "a_b", "5 * 3", "snake_case", "[br]", "\\", "`", "(p)", "ünï", "مرحبا", "**", "_", "*", "\\*", "a*", "_x", "x_", "](", "[a](https://e.test)", "~~s~~", "C:\\dir", "end\\", "***", "__", "a``b", "it's", "<b>&</b>", "100%", "-", "#", "> q", "1."];
const CODE_WORDS = ["code", "a*b", "x_y", "f(x)", "a`b", "[l](u)", "**", "\\n", "a b", "x\\"];
const HREFS = ["https://e.test/a", "http://x.y/p?q=1#z", "mailto:a@e.test", "/docs/page", "#sec", "https://e.test/a_b_c", "https://e.test/*x*", "https://e.test/a%20b", "https://e.test/x_", "https://e.test/**"];
const LINK_WORDS = ["link", "two words", "x*y", "a_b", "5 * 3", "end\\", "(p)"];

type Piece = { text: string; marks: Marks; node?: DocNode } | "br";

const MENTION_LABELS = ["Plan", "a*b", "a_b", "x*y", "~~s~~", "5 * 3", "مرحبا", "(p)", "end\\", "**", "@x", "tab\there"];
const MENTION_IDS = ["p1", "a_b", "x-y", "ID_9", "n"];

/** Seeded random inline content that the writer can spell exactly: runs have no edge whitespace and italic is not glued to letters. */
function spellable(next: () => number): DocNode[] {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] as T;
  const pieces: Piece[] = [];
  const count = 1 + Math.floor(next() * 7);
  for (let i = 0; i < count; i++) {
    const r = next();
    if (r < 0.08) {
      pieces.push("br");
    } else if (r < 0.38) {
      pieces.push({ text: pick(WORDS) + (next() < 0.3 ? ` ${pick(WORDS)}` : ""), marks: [] });
    } else if (r < 0.46) {
      pieces.push({ text: pick(CODE_WORDS), marks: code });
    } else if (r < 0.54) {
      pieces.push({ text: "", marks: [], node: mention(pick(["page", "task", "user"]), pick(MENTION_IDS), pick(MENTION_LABELS)) });
    } else {
      const marks: Marks = [];
      const wantLink = next() < 0.3;
      const wantBold = next() < 0.5;
      const wantItalic = next() < 0.4 || (!wantLink && !wantBold);
      if (wantLink) marks.push({ type: "link", attrs: { href: pick(HREFS) } });
      if (wantBold) marks.push({ type: "bold" });
      if (wantItalic) marks.push({ type: "italic" });
      if (next() < 0.25) marks.push({ type: "strike" });
      const word = wantLink ? pick(LINK_WORDS) : pick(WORDS);
      // a link's text cannot hold [ or ] (class 4)
      const raw = (word + (next() < 0.3 ? ` ${pick(WORDS)}` : "")).trim();
      let text = (wantLink ? raw.replace(/[[\]]/g, "") : raw).trim() || "w";
      // an italic run that ends in * or _ and touches a bold marker has no spelling (class 11)
      if (wantItalic && /[*_]$/.test(text)) text += "z";
      pieces.push({ text, marks });
    }
    // sometimes separate pieces with plain space, so adjacent runs are not glued
    if (next() < 0.4) pieces.push({ text: " ", marks: [] });
  }
  // an italic run is not allowed to touch a letter or digit of its neighbour
  const isItalic = (p: Piece | undefined) => p !== undefined && p !== "br" && p.marks.some((m) => m.type === "italic");
  const alnum = /[\p{L}\p{N}]/u;
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i] as Piece;
    if (p === "br") continue;
    const prev = pieces[i - 1];
    const nxt = pieces[i + 1];
    if (isItalic(p) && prev && prev !== "br" && !isItalic(prev) && alnum.test(prev.text.slice(-1))) {
      pieces.splice(i, 0, { text: " ", marks: [] });
      i++;
    }
    if (isItalic(p) && nxt && nxt !== "br" && !isItalic(nxt) && alnum.test(nxt.text.slice(0, 1))) {
      pieces.splice(i + 1, 0, { text: " ", marks: [] });
    }
  }
  return pieces.map((p) => (p === "br" ? br : p.node ? p.node : p.marks.length > 0 ? t(p.text, p.marks) : t(p.text)));
}

/** Random inline content that may need the writer's fallbacks: edge whitespace, glued italic, odd code and links, strike, mentions. */
function adversarial(next: () => number): DocNode[] {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] as T;
  const texts = [...WORDS, " ", "  a ", "a ", " b", "x\ny", "`a", "a`", "a`b``c", "a]b", "[a", "a b ", "tab\t", "x\\", "\\\\", "\\*"];
  const hrefs = [...HREFS, "javascript:alert(1)", "https://e.test/a b", "https://e.test/a(b)", "", "ftp://x", " https://x"];
  const out: DocNode[] = [];
  const count = 1 + Math.floor(next() * 9);
  for (let i = 0; i < count; i++) {
    const r = next();
    if (r < 0.08) out.push(br);
    else if (r < 0.14) out.push(mention(pick(["page", "task", "user", "project"]), pick(["id", "a b", "", "x".repeat(65)]), pick(["Plan", "a*b", "[x]", "a]b", "a\nb", "~~s~~"])));
    else {
      const marks: Marks = [];
      if (next() < 0.3) marks.push({ type: "link", attrs: { href: pick(hrefs) } });
      if (next() < 0.35) marks.push({ type: "bold" });
      if (next() < 0.35) marks.push({ type: "italic" });
      if (next() < 0.15) marks.push({ type: "code" });
      if (next() < 0.1) marks.push({ type: "strike" });
      out.push(t(pick(texts), marks));
    }
  }
  return out;
}

describe("inlineToMarkdown round trip", () => {
  it("parseInlineMarkdown(inlineToMarkdown(nodes)) equals the nodes for 400 seeded random inline arrays", () => {
    const next = rng(20261215);
    let withMarks = 0;
    for (let n = 0; n < 400; n++) {
      const nodes = spellable(next);
      const md = inlineToMarkdown(nodes);
      if (nodes.some((x) => x.marks && x.marks.length > 0)) withMarks++;
      expect(parseInlineMarkdown(md), `${JSON.stringify(nodes)}\n=> ${JSON.stringify(md)}`).toEqual(merged(nodes));
    }
    expect(withMarks).toBeGreaterThan(300);
  });

  it("the text is exact for 600 seeded random arrays that may need a fallback (marks may be lost, characters never)", () => {
    const next = rng(77);
    for (let n = 0; n < 600; n++) {
      const nodes = adversarial(next);
      const md = inlineToMarkdown(nodes);
      const back = parseInlineMarkdown(md);
      // mentions are written as "@label"; text containing a newline becomes hard breaks
      const expected = textOf(nodes);
      expect(textOf(back), `${JSON.stringify(nodes)}\n=> ${JSON.stringify(md)}`).toBe(expected);
    }
  });

  it("is stable: writing what was read gives the same Markdown", () => {
    const next = rng(5);
    for (let n = 0; n < 200; n++) {
      const nodes = adversarial(next);
      const once = inlineToMarkdown(nodes);
      expect(inlineToMarkdown(parseInlineMarkdown(once)), JSON.stringify(once)).toBe(once);
    }
  });

  it("escapes as little as it can: 5 * 3, snake_case and a lone backslash stay as typed", () => {
    expect(inlineToMarkdown([t("5 * 3")])).toBe("5 * 3");
    expect(inlineToMarkdown([t("snake_case and a*b")])).toBe("snake_case and a*b");
    expect(inlineToMarkdown([t("C:\\dir\\file")])).toBe("C:\\dir\\file");
    expect(inlineToMarkdown([t("see [1] and a]b")])).toBe("see [1] and a]b");
    expect(inlineToMarkdown([t("a ** b")])).toBe("a ** b");
    expect(inlineToMarkdown([t("* item")])).toBe("* item");
  });

  it("escapes every character the parser would read as formatting", () => {
    expect(inlineToMarkdown([t("*x*")])).toBe("\\*x\\*");
    expect(inlineToMarkdown([t("**x**")])).toBe("\\*\\*x\\*\\*");
    expect(inlineToMarkdown([t("_x_")])).toBe("\\_x\\_");
    expect(inlineToMarkdown([t("`x`")])).toBe("\\`x\\`");
    expect(inlineToMarkdown([t("[a](https://e.test)")])).toBe("\\[a](https://e.test)");
    expect(inlineToMarkdown([t("\\*")])).toBe("\\\\\\*");
    expect(inlineToMarkdown([t("a\\")])).toBe("a\\");
    expect(inlineToMarkdown([t("a\\"), t("b", bold)])).toBe("a\\\\**b**");
  });

  it("uses _ for italic next to bold so the stars do not run together", () => {
    expect(inlineToMarkdown([t("a", bold), t("b", italic)])).toBe("**a**_b_");
    expect(inlineToMarkdown([t("a", italic), t("b", bold)])).toBe("_a_**b**");
    expect(inlineToMarkdown([t("x", [...bold, ...italic])])).toBe("**_x_**");
    expect(inlineToMarkdown([t("x", italic)])).toBe("*x*");
  });

  it("nests link, bold and italic so a bold run spans a link", () => {
    expect(inlineToMarkdown([t("a ", bold), t("b", link("https://e.test", bold)), t(" c", bold)])).toBe("**a [b](https://e.test) c**");
  });

  it("puts a link whose url holds a star or underscore outside the other marks", () => {
    const nodes = [t("a", bold), t("b", link("https://e.test/*x*", bold)), t("c", bold)];
    expect(inlineToMarkdown(nodes)).toBe("**a**[**b**](https://e.test/*x*)**c**");
    expect(parseInlineMarkdown(inlineToMarkdown(nodes))).toEqual(nodes);
  });

  it("class 10: bold or italic cut by a link whose target holds * or _ also loses the whitespace at the cut", () => {
    const nodes = [t("a ", bold), t("b", link("https://e.test/*x*", bold)), t(" c", bold)];
    expect(parseInlineMarkdown(inlineToMarkdown(nodes))).toEqual([t("a", bold), t(" "), t("b", link("https://e.test/*x*", bold)), t(" "), t("c", bold)]);
  });

  it("writes a hard break as a newline and an empty array as an empty string", () => {
    expect(inlineToMarkdown([t("a"), br, t("b")])).toBe("a\nb");
    expect(inlineToMarkdown([])).toBe("");
    expect(inlineToMarkdown([br])).toBe("\n");
  });
});

describe("mentions survive the Markdown round trip", () => {
  const roundTrip = (nodes: DocNode[]) => parseInlineMarkdown(inlineToMarkdown(nodes));

  it("writes every spellable mention as [@label](mention:kind:id) and reads the same node back", () => {
    expect(inlineToMarkdown([t("see "), mention("page", "p1", "Plan"), t(" now")])).toBe("see [@Plan](mention:page:p1) now");
    expect(inlineToMarkdown([mention("task", "t_9-x", "Ship it")])).toBe("[@Ship it](mention:task:t_9-x)");
    expect(inlineToMarkdown([mention("user", "u1", "Ana")])).toBe("[@Ana](mention:user:u1)");
    for (const m of [mention("page", "p1", "Plan"), mention("task", "T", "x*y"), mention("user", "a_b", "a_b"), mention("page", "p", "~~s~~"), mention("page", "p", "@x"), mention("user", "u", "مرحبا")]) {
      expect(roundTrip([t("a "), m, t(" b")]), JSON.stringify(m)).toEqual([t("a "), m, t(" b")]);
      expect(roundTrip([m]), JSON.stringify(m)).toEqual([m]);
    }
  });

  it("a mention without a kind is a user", () => {
    expect(inlineToMarkdown([{ type: "mention", attrs: { id: "u1", label: "Ana" } }])).toBe("[@Ana](mention:user:u1)");
  });

  it("keeps the mention outside bold, italic, strike and links that surround it", () => {
    const m = mention("page", "p1", "Plan");
    expect(roundTrip([t("a", bold), m, t("b", bold)])).toEqual([t("a", bold), m, t("b", bold)]);
    expect(roundTrip([t("a", italic), m, t("b", [...bold, ...strike])])).toEqual([t("a", italic), m, t("b", [...bold, ...strike])]);
    expect(roundTrip([t("a", link("https://e.test")), m])).toEqual([t("a", link("https://e.test")), m]);
  });

  it("two mentions in a row, and a mention at the ends of a line", () => {
    const a = mention("page", "p1", "A");
    const b = mention("task", "t1", "B");
    expect(roundTrip([a, b])).toEqual([a, b]);
    expect(roundTrip([a, br, b])).toEqual([a, br, b]);
  });

  it("text that looks like the mention spelling stays text", () => {
    for (const text of ["[@Plan](mention:page:p1)", "x [@a](mention:task:t1) y"]) {
      expect(roundTrip([t(text)]), text).toEqual([t(text)]);
    }
  });

  it("the HTML reader keeps a mention as plain non-clickable text", () => {
    const html = blockToHtml(para1(t("see "), mention("page", "p1", "Plan")));
    expect(html).toBe('<p>see <span class="mention">@Plan</span></p>');
    expect(html).not.toContain("<a");
    expect(html).not.toContain("mention:page");
  });
});

describe("strike-through survives the Markdown round trip", () => {
  const roundTrip = (nodes: DocNode[]) => parseInlineMarkdown(inlineToMarkdown(nodes));

  it("writes ~~x~~ and reads it back, alone and with other marks", () => {
    expect(inlineToMarkdown([t("a "), t("x", strike), t(" b")])).toBe("a ~~x~~ b");
    for (const marks of [strike, [...bold, ...strike], [...italic, ...strike], [...bold, ...italic, ...strike], [...link("https://e.test"), ...strike], [...link("https://e.test"), ...bold, ...italic, ...strike]]) {
      expect(roundTrip([t("a "), t("x y", marks), t(" b")]), JSON.stringify(marks)).toEqual([t("a "), t("x y", marks), t(" b")]);
    }
  });

  it("strike text next to differently marked text", () => {
    expect(roundTrip([t("a", strike), t("b", [...bold, ...strike]), t("c", bold)])).toEqual([t("a", strike), t("b", [...bold, ...strike]), t("c", bold)]);
  });

  it("whitespace at the edge of a strike run moves out of the mark, like bold", () => {
    expect(roundTrip([t(" a ", strike)])).toEqual([t(" "), t("a", strike), t(" ")]);
    expect(roundTrip([t("  ", strike)])).toEqual([t("  ")]);
  });

  it("text that looks like a strike run stays text", () => {
    for (const text of ["~~x~~", "a ~~ b ~~ c", "~~", "~", "a~b", "~~~x~~~", "x~ ~y", "\\~~x~~"]) {
      expect(roundTrip([t(text)]), text).toEqual([t(text)]);
    }
    expect(inlineToMarkdown([t("~~x~~")])).toBe("\\~\\~x\\~\\~");
    expect(inlineToMarkdown([t("a ~~ b ~~ c")])).toBe("a ~~ b ~~ c");
    expect(inlineToMarkdown([t("a~b")])).toBe("a~b");
  });

  it("text ending in ~ next to a strike run does not run the tildes together", () => {
    expect(roundTrip([t("a~"), t("x", strike)])).toEqual([t("a~"), t("x", strike)]);
    expect(roundTrip([t("x", strike), t("~b")])).toEqual([t("x", strike), t("~b")]);
  });

  it("a link whose target holds ~~ goes outside strike", () => {
    const nodes = [t("a", strike), t("b", link("https://e.test/~~x~~", strike)), t("c", strike)];
    expect(roundTrip(nodes)).toEqual(nodes);
  });

  it("the HTML reader writes <s>, the plain-text reader no markers", () => {
    expect(blockToHtml(para1(t("a "), t("x", strike)))).toBe("<p>a <s>x</s></p>");
    expect(blockPlainText(para1(t("a "), t("x", strike)))).toBe("a x");
  });
});

describe("inline content with no Markdown spelling: the text stays exact and only the mark is lost", () => {
  const roundTrip = (nodes: DocNode[]) => parseInlineMarkdown(inlineToMarkdown(nodes));

  it("class 1: bold or italic around edge whitespace moves the whitespace out of the mark", () => {
    expect(inlineToMarkdown([t("a ", bold), t("b")])).toBe("**a** b");
    expect(roundTrip([t("a ", bold), t("b")])).toEqual([t("a", bold), t(" b")]);
    expect(roundTrip([t(" a", italic)])).toEqual([t(" "), t("a", italic)]);
    expect(roundTrip([t("  ", bold)])).toEqual([t("  ")]);
  });

  it("class 2: an italic run touching a letter or digit loses the italic (both * and _ need a gap there)", () => {
    expect(roundTrip([t("x"), t("y", italic), t("z")])).toEqual([t("xyz")]);
    expect(roundTrip([t("(x"), t("y", italic), t("z")])).toEqual([t("(xyz")]);
    expect(roundTrip([t("("), t("y", italic), t(")")])).toEqual([t("("), t("y", italic), t(")")]);
    expect(roundTrip([t("2", italic), t("3")])).toEqual([t("23")]);
  });

  it("class 3: code that cannot be fenced loses the code mark", () => {
    expect(roundTrip([t("`a", code)])).toEqual([t("`a")]);
    expect(roundTrip([t("a`", code)])).toEqual([t("a`")]);
    expect(roundTrip([t("a`b``c", code)])).toEqual([t("a`b``c")]);
    // spellable with a double fence: kept
    expect(inlineToMarkdown([t("a`b", code)])).toBe("``a`b``");
    expect(roundTrip([t("a`b", code)])).toEqual([t("a`b", code)]);
    expect(roundTrip([t("a``b", code)])).toEqual([t("a``b", code)]);
  });

  it("class 4: a link whose text holds [ or ] loses the link", () => {
    expect(roundTrip([t("a]b", link("https://e.test"))])).toEqual([t("a]b")]);
    expect(roundTrip([t("[a", link("https://e.test"))])).toEqual([t("[a")]);
    expect(roundTrip([t("a", link("https://e.test")), t("]", link("https://e.test"))])).toEqual([t("a]")]);
  });

  it("class 5: a link whose url is not a [^\\s()]+ safe target loses the link", () => {
    for (const href of ["javascript:alert(1)", "https://e.test/a b", "https://e.test/a(b)", "https://e.test/a)b", "", "ftp://f.test/a", " https://x"]) {
      expect(roundTrip([t("x", link(href))]), href).toEqual([t("x")]);
    }
  });

  it("class 6: code with another mark is written as code", () => {
    expect(roundTrip([t("c", [...bold, ...code])])).toEqual([t("c", code)]);
    expect(roundTrip([t("c", [...link("https://e.test"), ...code])])).toEqual([t("c", code)]);
  });

  it("class 7: a mention whose label holds [ ] or a line break, or whose kind or id has no spelling, is written as the text @label", () => {
    const written = (m: DocNode) => inlineToMarkdown([t("see "), m]);
    expect(written(mention("page", "p1", "a]b"))).toBe("see @a]b");
    expect(written(mention("page", "p1", "a[b"))).toBe("see @a[b");
    expect(written(mention("page", "p1", "a\nb"))).toBe("see @a\nb");
    expect(written(mention("project", "p1", "Plan"))).toBe("see @Plan");
    expect(written(mention("page", "a b", "Plan"))).toBe("see @Plan");
    expect(written(mention("page", "", "Plan"))).toBe("see @Plan");
    expect(written(mention("page", "a".repeat(65), "Plan"))).toBe("see @Plan");
    expect(written({ type: "mention", attrs: { kind: "page", label: "Plan" } })).toBe("see @Plan");
    expect(roundTrip([mention("page", "p1", "a]b")])).toEqual([t("@a]b")]);
    expect(roundTrip([mention("project", "p1", "Plan")])).toEqual([t("@Plan")]);
    // no label at all: nothing is written, as before
    expect(inlineToMarkdown([t("x"), { type: "mention", attrs: { kind: "page", id: "p1" } }])).toBe("x");
  });

  it("strike is spelled ~~x~~ (class 8 is gone); only unknown marks are dropped, the text kept", () => {
    expect(inlineToMarkdown([t("gone", strike)])).toBe("~~gone~~");
    expect(roundTrip([t("gone", strike)])).toEqual([t("gone", strike)]);
    expect(inlineToMarkdown([t("x", [{ type: "underline" }])])).toBe("x");
    expect(inlineToMarkdown([t("x", [{ type: "highlight", attrs: { color: "red" } }, ...strike])])).toBe("~~x~~");
  });

  it("class 9: a carriage return right before a hard break is read back as a line ending and lost", () => {
    expect(textOf(roundTrip([t("a\r"), br, t("b")]))).toBe("a\nb");
  });

  it("text containing a newline is written as a hard break", () => {
    expect(roundTrip([t("a\nb")])).toEqual([t("a"), br, t("b")]);
  });
});

// ─── Fix round 1 ─────────────────────────────────────────────────────────────

describe("blockInlineMarkdown returns null unless the block is exactly one {text}", () => {
  const li = (...content: DocNode[]): DocNode => ({ type: "listItem", content });
  const callout = (...content: DocNode[]) => blk("callout", { type: "callout", attrs: { icon: "💡", color: "blue" }, content }, { icon: "💡", color: "blue" });
  const bulletList = (...items: DocNode[]): DocNode => ({ type: "bulletList", content: items });
  const heading = (text: string): DocNode => ({ type: "heading", attrs: { level: 2 }, content: [t(text)] });

  it("a callout with a child that is not a paragraph", () => {
    expect(blockInlineMarkdown(callout(para(t("intro")), bulletList(li(para(t("x")))), heading("H")))).toBeNull();
    expect(blockInlineMarkdown(callout(para(t("intro")), heading("H")))).toBeNull();
  });

  it("a quote with a code block", () => {
    const quote = blk("quote", { type: "blockquote", content: [para(t("a")), { type: "codeBlock", attrs: { language: "js" }, content: [t("x = 1")] }] });
    expect(blockInlineMarkdown(quote)).toBeNull();
  });

  it("a list row whose item holds a nested list", () => {
    const row = blk("bulletListItem", { type: "bulletList", content: [li(para(t("top")), bulletList(li(para(t("nested")))))] });
    expect(blockInlineMarkdown(row)).toBeNull();
  });

  it("a list row with more than one item, bullet, numbered and check", () => {
    expect(blockInlineMarkdown(blk("bulletListItem", { type: "bulletList", content: [li(para(t("a"))), li(para(t("b")))] }))).toBeNull();
    expect(blockInlineMarkdown(blk("numberedListItem", { type: "orderedList", content: [li(para(t("a"))), li(para(t("b")))] }))).toBeNull();
    const checks = blk("checkListItem", {
      type: "taskList",
      content: [
        { type: "taskItem", attrs: { checked: true }, content: [para(t("a"))] },
        { type: "taskItem", attrs: { checked: false }, content: [para(t("b"))] },
      ],
    });
    expect(blockInlineMarkdown(checks)).toBeNull();
  });

  it("a list item with two paragraphs, and a mention without a label", () => {
    expect(blockInlineMarkdown(blk("bulletListItem", { type: "bulletList", content: [li(para(t("a")), para(t("b")))] }))).toBeNull();
    expect(blockInlineMarkdown(para1(t("x"), { type: "mention", attrs: { kind: "page", id: "p1" } }))).toBeNull();
  });

  it("still gives the text for every shape that is exactly one {text}", () => {
    expect(blockInlineMarkdown(para1(t("a "), t("b", bold)))).toBe("a **b**");
    expect(blockInlineMarkdown(bulletRow("item"))).toBe("item");
    expect(blockInlineMarkdown(checkRow("todo", true))).toBe("todo");
    expect(blockInlineMarkdown(callout(para(t("one")), para(t("two"))))).toBe("one\n\ntwo");
    expect(blockInlineMarkdown(blk("quote", { type: "blockquote", content: [para(t("q"))] }))).toBe("q");
    expect(blockInlineMarkdown(blk("codeBlock", { text: "a\n\nb" }, { language: "ts" }))).toBe("a\n\nb");
    expect(blockInlineMarkdown(blk("equation", { text: "x^2" }))).toBe("x^2");
    expect(blockInlineMarkdown(para1(t("see "), mention("page", "p1", "Plan")))).toBe("see [@Plan](mention:page:p1)");
  });

  it("tolerates only bold, italic, strike and code marks and whitespace at a mark edge", () => {
    // bold around edge whitespace: the whitespace leaves the mark, the text is the same
    expect(blockInlineMarkdown(para1(t("a ", bold), t("b")))).toBe("**a** b");
    expect(blockInlineMarkdown(para1(t(" a", italic), t("b", strike)))).toBe(" *a*~~b~~");
    // a code span that cannot be fenced loses the code mark
    expect(blockInlineMarkdown(para1(t("`a", code)))).toBe("\\`a");
  });

  it("is null when the write-back would lose a mention node", () => {
    const m = (attrs: Record<string, unknown>) => blockInlineMarkdown(para1(t("see "), { type: "mention", attrs }));
    expect(m({ kind: "page", id: "a.b", label: "P" })).toBeNull();
    expect(m({ kind: "page", id: "", label: "P" })).toBeNull();
    expect(m({ kind: "page", id: "a".repeat(65), label: "P" })).toBeNull();
    expect(m({ kind: "page", id: "p1", label: "[Draft] Plan" })).toBeNull();
    expect(m({ kind: "page", id: "p1", label: "a]b" })).toBeNull();
    expect(m({ kind: "page", id: "p1", label: "a\nb" })).toBeNull();
    expect(m({ kind: "project", id: "p1", label: "P" })).toBeNull();
    expect(m({ kind: "page", id: "p1", label: "P", extra: "x" })).toBeNull();
    expect(m({ kind: "page", id: "p1" })).toBeNull();
    expect(blockInlineMarkdown(blk("heading", { type: "heading", attrs: { level: 2 }, content: [mention("page", "a b", "P")] }, { level: 2 }))).toBeNull();
    // and in a list row, a quote and a callout
    expect(blockInlineMarkdown(blk("bulletListItem", { type: "bulletList", content: [{ type: "listItem", content: [para(mention("page", "a.b", "P"))] }] }))).toBeNull();
    expect(blockInlineMarkdown(blk("quote", { type: "blockquote", content: [para(mention("page", "a.b", "P"))] }))).toBeNull();
  });

  it("is null when the write-back would lose a link", () => {
    const l = (href: string) => blockInlineMarkdown(para1(t("see", link(href))));
    expect(l("https://e.test/a b")).toBeNull();
    expect(l("https://e.test/a(b)")).toBeNull();
    expect(l("https://e.test/a)b")).toBeNull();
    expect(blockInlineMarkdown(para1(t("a]b", link("https://e.test"))))).toBeNull();
    expect(blockInlineMarkdown(para1(t("[a", link("https://e.test"))))).toBeNull();
  });

  it("is null for a link with an unsafe target too (the stored mark would be lost)", () => {
    expect(blockInlineMarkdown(para1(t("see", link("javascript:alert(1)"))))).toBeNull();
    expect(blockInlineMarkdown(para1(t("see", link(""))))).toBeNull();
  });

  it("still gives the text for a spellable mention and a spellable link, alone and with bold", () => {
    expect(blockInlineMarkdown(para1(t("see "), mention("page", "p1", "Plan")))).toBe("see [@Plan](mention:page:p1)");
    expect(blockInlineMarkdown(para1(mention("user", "u_1", "a*b"), t(" x", bold)))).toBe("[@a*b](mention:user:u_1) **x**");
    expect(blockInlineMarkdown(para1(t("see", link("https://e.test/a?b=1"))))).toBe("[see](https://e.test/a?b=1)");
    expect(blockInlineMarkdown(para1(t("see ", [...link("https://e.test"), ...bold])))).toBe("[**see** ](https://e.test)");
  });

  it("the export keeps writing @label for a mention and bare text for a link it cannot spell", () => {
    expect(blockToMarkdown(para1(t("see "), mention("page", "a.b", "P")))).toBe("see @P");
    expect(blockToMarkdown(para1(t("see", link("https://e.test/a b"))))).toBe("see");
    expect(blocksToMarkdown([para1(t("see "), mention("page", "p1", "[Draft] Plan"))])).toBe("see @[Draft] Plan");
  });

  it("guard by construction: whatever it returns, writing it back normalises to the same block (except marks)", () => {
    const strip = (n: unknown): unknown => {
      if (Array.isArray(n)) return n.map(strip);
      if (n !== null && typeof n === "object") {
        const { marks: _marks, ...rest } = n as Record<string, unknown>;
        return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, strip(v)]));
      }
      return n;
    };
    const shapes: StoredBlock[] = [
      ...buildAllShapesPage(),
      ...allFixtures.map((f) => f.raw),
      callout(para(t("intro")), bulletList(li(para(t("x")))), heading("H")),
      blk("bulletListItem", { type: "bulletList", content: [li(para(t("top")), bulletList(li(para(t("nested")))))] }),
    ];
    let given = 0;
    for (const b of shapes) {
      const text = blockInlineMarkdown(b);
      if (text === null) continue;
      given++;
      const n = normalizeBlock(b);
      const content = n.type === "checkListItem" ? { text, checked: JSON.stringify(n.content).includes('"checked":true') } : { text };
      const back = normalizeInput({ id: n.id, type: n.type, content, props: n.props, direction: n.direction });
      // a mention may come back as @label text and merged text nodes; compare the plain text and the structure
      expect(blockPlainText(back), JSON.stringify(b)).toBe(blockPlainText(n));
      expect(JSON.stringify(strip(back.content)).replace(/\{"type":"text","text":"[^"]*"\}/g, "T"), JSON.stringify(b)).toBe(JSON.stringify(strip(n.content)).replace(/\{"type":"text","text":"[^"]*"\}/g, "T"));
    }
    expect(given).toBeGreaterThan(20);
  });
});

describe("a backslash-slash target is not a safe link (browsers read /\\host as //host)", () => {
  it("renders the text without an anchor in HTML and Markdown", () => {
    for (const href of ["/\\evil.test", "/\\/evil.test", "\\/evil.test", "/\\\\evil.test"]) {
      const b = para1(t("x", link(href)));
      expect(blockToHtml(b), href).toBe("<p>x</p>");
      expect(blockToMarkdown(b), href).toBe("x");
    }
  });

  it("//evil.test is external: the anchor carries rel", () => {
    expect(blockToHtml(para1(t("x", link("//evil.test/x"))))).toBe('<p><a href="//evil.test/x" rel="noopener noreferrer">x</a></p>');
  });

  it("an embed island with such a url renders no anchor", () => {
    expect(blockToHtml(blk("embed", {}, { url: "/\\evil.test" }))).not.toContain("<a");
  });
});

describe("an inline pageMention node with an id and no kind is a page", () => {
  it("is reported as page", () => {
    expect(blockMentions(para1({ type: "pageMention", attrs: { id: "p9" } }))).toEqual([{ kind: "page", id: "p9" }]);
    expect(blockMentions(para1({ type: "mention", attrs: { id: "u9" } }))).toEqual([{ kind: "user", id: "u9" }]);
    expect(blockMentions(para1({ type: "mention", attrs: { kind: "task", id: "t1" } }))).toEqual([{ kind: "task", id: "t1" }]);
  });
});

describe("HTML image alt falls back to the caption, as Markdown does", () => {
  it("uses the caption when there is no alt", () => {
    const b = blk("image", null, { url: "https://e.test/a.png", caption: "A cat" });
    expect(blockToHtml(b)).toBe('<figure><img src="https://e.test/a.png" alt="A cat"><figcaption>A cat</figcaption></figure>');
    expect(blockToMarkdown(b)).toBe("![A cat](https://e.test/a.png)");
  });

  it("keeps the alt when there is one", () => {
    const b = blk("image", null, { url: "https://e.test/a.png", alt: "cat", caption: "A cat" });
    expect(blockToHtml(b)).toContain('alt="cat"');
  });
});

describe("Markdown export keeps hard breaks and paragraphs", () => {
  it("writes a hard break as backslash + newline in blockToMarkdown and blocksToMarkdown", () => {
    expect(blockToMarkdown(para1(t("a"), br, t("b")))).toBe("a\\\nb");
    expect(blocksToMarkdown([para1(t("a"), br, t("b"), br, br, t("c")), para1(t("d"))])).toBe("a\\\nb\\\n\\\nc\n\nd");
  });

  it("blockInlineMarkdown keeps the bare newline", () => {
    expect(blockInlineMarkdown(para1(t("a"), br, t("b")))).toBe("a\nb");
  });

  it("a text backslash before a hard break stays a literal backslash", () => {
    expect(blockToMarkdown(para1(t("a\\"), br, t("b")))).toBe("a\\\\\\\nb");
  });

  it("drops a trailing hard break (it would be a literal backslash at the end of the block)", () => {
    expect(blockToMarkdown(para1(t("a"), br))).toBe("a");
  });

  it("a heading and a toggle summary turn hard breaks into spaces", () => {
    expect(blockToMarkdown(blk("heading", { type: "heading", attrs: { level: 2 }, content: [t("a"), br, t("b")] }, { level: 2 }))).toBe("## a b");
  });

  it("escapes a line that would be read as a setext underline", () => {
    expect(blockToMarkdown(para1(t("a"), br, t("--")))).toBe("a\\\n\\--");
    expect(blockToMarkdown(para1(t("a"), br, t("==")))).toBe("a\\\n\\==");
    expect(blockToMarkdown(para1(t("a"), br, t("=")))).toBe("a\\\n\\=");
    expect(blockToMarkdown(para1(t("a"), br, t("-")))).toBe("a\\\n\\-");
  });

  it("trims indentation that would make a code block", () => {
    expect(blockToMarkdown(para1(t("    code")))).toBe("code");
    expect(blockToMarkdown(para1(t("a"), br, t("\tcode")))).toBe("a\\\ncode");
    expect(blockToMarkdown(para1(t("   three")))).toBe("   three");
  });
});

describe("the right-to-left letter ranges are written as escapes", () => {
  it("has no invisible characters in the source of read.ts", () => {
    const src = readFileSync(new URL("../read.ts", import.meta.url), "utf8");
    // a byte order mark, zero-width and bidi control characters hide in a literal range
    expect(src).not.toMatch(/[​-‏‪-‮⁠-⁤﻿]/);
    expect(src).toContain("\\u0590-\\u08FF");
  });

  it("detects rtl at the edges of each range", () => {
    for (const ch of ["א", "ا", "ܐ", "ހ", "ߊ", "ࢠ", "יִ", "ﭐ", "ﷰ", "ﹰ", "ﻼ"]) {
      expect(detectBlockDirection(para1(t(`${ch} x`))), ch.codePointAt(0)?.toString(16)).toBe("rtl");
    }
    for (const ch of ["a", "я", "中", "\u0561"]) expect(detectBlockDirection(para1(t(ch))), ch).toBe("ltr");
  });
});

describe("the island key rule skips snake_case and kebab-case keys too", () => {
  it("leaves out page_id, image_url, media-id, owner_color, row_type", () => {
    const b = blk("guidance", { page_id: "p1", image_url: "/img/a.png", "media-id": "m7", owner_color: "red", row_type: "h", note_text: "hello", cover: "Cover text", userId: "u1" });
    expect(blockPlainText(b)).toBe("hello\nCover text");
  });

  it("still reads keys that only contain such a word inside", () => {
    const b = blk("guidance", { video: "Video notes", identity: "Who", valid: "Yes", my_idea: "Idea" });
    expect(blockPlainText(b)).toBe("Video notes\nWho\nYes\nIdea");
  });
});

describe("the Markdown writer is local and linear", () => {
  const noMarks = (md: string) => parseInlineMarkdown(md).map((n) => (n.type === "hardBreak" ? "\n" : n.type === "mention" ? `@${String(n.attrs?.label ?? "")}` : (n.text ?? ""))).join("");

  function marked(next: () => number, size: number): DocNode[] {
    const words = ["alpha", "beta", "gamma", "delta", "epsilon"];
    const out: DocNode[] = [];
    let len = 0;
    while (len < size) {
      const w = words[Math.floor(next() * words.length)] as string;
      const kind = Math.floor(next() * 7);
      const marks: Marks = kind === 0 ? bold : kind === 1 ? italic : kind === 2 ? code : kind === 3 ? link("https://e.test/a") : kind === 4 ? strike : [];
      out.push(marks.length > 0 ? t(w, marks) : t(w), t(" "));
      len += w.length + 1;
    }
    return out;
  }

  function adversarialLong(next: () => number, size: number): DocNode[] {
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] as T;
    const texts = ["alpha", "b2", "x*y", "a_b", "5 * 3", "[br]", "\\", "`", "(p)", " ", "  a ", "a ", " b", "a`b``c", "a]b", "[a", " word ", "ünï", "**", "_", "~~s~~"];
    const hrefs = ["https://e.test/a", "https://e.test/*x*", "javascript:alert(1)", "https://e.test/a b", "/docs", "https://e.test/~~"];
    const out: DocNode[] = [];
    let len = 0;
    while (len < size) {
      const marks: Marks = [];
      if (next() < 0.2) marks.push({ type: "link", attrs: { href: pick(hrefs) } });
      if (next() < 0.35) marks.push({ type: "bold" });
      if (next() < 0.35) marks.push({ type: "italic" });
      if (next() < 0.1) marks.push({ type: "code" });
      if (next() < 0.2) marks.push({ type: "strike" });
      const text = pick(texts);
      out.push(marks.length > 0 ? t(text, marks) : t(text));
      len += text.length;
    }
    return out;
  }

  it("50 KB of ordinary marked prose: time in proportion to the text, text and marks exact", () => {
    expectInProportion("ordinary prose", (size) => marked(rng(11), size), inlineToMarkdown, 50_000);
    const nodes = marked(rng(11), 50_000);
    expect(parseInlineMarkdown(inlineToMarkdown(nodes))).toEqual(merged(nodes));
  }, 60_000);

  it("a 50,000-character adversarial italic/strike/bold paragraph: time in proportion to the text, text exact", () => {
    expectInProportion("adversarial marks", (size) => adversarialLong(rng(7), size), inlineToMarkdown, 50_000);
    const nodes = adversarialLong(rng(7), 50_000);
    expect(noMarks(inlineToMarkdown(nodes))).toBe(textOf(nodes));
  }, 60_000);

  it("50,000 characters with no whitespace to cut at, one unspellable spot after another: time in proportion to the text", () => {
    const check = (name: string, parts: DocNode[]) => {
      const make = (size: number) => Array.from({ length: Math.ceil(size / 4) }, () => parts).flat();
      expectInProportion(name, make, inlineToMarkdown, 50_000);
      const nodes = make(50_000);
      expect(noMarks(inlineToMarkdown(nodes))).toBe(textOf(nodes));
    };
    // An unfenceable code span between italic, strike and bold; then edge whitespace and a link with * in its target.
    check("unfenceable code", [t("a", italic), t("b", strike), t("c", bold), t("`", code)]);
    check("edge whitespace", [t(" a ", [...italic, ...strike, ...bold]), t("x", [...link("https://e.test/*x*"), ...bold])]);
  }, 60_000);

  it("one unspellable spot costs only its own piece: the marks around it survive", () => {
    const nodes = [t("a", bold), t(" "), t("x", [...link("https://e.test/a b")]), t(" "), t("c", italic), t(" "), t("`a", code), t(" "), t("d", strike)];
    expect(parseInlineMarkdown(inlineToMarkdown(nodes))).toEqual([t("a", bold), t(" x "), t("c", italic), t(" `a "), t("d", strike)]);
  });
});

// ─── Every reader accepts every stored shape and never throws ───────────────

describe("every reader accepts any stored shape", () => {
  const readers = (b: StoredBlock) => {
    blockPlainText(b);
    blockToMarkdown(b);
    blockToHtml(b);
    blockMentions(b);
    detectBlockDirection(b);
    blocksToMarkdown([b, b]);
    blocksToHtml([b, b]);
    blockInlineMarkdown(b);
  };

  it("runs over every raw fixture", () => {
    for (const f of allFixtures) expect(() => readers(f.raw), f.name).not.toThrow();
  });

  it("runs over the all-shapes page and the mixed page", () => {
    for (const b of buildAllShapesPage()) expect(() => readers(b), b.id).not.toThrow();
    expect(() => blocksToMarkdown(buildMixedPage())).not.toThrow();
    expect(() => blocksToHtml(buildMixedPage())).not.toThrow();
    expect(blocksToMarkdown(buildAllShapesPage()).length).toBeGreaterThan(500);
    expect(blocksToHtml(buildAllShapesPage()).length).toBeGreaterThan(500);
  });

  // a correctness sweep over thousands of shapes, not a timing test: the generous limit keeps it from failing on a loaded machine
  it("runs over the hostile shapes of the normaliser's unrecognised-content cases and more", { timeout: 120_000 }, () => {
    const contents: unknown[] = [
      null,
      undefined,
      "",
      0,
      1.5,
      true,
      [],
      {},
      [null],
      [[["x"]]],
      { note: "hello" },
      [{ foo: 1 }],
      { title: "t" },
      { code: "x=1" },
      { latex: "x^2" },
      { src: "u" },
      { items: ["a"] },
      { cells: [1] },
      { cols: 2 },
      { text: {} },
      { text: null, rows: "x" },
      { rows: [[{}], null, 5, "x", { cells: "no" }] },
      { columns: [1, null, "s", { blocks: [null, {}, { type: "island", attrs: 1 }, { type: 5 }] }] },
      { text: "T", blocks: [{ type: "codeBlock", content: { code: "x" }, props: {} }] },
      { text: "T", blocks: "no" },
      { blocks: [{ type: "toggle", content: { text: "n", blocks: [{ type: "column", content: { text: "deep" } }] } }] },
      { type: "doc", content: [{ type: "paragraph" }, null, 5, { type: "heading", attrs: null, content: [{ type: "text" }] }] },
      { type: "paragraph", content: [{ type: "text", text: "x", marks: [null, { type: "link" }, { type: "link", attrs: { href: 5 } }, { type: "bold", attrs: null }] }] },
      { type: "taskList", content: [{ type: "taskItem" }, { type: "listItem", content: [5] }] },
      { type: "table", content: [{ type: "tableRow" }, { type: "tableRow", content: [{ type: "tableCell" }, 5] }] },
      { type: "mention", attrs: { kind: ["page"], id: {} } },
      { __proto__: { polluted: 1 }, constructor: "x", text: "p" },
      JSON.parse('{"__proto__": {"x": 1}, "text": "proto"}'),
      Array.from({ length: 300 }, (_, i) => ({ type: "text", text: `n${i}`, marks: [{ type: "bold" }] })),
    ];
    const types = [...TEXT_BLOCK_TYPES, ...ISLAND_BLOCK_TYPES, "mystery", "constructor", "bulletList", "orderedList", "horizontalRule"];
    const propsList: unknown[] = [{}, null, 5, [], { level: "x", url: 5, language: {}, icon: [], alt: null, caption: 1, pageId: 5, title: {} }, { language: "ts", level: 2 }];
    let ran = 0;
    for (const type of types) {
      for (const content of contents) {
        for (const props of propsList) {
          for (const direction of [undefined, "rtl", "sideways"]) {
            const b = { id: "h", type, content, props, direction } as StoredBlock;
            expect(() => readers(b), `${type} ${JSON.stringify(content)} ${JSON.stringify(props)}`).not.toThrow();
            ran++;
          }
        }
      }
    }
    expect(ran).toBeGreaterThan(5000);
  });

  it("returns strings and arrays of the documented types", () => {
    for (const f of allFixtures) {
      expect(typeof blockPlainText(f.raw)).toBe("string");
      expect(typeof blockToMarkdown(f.raw)).toBe("string");
      expect(typeof blockToHtml(f.raw)).toBe("string");
      expect(Array.isArray(blockMentions(f.raw))).toBe(true);
      expect(["auto", "ltr", "rtl"]).toContain(detectBlockDirection(f.raw));
    }
  });
});

describe("a legacy row reads the same as its normalised form (every fixture of Task 2)", () => {
  for (const f of allLegacyFixtures) {
    it(f.name, () => {
      expect(blockPlainText(f.raw)).toBe(blockPlainText(f.expected));
      expect(blockToMarkdown(f.raw)).toBe(blockToMarkdown(f.expected));
      expect(blockToHtml(f.raw)).toBe(blockToHtml(f.expected));
      expect(blockMentions(f.raw)).toEqual(blockMentions(f.expected));
      expect(detectBlockDirection(f.raw)).toBe(detectBlockDirection(f.expected));
    });
  }

  it("plain text of the text in a fixture is the text a person reads", () => {
    const text = (id: string) => blockPlainText((allLegacyFixtures.find((f) => f.raw.id === id) as { raw: StoredBlock }).raw);
    expect(text("p-md")).toBe("Hello bold and it and code and site\nsecond line");
    expect(text("p-two")).toBe("first\nsecond");
    expect(text("tb-cells")).toBe("H1\tH2\nxy\t");
    expect(text("t-blocks")).toBe("More info\nChild text\nSub");
    expect(text("col-two")).toBe("Left\nRight\nh\nc");
  });
});
