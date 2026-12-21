/**
 * Legacy block rows and the canonical form each one must become.
 *
 * Shared by the normalisation tests here and by later tasks (schema, readers,
 * Yjs bridge, production conversion report). Not exported from the package
 * index. The expected outputs are written out by hand, never derived from
 * `normalizeBlock`, so a fixture is a statement about the format.
 *
 * Every `raw` is a shape that older code stored:
 * - the editor: paragraphs as a Tiptap `doc`; strings or arrays for the rest;
 *   toggles as `{text, blocks}`, columns as `{columns:[{blocks}]}`, tables as `{rows}`;
 * - the assistant tools: `{text}` (Markdown) or a bare string;
 * - the demo seed: raw ProseMirror nodes with `type` copied from the node, and
 *   node names the editor does not know (`bulletList`, `orderedList`, ...);
 * - the Markdown/HTML export: BlockNote-style runs with `styles` / `href`.
 */
import type { CanonicalBlock, DocNode, StoredBlock } from "../types.js";

export type Fixture = { name: string; raw: StoredBlock; expected: CanonicalBlock };

function json<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

const text = (t: string, marks?: NonNullable<DocNode["marks"]>): DocNode => (marks ? { type: "text", text: t, marks } : { type: "text", text: t });
const para = (...inline: DocNode[]): DocNode => (inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" });
const br: DocNode = { type: "hardBreak" };
const bold = [{ type: "bold" }];
const italic = [{ type: "italic" }];

function row(id: string, type: string, content: unknown, props: unknown, direction?: string): StoredBlock {
  return direction === undefined ? { id, type, content, props } : { id, type, content, props, direction };
}

function out(id: string, type: string, content: unknown, props: Record<string, unknown> = {}, direction: "auto" | "ltr" | "rtl" = "auto"): CanonicalBlock {
  return { id, type, content, props, direction };
}

function listItem(...inline: DocNode[]): DocNode {
  return { type: "listItem", content: [para(...inline)] };
}
function taskItem(checked: boolean, ...inline: DocNode[]): DocNode {
  return { type: "taskItem", attrs: { checked }, content: [para(...inline)] };
}

// Seed builders: raw ProseMirror nodes.
const seedBullets: DocNode = {
  type: "bulletList",
  content: [listItem(text("Alpha")), listItem(text("Beta"))],
};
const seedOrdered: DocNode = {
  type: "orderedList",
  content: [listItem(text("First")), listItem(text("Second"))],
};
const seedTasks: DocNode = {
  type: "taskList",
  content: [taskItem(false, text("Write spec")), taskItem(true, text("Ship it"))],
};
const seedQuote: DocNode = { type: "blockquote", content: [para(text("Seeded quote"))] };

const embedProps = { sourceType: "task", sourceId: "task-1", viewConfig: { layout: "table" } };

/** One fixture per legacy shape. `isCanonical(raw)` is false for each. */
export const legacyFixtures: Fixture[] = [
  // ── paragraph ──────────────────────────────────────────────────────────────
  {
    name: "paragraph from a Tiptap doc",
    raw: row("p-doc", "paragraph", { type: "doc", content: [para(text("Hello "), text("world", bold))] }, {}, "auto"),
    expected: out("p-doc", "paragraph", para(text("Hello "), text("world", bold))),
  },
  {
    name: "paragraph from a Markdown string",
    raw: row(
      "p-md",
      "paragraph",
      "Hello **bold** and *it* and `code` and [site](https://example.test/a?b=1)\nsecond line",
      {},
    ),
    expected: out(
      "p-md",
      "paragraph",
      para(
        text("Hello "),
        text("bold", bold),
        text(" and "),
        text("it", italic),
        text(" and "),
        text("code", [{ type: "code" }]),
        text(" and "),
        text("site", [{ type: "link", attrs: { href: "https://example.test/a?b=1" } }]),
        br,
        text("second line"),
      ),
    ),
  },
  {
    name: "paragraph from {text} with null props",
    raw: row("p-text", "paragraph", { text: "From the assistant" }, null, "rtl"),
    expected: out("p-text", "paragraph", para(text("From the assistant")), {}, "rtl"),
  },
  {
    name: "paragraph from a Tiptap doc with two paragraphs",
    raw: row("p-two", "paragraph", { type: "doc", content: [para(text("first")), para(text("second", italic))] }, {}, "auto"),
    expected: out("p-two", "paragraph", para(text("first"), br, text("second", italic))),
  },
  {
    name: "paragraph from BlockNote-style runs",
    raw: row(
      "p-runs",
      "paragraph",
      [
        { type: "text", text: "Run ", styles: {} },
        { type: "text", text: "bold", styles: { bold: true } },
        { type: "link", href: "https://e.test", content: [{ type: "text", text: "link", styles: { italic: true } }] },
      ],
      {},
      "auto",
    ),
    expected: out(
      "p-runs",
      "paragraph",
      para(text("Run "), text("bold", bold), text("link", [{ type: "link", attrs: { href: "https://e.test" } }, { type: "italic" }])),
    ),
  },
  {
    name: "paragraph from null content",
    raw: row("p-null", "paragraph", null, {}, "auto"),
    expected: out("p-null", "paragraph", para()),
  },
  {
    name: "paragraph from an empty string with an invalid direction",
    raw: row("p-empty", "paragraph", "", {}, "sideways"),
    expected: out("p-empty", "paragraph", para()),
  },

  // ── heading ────────────────────────────────────────────────────────────────
  {
    name: "heading from a string, level 7 clamps to 4",
    raw: row("h-str", "heading", "Quarterly **plan**", { level: 7 }, "auto"),
    expected: out("h-str", "heading", { type: "heading", content: [text("Quarterly "), text("plan", bold)] }, { level: 4 }),
  },
  {
    name: "heading from {text} without a level",
    raw: row("h-text", "heading", { text: "Intro" }, {}, "auto"),
    expected: out("h-text", "heading", { type: "heading", content: [text("Intro")] }, { level: 2 }),
  },
  {
    name: "heading from a seed node",
    raw: row("h-seed", "heading", { type: "heading", attrs: { level: 2 }, content: [text("Engineering Handbook")] }, {}, "auto"),
    expected: out("h-seed", "heading", { type: "heading", content: [text("Engineering Handbook")] }, { level: 2 }),
  },
  {
    name: "heading level 0 clamps to 1",
    raw: row("h-low", "heading", "Low", { level: 0 }, "auto"),
    expected: out("h-low", "heading", { type: "heading", content: [text("Low")] }, { level: 1 }),
  },

  // ── lists ──────────────────────────────────────────────────────────────────
  {
    name: "bulletListItem from an array of items",
    raw: row("l-bullet", "bulletListItem", [{ text: "a" }, { text: "b", checked: true }], {}, "auto"),
    expected: out("l-bullet", "bulletListItem", { type: "bulletList", content: [listItem(text("a")), listItem(text("b"))] }),
  },
  {
    name: "numberedListItem from an array of items",
    raw: row("l-numbered", "numberedListItem", [{ text: "a" }, { text: "b", checked: true }], {}, "auto"),
    expected: out("l-numbered", "numberedListItem", { type: "orderedList", content: [listItem(text("a")), listItem(text("b"))] }),
  },
  {
    name: "checkListItem from an array of items",
    raw: row("l-check", "checkListItem", [{ text: "a" }, { text: "b", checked: true }], {}, "auto"),
    expected: out("l-check", "checkListItem", { type: "taskList", content: [taskItem(false, text("a")), taskItem(true, text("b"))] }),
  },
  {
    // main's ListBlock.parseItems: one item per line, empty lines dropped (phase 9 fix round 1, C1).
    name: "bulletListItem from a multi-line string is one item per line, empty lines dropped",
    raw: row("l-str", "bulletListItem", "one\n\ntwo **b**", {}, "auto"),
    expected: out("l-str", "bulletListItem", { type: "bulletList", content: [listItem(text("one")), listItem(text("two "), text("b", bold))] }),
  },
  {
    name: "numberedListItem from a multi-line {text} is one item per line",
    raw: row("l-text", "numberedListItem", { text: "x\ny" }, {}, "auto"),
    expected: out("l-text", "numberedListItem", { type: "orderedList", content: [listItem(text("x")), listItem(text("y"))] }),
  },
  {
    name: "checkListItem from {text, checked} is one unchecked item per line, as main shows it",
    raw: row("l-check-text", "checkListItem", { text: "buy\nsell", checked: true }, {}, "auto"),
    expected: out("l-check-text", "checkListItem", { type: "taskList", content: [taskItem(false, text("buy")), taskItem(false, text("sell"))] }),
  },
  {
    name: "a heading keeps every backslash main shows (no escapes in stored text)",
    raw: row("h-bs", "heading", "\\\\server\\share\\_tmp", { level: 2 }, "auto"),
    expected: out("h-bs", "heading", { type: "heading", content: [text("\\\\server\\share\\_tmp")] }, { level: 2 }),
  },
  {
    name: "a stored paragraph's text is Markdown, as main reads it: an escaped star stays a star",
    raw: row("p-esc", "paragraph", { text: "a \\*b\\* and C:\\dir" }, {}, "auto"),
    expected: out("p-esc", "paragraph", para(text("a *b* and C:\\dir"))),
  },
  {
    name: "bulletListItem from an empty array keeps one empty item",
    raw: row("l-empty", "bulletListItem", [], {}, "auto"),
    expected: out("l-empty", "bulletListItem", { type: "bulletList", content: [listItem()] }),
  },
  {
    name: "seed bulletList is renamed to bulletListItem",
    raw: row("s-bullet", "bulletList", json(seedBullets), {}, "auto"),
    expected: out("s-bullet", "bulletListItem", json(seedBullets)),
  },
  {
    name: "seed orderedList is renamed to numberedListItem",
    raw: row("s-ordered", "orderedList", json(seedOrdered), {}, "auto"),
    expected: out("s-ordered", "numberedListItem", json(seedOrdered)),
  },
  {
    name: "numberedList with items is renamed to numberedListItem",
    raw: row("s-numbered", "numberedList", [{ text: "one" }, { text: "two" }], {}, "auto"),
    expected: out("s-numbered", "numberedListItem", { type: "orderedList", content: [listItem(text("one")), listItem(text("two"))] }),
  },
  {
    name: "seed taskList is renamed to checkListItem",
    raw: row("s-tasks", "taskList", json(seedTasks), {}, "auto"),
    expected: out("s-tasks", "checkListItem", json(seedTasks)),
  },

  // ── quote, callout, code, divider ─────────────────────────────────────────
  {
    name: "quote from a string",
    raw: row("q-str", "quote", "Be **kind**", {}, "auto"),
    expected: out("q-str", "quote", { type: "blockquote", content: [para(text("Be "), text("kind", bold))] }),
  },
  {
    name: "seed blockquote is renamed to quote",
    raw: row("q-seed", "blockquote", json(seedQuote), {}, "auto"),
    expected: out("q-seed", "quote", json(seedQuote)),
  },
  {
    name: "callout with a legacy emoji becomes icon",
    raw: row("c-emoji", "callout", "Heads up", { emoji: "💡" }, "auto"),
    expected: out("c-emoji", "callout", { type: "callout", content: [para(text("Heads up"))] }, { icon: "💡", color: "blue" }),
  },
  {
    name: "callout with icon and colour keeps both",
    raw: row("c-icon", "callout", { text: "Careful" }, { icon: "⚠️", color: "red" }, "auto"),
    expected: out("c-icon", "callout", { type: "callout", content: [para(text("Careful"))] }, { icon: "⚠️", color: "red" }),
  },
  {
    name: "callout without props takes the reader's defaults",
    raw: row("c-default", "callout", "Plain", {}, "auto"),
    expected: out("c-default", "callout", { type: "callout", content: [para(text("Plain"))] }, { icon: "💡", color: "blue" }),
  },
  {
    name: "codeBlock from a string keeps blank lines and tabs verbatim",
    raw: row("k-str", "codeBlock", "function f() {\n\n\treturn 1;\n}\n", { language: "typescript" }, "auto"),
    expected: out("k-str", "codeBlock", { type: "codeBlock", content: [text("function f() {\n\n\treturn 1;\n}\n")] }, { language: "typescript" }),
  },
  {
    name: "codeBlock from {text} without a language",
    raw: row("k-text", "codeBlock", { text: "SELECT *\n  FROM t;" }, {}, "auto"),
    expected: out("k-text", "codeBlock", { type: "codeBlock", content: [text("SELECT *\n  FROM t;")] }, { language: "plaintext" }),
  },
  {
    name: "seed codeBlock node with a null language takes plaintext",
    raw: row("k-seed", "codeBlock", { type: "codeBlock", attrs: { language: null }, content: [text("a = 1")] }, {}, "auto"),
    expected: out("k-seed", "codeBlock", { type: "codeBlock", content: [text("a = 1")] }, { language: "plaintext" }),
  },
  {
    name: "divider from null content",
    raw: row("d-null", "divider", null, {}, "auto"),
    expected: out("d-null", "divider", { type: "horizontalRule" }),
  },
  {
    name: "seed horizontalRule is renamed to divider",
    raw: row("d-seed", "horizontalRule", { type: "horizontalRule" }, {}, "auto"),
    expected: out("d-seed", "divider", { type: "horizontalRule" }),
  },

  // ── toggle, columns ───────────────────────────────────────────────────────
  {
    name: "toggle with a summary and nested blocks (one island inside)",
    raw: row(
      "t-blocks",
      "toggle",
      {
        text: "More **info**",
        blocks: [
          { type: "paragraph", content: "Child text", props: {} },
          { type: "heading", content: "Sub", props: { level: 3 } },
          { type: "embed", content: {}, props: json(embedProps) },
        ],
      },
      {},
      "auto",
    ),
    expected: out("t-blocks", "toggle", {
      type: "toggle",
      content: [
        { type: "toggleSummary", content: [text("More "), text("info", bold)] },
        {
          type: "toggleBody",
          content: [
            para(text("Child text")),
            { type: "heading", attrs: { level: 3 }, content: [text("Sub")] },
            { type: "island", attrs: { blockType: "embed", content: {}, props: json(embedProps) } },
          ],
        },
      ],
    }),
  },
  {
    name: "toggle from a bare string has an empty body",
    raw: row("t-str", "toggle", "Just a title", {}, "auto"),
    expected: out("t-str", "toggle", { type: "toggle", content: [{ type: "toggleSummary", content: [text("Just a title")] }, { type: "toggleBody" }] }),
  },
  {
    name: "columnList keeps columnCount and ratio and nests an island",
    raw: row(
      "col-two",
      "columnList",
      {
        columns: [
          {
            blocks: [
              { type: "paragraph", content: "Left", props: {} },
              { type: "embed", content: {}, props: json(embedProps) },
            ],
          },
          {
            blocks: [
              { type: "callout", content: "Right", props: { emoji: "💡" } },
              { type: "image", content: "https://cdn.test/a.png", props: {} },
              { type: "table", content: { rows: [["h"], ["c"]] }, props: {} },
            ],
          },
        ],
      },
      { columnCount: 2, ratio: "2:1" },
      "auto",
    ),
    expected: out(
      "col-two",
      "columnList",
      {
        type: "columnList",
        content: [
          {
            type: "column",
            content: [para(text("Left")), { type: "island", attrs: { blockType: "embed", content: {}, props: json(embedProps) } }],
          },
          {
            type: "column",
            content: [
              { type: "callout", attrs: { icon: "💡", color: "blue" }, content: [para(text("Right"))] },
              { type: "image", attrs: { url: "https://cdn.test/a.png", alt: "", width: null } },
              {
                type: "table",
                content: [
                  { type: "tableRow", content: [{ type: "tableHeader", content: [para(text("h"))] }] },
                  { type: "tableRow", content: [{ type: "tableCell", content: [para(text("c"))] }] },
                ],
              },
            ],
          },
        ],
      },
      { columnCount: 2, ratio: "2:1" },
    ),
  },
  {
    name: "columnList without columns becomes two empty columns",
    raw: row("col-none", "columnList", {}, {}, "auto"),
    expected: out("col-none", "columnList", {
      type: "columnList",
      content: [
        { type: "column", content: [para()] },
        { type: "column", content: [para()] },
      ],
    }),
  },
  {
    name: "columnList with an empty column and a {text} column",
    raw: row("col-mixed", "columnList", { columns: [{ blocks: [] }, { text: "Legacy text" }] }, { columnCount: 2, ratio: "1:1" }, "auto"),
    expected: out(
      "col-mixed",
      "columnList",
      { type: "columnList", content: [{ type: "column" }, { type: "column", content: [para(text("Legacy text"))] }] },
      { columnCount: 2, ratio: "1:1" },
    ),
  },

  // ── table, image, equation ────────────────────────────────────────────────
  {
    name: "table from rows, first row becomes header cells",
    raw: row(
      "tb-rows",
      "table",
      {
        rows: [
          ["a", "b"],
          ["c", "d"],
        ],
      },
      {},
      "auto",
    ),
    expected: out("tb-rows", "table", {
      type: "table",
      content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [para(text("a"))] }, { type: "tableHeader", content: [para(text("b"))] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [para(text("c"))] }, { type: "tableCell", content: [para(text("d"))] }] },
      ],
    }),
  },
  {
    name: "table from cell objects, short rows padded",
    raw: row(
      "tb-cells",
      "table",
      { rows: [{ cells: [{ text: "H1" }, { text: "H2" }] }, { cells: [[{ text: "x" }, "y"]] }] },
      {},
      "auto",
    ),
    expected: out("tb-cells", "table", {
      type: "table",
      content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [para(text("H1"))] }, { type: "tableHeader", content: [para(text("H2"))] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [para(text("xy"))] }, { type: "tableCell", content: [para()] }] },
      ],
    }),
  },
  {
    name: "image from props",
    raw: row("i-full", "image", null, { url: "https://cdn.test/cat.png", alt: "A cat", width: 320 }, "auto"),
    expected: out("i-full", "image", { type: "image" }, { url: "https://cdn.test/cat.png", alt: "A cat", width: 320 }),
  },
  {
    name: "image with only a url",
    raw: row("i-url", "image", {}, { url: "https://cdn.test/dog.png" }, "auto"),
    expected: out("i-url", "image", { type: "image" }, { url: "https://cdn.test/dog.png", alt: "", width: null }),
  },
  {
    name: "equation from a string",
    raw: row("e-str", "equation", "E = mc²", {}, "auto"),
    expected: out("e-str", "equation", { type: "equation", attrs: { expression: "E = mc²" } }),
  },
  {
    name: "equation from {text}",
    raw: row("e-text", "equation", { text: "a^2 + b^2 = c^2" }, {}, "auto"),
    expected: out("e-text", "equation", { type: "equation", attrs: { expression: "a^2 + b^2 = c^2" } }),
  },
];

const islandDefaults: Array<[string, unknown, unknown]> = [
  ["embed", {}, json(embedProps)],
  ["button", {}, { label: "Click me", actions: [] }],
  ["form", {}, { title: "Untitled Form", description: "", fields: [], targetType: "base_table", targetId: "", fieldMappings: [], notifyOwner: false, submitLabel: "Submit", successMessage: "Submitted successfully!" }],
  ["progress", { phases: [{ label: "Phase 1", status: "active", description: "" }, { label: "Phase 2", status: "pending", description: "" }] }, {}],
  ["guidance", { recipe: "", quickNotes: "Notes", decisionTree: "", links: [] }, {}],
  ["scorecard", { title: "Scorecard", items: [{ label: "Item 1", score: 0, maxScore: 3, weight: 1 }], thresholds: [{ min: 70, verdict: "Pass", color: "success" }] }, {}],
  ["gate", { title: "Gate Review", items: [{ label: "Requirement 1", checked: false, mandatory: true }] }, {}],
  ["whiteboard", {}, { whiteboardId: "wb-1" }],
  ["whiteboard_embed", {}, { whiteboardId: "wb-2", height: 400 }],
  ["diagram", {}, { whiteboardId: "dg-1" }],
  ["diagram_embed", {}, { whiteboardId: "dg-2" }],
  ["formula", {}, { formulaId: "f-1", inputs: { a: 1 } }],
  ["tableOfContents", {}, { maxLevel: 3 }],
  ["video", { url: "https://video.test/v.mp4" }, { caption: "Intro" }],
  ["file", { url: "https://files.test/a.pdf", name: "a.pdf", size: 1024 }, {}],
  ["bookmark", { url: "https://example.test" }, { title: "Example" }],
  ["pageMention", { pageId: "page-1" }, {}],
  ["taskMention", { taskId: "task-1" }, {}],
  ["synced_ref", {}, { canonicalBlockId: "blk-9" }],
  ["column", { text: "legacy column" }, { ratio: 1 }],
];

/** One fixture per island type: content and props come back untouched. Already canonical. */
export const islandFixtures: Fixture[] = islandDefaults.map(([type, content, props], i) => {
  const id = `isl-${type}`;
  const direction = i % 3 === 0 ? "rtl" : "auto";
  return {
    name: `island ${type}`,
    raw: row(id, type, content, props, direction),
    expected: out(id, type, json(content), json(props) as Record<string, unknown>, direction),
  };
});

/** Islands the normaliser has to default or does not know. `isCanonical(raw)` is false for each. */
export const oddIslandFixtures: Fixture[] = [
  {
    name: "island without props or direction gets {} and auto",
    raw: { id: "isl-noprops", type: "embed", content: { x: 1 }, props: undefined },
    expected: out("isl-noprops", "embed", { x: 1 }),
  },
  {
    name: "unknown type is an island with content and props untouched",
    raw: row("unk-1", "mystery", { a: [1, 2, { b: null }] }, { c: "d" }),
    expected: out("unk-1", "mystery", { a: [1, 2, { b: null }] }, { c: "d" }),
  },
  {
    name: "a type that collides with an Object.prototype property is unknown, not a text block",
    raw: row("unk-2", "constructor", "x", null, "auto"),
    expected: out("unk-2", "constructor", "x"),
  },
];

// ─── Production shapes (measured 2026-12-14, see production-shapes.md) ───────
//
// Each fixture is one stored shape that exists in production, with the rows'
// real `direction` ("auto"). `pool` names the production row group it stands
// for; the 126-block builder draws from the pools in production's proportions.

export type ProductionFixture = Fixture & { pool: string; alreadyCanonical?: boolean };

const prod = (pool: string, f: Fixture, alreadyCanonical = false): ProductionFixture => ({ ...f, pool, alreadyCanonical });
const code = [{ type: "code" }];
const link = (href: string) => [{ type: "link", attrs: { href } }];

const embedA = { filters: [], sourceId: "tbl-1", sourceType: "base_table" };
const embedB = { filters: [{ key: "status", value: "open" }], layout: "board", sourceId: "proj-1", sourceType: "project" };
const embedC = { sourceId: "rt-1", sourceType: "routine", viewConfig: { layout: "table" } };

function same(id: string, type: string, content: unknown, props: Record<string, unknown>): Fixture {
  return { name: "", raw: row(id, type, content, props, "auto"), expected: out(id, type, json(content), json(props)) };
}

export const productionFixtures: ProductionFixture[] = [
  // bulletListItem {text}: one row is one item (4976 rows)
  prod("bulletListItem", {
    name: "production: bulletListItem {text}, one item",
    raw: row("pr-bl-1", "bulletListItem", { text: "Plain item" }, {}, "auto"),
    expected: out("pr-bl-1", "bulletListItem", { type: "bulletList", content: [listItem(text("Plain item"))] }),
  }),
  prod("bulletListItem", {
    name: "production: bulletListItem {text} with bold, inline code and a link",
    raw: row("pr-bl-2", "bulletListItem", { text: "Use **bold**, `code` and [the docs](https://e.test/d)" }, {}, "auto"),
    expected: out("pr-bl-2", "bulletListItem", {
      type: "bulletList",
      content: [listItem(text("Use "), text("bold", bold), text(", "), text("code", code), text(" and "), text("the docs", link("https://e.test/d")))],
    }),
  }),
  prod("bulletListItem", {
    name: "production: bulletListItem {text} that starts with a dash keeps it literal",
    raw: row("pr-bl-3", "bulletListItem", { text: "- already marked" }, {}, "auto"),
    expected: out("pr-bl-3", "bulletListItem", { type: "bulletList", content: [listItem(text("- already marked"))] }),
  }),
  prod("bulletListItem", {
    name: "production: bulletListItem {text} with intraword underscores, spaced stars and real emphasis",
    raw: row("pr-bl-4", "bulletListItem", { text: "snake_case and 5 * 3 * 2 and _emph_ and *star*" }, {}, "auto"),
    expected: out("pr-bl-4", "bulletListItem", {
      type: "bulletList",
      content: [listItem(text("snake_case and 5 * 3 * 2 and "), text("emph", italic), text(" and "), text("star", italic))],
    }),
  }),
  prod("bulletListItem", {
    name: "production: bulletListItem stored as an array with one {text} element",
    raw: row("pr-bl-arr", "bulletListItem", [{ text: "Only item" }], {}, "auto"),
    expected: out("pr-bl-arr", "bulletListItem", { type: "bulletList", content: [listItem(text("Only item"))] }),
  }),
  // numberedListItem, checkListItem
  prod("numberedListItem", {
    name: "production: numberedListItem {text} that starts with a number keeps it literal",
    raw: row("pr-nl-1", "numberedListItem", { text: "1. Step **one**" }, {}, "auto"),
    expected: out("pr-nl-1", "numberedListItem", { type: "orderedList", content: [listItem(text("1. Step "), text("one", bold))] }),
  }),
  prod("checkListItem", {
    name: "production: checkListItem {text}, unchecked, empty props",
    raw: row("pr-cl-1", "checkListItem", { text: "Write the report" }, {}, "auto"),
    expected: out("pr-cl-1", "checkListItem", { type: "taskList", content: [taskItem(false, text("Write the report"))] }),
  }),
  // paragraph {text}
  prod("paragraph", {
    name: "production: paragraph {text} with bold, code, a link and emphasis",
    raw: row("pr-p-1", "paragraph", { text: "A **bold** claim, `x = 1`, see [site](https://e.test) and _this_." }, {}, "auto"),
    expected: out("pr-p-1", "paragraph", para(text("A "), text("bold", bold), text(" claim, "), text("x = 1", code), text(", see "), text("site", link("https://e.test")), text(" and "), text("this", italic), text("."))),
  }),
  prod("paragraph", {
    name: "production: paragraph {text} that starts with a star and a space keeps it literal",
    raw: row("pr-p-2", "paragraph", { text: "* not a list" }, {}, "auto"),
    expected: out("pr-p-2", "paragraph", para(text("* not a list"))),
  }),
  prod("paragraph", {
    name: "production: paragraph {text} that starts with a code fence keeps it literal",
    raw: row("pr-p-3", "paragraph", { text: "```js" }, {}, "auto"),
    expected: out("pr-p-3", "paragraph", para(text("```js"))),
  }),
  prod("paragraph", {
    name: "production: paragraph {text} that starts with a quote marker keeps it literal",
    raw: row("pr-p-4", "paragraph", { text: "> quoted words" }, {}, "auto"),
    expected: out("pr-p-4", "paragraph", para(text("> quoted words"))),
  }),
  // heading {text}
  prod("heading", {
    name: "production: heading {text} with a level",
    raw: row("pr-h-1", "heading", { text: "Overview" }, { level: 3 }, "auto"),
    expected: out("pr-h-1", "heading", { type: "heading", content: [text("Overview")] }, { level: 3 }),
  }),
  prod("heading", {
    name: "production: heading {text} with no props.level renders as level 2 (HeadingBlock default)",
    raw: row("pr-h-2", "heading", { text: "No level" }, {}, "auto"),
    expected: out("pr-h-2", "heading", { type: "heading", content: [text("No level")] }, { level: 2 }),
  }),
  prod("heading", {
    name: "production: heading {text} that starts with a hash keeps it literal",
    raw: row("pr-h-3", "heading", { text: "# Title" }, { level: 1 }, "auto"),
    expected: out("pr-h-3", "heading", { type: "heading", content: [text("# Title")] }, { level: 1 }),
  }),
  // callout {text}
  prod("callout", {
    name: "production: callout {text}, no props",
    raw: row("pr-c-1", "callout", { text: "Remember this" }, {}, "auto"),
    expected: out("pr-c-1", "callout", { type: "callout", content: [para(text("Remember this"))] }, { icon: "💡", color: "blue" }),
  }),
  prod("callout", {
    name: "production: callout {text} with props {emoji} becomes icon",
    raw: row("pr-c-2", "callout", { text: "Watch out" }, { emoji: "⚠️" }, "auto"),
    expected: out("pr-c-2", "callout", { type: "callout", content: [para(text("Watch out"))] }, { icon: "⚠️", color: "blue" }),
  }),
  prod("callout", {
    name: "production: callout {text} with props {variant} keeps variant next to icon and color",
    raw: row("pr-c-3", "callout", { text: "Info" }, { variant: "info" }, "auto"),
    expected: out("pr-c-3", "callout", { type: "callout", content: [para(text("Info"))] }, { variant: "info", icon: "💡", color: "blue" }),
  }),
  prod("callout", {
    name: "production: callout {text} with a blank line is split into paragraphs",
    raw: row("pr-c-4", "callout", { text: "First part\n\nSecond part\nwith a break" }, {}, "auto"),
    expected: out(
      "pr-c-4",
      "callout",
      { type: "callout", content: [para(text("First part")), para(text("Second part"), br, text("with a break"))] },
      { icon: "💡", color: "blue" },
    ),
  }),
  // quote, code
  prod("quote", {
    name: "production: quote {text}",
    raw: row("pr-q-1", "quote", { text: "To be, or not" }, {}, "auto"),
    expected: out("pr-q-1", "quote", { type: "blockquote", content: [para(text("To be, or not"))] }),
  }),
  prod("codeBlock", {
    name: "production: codeBlock {text}, multi-line, verbatim with no Markdown read inside",
    raw: row("pr-k-1", "codeBlock", { text: "# comment\nx = **2**\n\n  `y` = _z_ [a](b)\n```" }, {}, "auto"),
    expected: out("pr-k-1", "codeBlock", { type: "codeBlock", content: [text("# comment\nx = **2**\n\n  `y` = _z_ [a](b)\n```")] }, { language: "plaintext" }),
  }),
  // legacy type names with {text}
  prod("bulletList", {
    name: "production: bulletList {text} (not a node) becomes bulletListItem with one item",
    raw: row("pr-bll-1", "bulletList", { text: "Legacy item" }, {}, "auto"),
    expected: out("pr-bll-1", "bulletListItem", { type: "bulletList", content: [listItem(text("Legacy item"))] }),
  }),
  prod("bulletList", {
    name: "production: bulletList {text} with newlines is one item per line",
    raw: row("pr-bll-2", "bulletList", { text: "line one\nline two\nline three" }, {}, "auto"),
    expected: out("pr-bll-2", "bulletListItem", { type: "bulletList", content: [listItem(text("line one")), listItem(text("line two")), listItem(text("line three"))] }),
  }),
  prod("orderedList", {
    name: "production: orderedList {text} becomes numberedListItem",
    raw: row("pr-ol-1", "orderedList", { text: "Ordered" }, {}, "auto"),
    expected: out("pr-ol-1", "numberedListItem", { type: "orderedList", content: [listItem(text("Ordered"))] }),
  }),
  prod("numberedList", {
    name: "production: numberedList {text} becomes numberedListItem",
    raw: row("pr-nl-2", "numberedList", { text: "Numbered" }, {}, "auto"),
    expected: out("pr-nl-2", "numberedListItem", { type: "orderedList", content: [listItem(text("Numbered"))] }),
  }),
  // table {text}
  prod("table", {
    name: "production: table {text} becomes a 1x1 table with hard breaks",
    raw: row("pr-t-1", "table", { text: "cell line 1\ncell line 2" }, {}, "auto"),
    expected: out("pr-t-1", "table", {
      type: "table",
      content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [para(text("cell line 1"), br, text("cell line 2"))] }] }],
    }),
  }),
  prod("table", {
    name: "production: table {rows}",
    raw: row("pr-t-2", "table", { rows: [["Name", "Qty"], ["Bolt", "4"]] }, {}, "auto"),
    expected: out("pr-t-2", "table", {
      type: "table",
      content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [para(text("Name"))] }, { type: "tableHeader", content: [para(text("Qty"))] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [para(text("Bolt"))] }, { type: "tableCell", content: [para(text("4"))] }] },
      ],
    }),
  }),
  // paragraph stored as a Tiptap doc
  prod("paragraphDoc", {
    name: "production: paragraph Tiptap doc with a paragraph and a blockquote stays one paragraph, no text lost",
    raw: row(
      "pr-pd-1",
      "paragraph",
      { type: "doc", content: [para(text("Intro")), { type: "blockquote", content: [para(text("Quoted "), text("words", bold))] }] },
      {},
      "auto",
    ),
    expected: out("pr-pd-1", "paragraph", para(text("Intro"), br, text("Quoted "), text("words", bold))),
  }),
  prod("paragraphDoc", {
    name: "production: paragraph Tiptap doc with one paragraph",
    raw: row("pr-pd-2", "paragraph", { type: "doc", content: [para(text("Just "), text("one", italic))] }, {}, "auto"),
    expected: out("pr-pd-2", "paragraph", para(text("Just "), text("one", italic))),
  }),
  // JSON-string content (typeof string)
  prod("jsonString", {
    name: "production: heading with string content",
    raw: row("pr-js-h", "heading", "String heading", { level: 2 }, "auto"),
    expected: out("pr-js-h", "heading", { type: "heading", content: [text("String heading")] }, { level: 2 }),
  }),
  prod("jsonString", {
    name: "production: bulletListItem with string content",
    raw: row("pr-js-bl", "bulletListItem", "String bullet", {}, "auto"),
    expected: out("pr-js-bl", "bulletListItem", { type: "bulletList", content: [listItem(text("String bullet"))] }),
  }),
  prod("jsonString", {
    name: "production: numberedListItem with string content",
    raw: row("pr-js-nl", "numberedListItem", "String number", {}, "auto"),
    expected: out("pr-js-nl", "numberedListItem", { type: "orderedList", content: [listItem(text("String number"))] }),
  }),
  prod("jsonString", {
    name: "production: paragraph with string content",
    raw: row("pr-js-p", "paragraph", "String paragraph", {}, "auto"),
    expected: out("pr-js-p", "paragraph", para(text("String paragraph"))),
  }),
  prod("jsonString", {
    name: "production: checkListItem with string content",
    raw: row("pr-js-cl", "checkListItem", "String task", {}, "auto"),
    expected: out("pr-js-cl", "checkListItem", { type: "taskList", content: [taskItem(false, text("String task"))] }),
  }),
  prod("jsonString", {
    name: "production: callout with string content",
    raw: row("pr-js-c", "callout", "String callout", { emoji: "💡" }, "auto"),
    expected: out("pr-js-c", "callout", { type: "callout", content: [para(text("String callout"))] }, { icon: "💡", color: "blue" }),
  }),
  prod("jsonString", {
    name: "production: quote with string content",
    raw: row("pr-js-q", "quote", "String quote", {}, "auto"),
    expected: out("pr-js-q", "quote", { type: "blockquote", content: [para(text("String quote"))] }),
  }),
  prod("jsonString", {
    name: "production: equation with string content",
    raw: row("pr-js-e", "equation", "x^2 + y^2", {}, "auto"),
    expected: out("pr-js-e", "equation", { type: "equation", attrs: { expression: "x^2 + y^2" } }),
  }),
  prod("jsonString", { ...same("pr-js-toc", "tableOfContents", "toc", {}), name: "production: tableOfContents with string content" }, true),
  prod("jsonString", { ...same("pr-js-vid", "video", "https://video.test/v.mp4", {}), name: "production: video with string content" }, true),
  // divider {}
  prod("divider", {
    name: "production: divider {}",
    raw: row("pr-d-1", "divider", {}, {}, "auto"),
    expected: out("pr-d-1", "divider", { type: "horizontalRule" }),
  }),
  // islands: content and props untouched
  prod("embed", { ...same("pr-e-1", "embed", {}, embedA), name: "production: embed props {filters,sourceId,sourceType}" }, true),
  prod("embed", { ...same("pr-e-2", "embed", {}, embedB), name: "production: embed props {filters,layout,sourceId,sourceType}" }, true),
  prod("embed", { ...same("pr-e-3", "embed", {}, embedC), name: "production: embed props {sourceId,sourceType,viewConfig}" }, true),
  prod("island", { ...same("pr-g-1", "guidance", { quickNotes: "n", recipe: "r" }, {}), name: "production: guidance {quickNotes,recipe}" }, true),
  prod("island", { ...same("pr-g-2", "guidance", { decisionTree: "dt", quickNotes: "n", recipe: "r" }, {}), name: "production: guidance with decisionTree" }, true),
  prod("island", { ...same("pr-pm-1", "pageMention", { text: "Plan" }, { pageId: "page-1" }), name: "production: pageMention {text} with props {pageId}" }, true),
  prod("island", {
    ...same("pr-sc-1", "scorecard", { description: "d", dimensions: [{ label: "Quality", weight: 2 }], threshold: 70, title: "Review" }, {}),
    name: "production: scorecard {description,dimensions,threshold,title}",
  }, true),
  prod("island", { ...same("pr-ga-1", "gate", { description: "Before launch", items: [{ label: "A", checked: false, mandatory: true }], title: "Gate" }, {}), name: "production: gate with description" }, true),
  prod("island", { ...same("pr-ga-2", "gate", { items: [{ label: "A", checked: true, mandatory: false }], title: "Gate" }, {}), name: "production: gate without description" }, true),
  prod("island", { ...same("pr-wbe-1", "whiteboard_embed", {}, { whiteboardId: "wb-1" }), name: "production: whiteboard_embed {} with props {whiteboardId}" }, true),
  prod("island", { ...same("pr-wb-1", "whiteboard", {}, { whiteboardId: "wb-2" }), name: "production: whiteboard {} with props {whiteboardId}" }, true),
  prod("island", { ...same("pr-dge-1", "diagram_embed", {}, { whiteboardId: "dg-1" }), name: "production: diagram_embed {} with props {whiteboardId}" }, true),
  prod("island", { ...same("pr-pg-1", "progress", { phases: [{ label: "Phase 1", status: "active", description: "" }] }, {}), name: "production: progress {phases}" }, true),
  // columnList and toggle
  prod("columnList", {
    name: "production: columnList with props {columns} and nested paragraph, bulletListItem and embed",
    raw: row(
      "pr-cl-a",
      "columnList",
      {
        columns: [
          { blocks: [{ type: "paragraph", content: { text: "Left **text**" }, props: {} }, { type: "bulletListItem", content: { text: "A bullet" }, props: {} }] },
          { blocks: [{ type: "embed", content: {}, props: json(embedA) }, { type: "paragraph", content: "Right", props: {} }] },
        ],
      },
      { columns: 2 },
      "auto",
    ),
    expected: out(
      "pr-cl-a",
      "columnList",
      {
        type: "columnList",
        content: [
          { type: "column", content: [para(text("Left "), text("text", bold)), { type: "bulletList", content: [listItem(text("A bullet"))] }] },
          { type: "column", content: [{ type: "island", attrs: { blockType: "embed", content: {}, props: json(embedA) } }, para(text("Right"))] },
        ],
      },
      { columns: 2 },
    ),
  }),
  prod("columnList", {
    name: "production: columnList with props {columns,ratio}",
    raw: row(
      "pr-cl-b",
      "columnList",
      { columns: [{ blocks: [{ type: "paragraph", content: { text: "One" }, props: {} }] }, { blocks: [{ type: "paragraph", content: { text: "Two" }, props: {} }] }, { blocks: [{ type: "paragraph", content: { text: "Three" }, props: {} }] }] },
      { columns: 3, ratio: "2:1:1" },
      "auto",
    ),
    expected: out(
      "pr-cl-b",
      "columnList",
      { type: "columnList", content: [{ type: "column", content: [para(text("One"))] }, { type: "column", content: [para(text("Two"))] }, { type: "column", content: [para(text("Three"))] }] },
      { columns: 3, ratio: "2:1:1" },
    ),
  }),
  prod("toggle", {
    name: "production: toggle {blocks,text} with a nested codeBlock",
    raw: row(
      "pr-tg-1",
      "toggle",
      { blocks: [{ type: "codeBlock", content: { text: "a = 1\n\nb = **2**" }, props: { language: "python" } }, { type: "codeBlock", content: "plain", props: {} }], text: "Details" },
      {},
      "auto",
    ),
    expected: out("pr-tg-1", "toggle", {
      type: "toggle",
      content: [
        { type: "toggleSummary", content: [text("Details")] },
        {
          type: "toggleBody",
          content: [
            { type: "codeBlock", attrs: { language: "python" }, content: [text("a = 1\n\nb = **2**")] },
            { type: "codeBlock", attrs: { language: "plaintext" }, content: [text("plain")] },
          ],
        },
      ],
    }),
  }),
];

/** Every fixture whose `raw` is in an older shape (not canonical). */
export const allLegacyFixtures: Fixture[] = [...legacyFixtures, ...oddIslandFixtures, ...productionFixtures.filter((f) => !f.alreadyCanonical)];

/** Every fixture, legacy, island and production. */
export const allFixtures: Fixture[] = [...legacyFixtures, ...islandFixtures, ...oddIslandFixtures, ...productionFixtures];

/** Production row counts (measured 2026-12-14), per fixture pool. The mixed page follows these proportions. */
export const PRODUCTION_POOL_WEIGHTS: Readonly<Record<string, number>> = {
  bulletListItem: 4977,
  paragraph: 1807,
  heading: 1731,
  callout: 485,
  checkListItem: 203,
  numberedListItem: 189,
  bulletList: 139,
  embed: 58,
  divider: 16,
  island: 38,
  jsonString: 28,
  orderedList: 6,
  numberedList: 5,
  table: 5,
  paragraphDoc: 3,
  codeBlock: 1,
  columnList: 2,
  toggle: 1,
  quote: 1,
};

function pad(i: number): string {
  return `mixed-${String(i).padStart(3, "0")}`;
}

/** The production fixture for slot `i` of `count`: pools picked in production's proportions, interleaved, fixtures within a pool in turn. */
function productionSlots(count: number): Fixture[] {
  const pools = Object.keys(PRODUCTION_POOL_WEIGHTS).filter((p) => productionFixtures.some((f) => f.pool === p));
  const total = pools.reduce((n, p) => n + (PRODUCTION_POOL_WEIGHTS[p] as number), 0);
  const used = new Map<string, number>();
  return Array.from({ length: count }, (_, i) => {
    // Golden-ratio sequence: even, deterministic spread of pools across the page.
    let point = ((i + 1) * 0.6180339887498949) % 1 * total;
    let pool = pools[pools.length - 1] as string;
    for (const p of pools) {
      point -= PRODUCTION_POOL_WEIGHTS[p] as number;
      if (point < 0) {
        pool = p;
        break;
      }
    }
    const members = productionFixtures.filter((f) => f.pool === pool);
    const n = used.get(pool) ?? 0;
    used.set(pool, n + 1);
    return members[n % members.length] as Fixture;
  });
}

function stored(f: Fixture, i: number): StoredBlock {
  return { ...json(f.raw), id: pad(i), content: json(f.raw.content), props: json(f.raw.props) };
}

/**
 * A page of `count` (default 126, the largest page in production) rows in stored form whose mix follows
 * production: mostly `{text}` rows, bulletListItem the largest group, a few islands, tables and
 * legacy type names. Deterministic.
 */
export function buildMixedPage(count = 126): StoredBlock[] {
  return productionSlots(count).map(stored);
}

/** What `buildMixedPage(count)` normalises to, written from the fixtures' expected outputs. */
export function buildMixedPageExpected(count = 126): CanonicalBlock[] {
  return productionSlots(count).map((f, i) => ({ ...json(f.expected), id: pad(i) }));
}

/** One row of every fixture, in order (about 120 rows): shape coverage rather than production proportions. */
export function buildAllShapesPage(): StoredBlock[] {
  return allFixtures.map(stored);
}

/** What `buildAllShapesPage()` normalises to. */
export function buildAllShapesPageExpected(): CanonicalBlock[] {
  return allFixtures.map((f, i) => ({ ...json(f.expected), id: pad(i) }));
}
