import { describe, expect, it } from "vitest";
import {
  ISLAND_BLOCK_TYPES,
  LEGACY_TYPE_RENAMES,
  NODE_NAME,
  TEXT_BLOCK_TYPES,
  inspectBlock,
  isCanonical,
  normalizeBlock,
  normalizeInput,
  inspectInput,
  parseInlineMarkdown,
} from "../index.js";
import type { DocNode, StoredBlock } from "../index.js";
import {
  allFixtures,
  allLegacyFixtures,
  buildAllShapesPage,
  buildAllShapesPageExpected,
  buildMixedPage,
  buildMixedPageExpected,
  islandFixtures,
  legacyFixtures,
  oddIslandFixtures,
  productionFixtures,
} from "./fixtures.js";

/** The characters of a node tree, hard breaks as "\n", blocks separated by "\n". */
function plain(node: unknown): string {
  if (typeof node !== "object" || node === null) return "";
  const n = node as DocNode;
  if (n.type === "text") return n.text ?? "";
  if (n.type === "hardBreak") return "\n";
  const kids = n.content ?? [];
  const blockKids = kids.some((k) => k.type !== "text" && k.type !== "hardBreak");
  return kids.map(plain).join(blockKids ? "\n" : "");
}

describe("block kinds", () => {
  it("maps every block type to the document node it becomes", () => {
    expect(NODE_NAME).toMatchObject({
      paragraph: "paragraph",
      heading: "heading",
      bulletListItem: "bulletList",
      numberedListItem: "orderedList",
      checkListItem: "taskList",
      quote: "blockquote",
      callout: "callout",
      codeBlock: "codeBlock",
      divider: "horizontalRule",
      toggle: "toggle",
      columnList: "columnList",
      table: "table",
      image: "image",
      equation: "equation",
    });
    for (const type of ISLAND_BLOCK_TYPES) expect(NODE_NAME[type]).toBe("island");
  });

  it("lists the island types and the fixed renames", () => {
    expect([...ISLAND_BLOCK_TYPES].sort()).toEqual(
      [
        "embed", "button", "form", "progress", "guidance", "scorecard", "gate", "whiteboard", "whiteboard_embed",
        "diagram", "diagram_embed", "formula", "tableOfContents", "video", "file", "bookmark", "pageMention",
        "taskMention", "synced_ref", "column",
      ].sort(),
    );
    expect(LEGACY_TYPE_RENAMES).toEqual({
      bulletList: "bulletListItem",
      orderedList: "numberedListItem",
      numberedList: "numberedListItem",
      taskList: "checkListItem",
      blockquote: "quote",
      horizontalRule: "divider",
    });
    for (const type of TEXT_BLOCK_TYPES) expect(ISLAND_BLOCK_TYPES.has(type)).toBe(false);
  });
});

describe("normalizeBlock: every legacy shape", () => {
  for (const f of allLegacyFixtures) {
    it(f.name, () => {
      expect(normalizeBlock(f.raw)).toEqual(f.expected);
    });
  }

  it("covers each renamed seed type", () => {
    const renamed = legacyFixtures.filter((f) => Object.hasOwn(LEGACY_TYPE_RENAMES, f.raw.type)).map((f) => f.raw.type);
    expect(new Set(renamed)).toEqual(new Set(Object.keys(LEGACY_TYPE_RENAMES)));
    for (const f of legacyFixtures) {
      const from = f.raw.type;
      if (Object.hasOwn(LEGACY_TYPE_RENAMES, from)) expect(normalizeBlock(f.raw).type).toBe(LEGACY_TYPE_RENAMES[from]);
    }
  });
});

describe("normalizeBlock: islands", () => {
  for (const f of islandFixtures) {
    it(`${f.name} keeps content and props untouched`, () => {
      const out = normalizeBlock(f.raw);
      expect(out.content).toEqual(f.raw.content);
      expect(out.props).toEqual(f.raw.props);
      expect(out.type).toBe(f.raw.type);
      expect(out.id).toBe(f.raw.id);
    });
  }

  it("returns the stored content and props objects themselves, not rewritten copies", () => {
    const raw: StoredBlock = { id: "x", type: "form", content: { a: 1 }, props: { b: 2 }, direction: "auto" };
    const out = normalizeBlock(raw);
    expect(out.content).toBe(raw.content);
    expect(out.props).toBe(raw.props);
  });

  it("does not reorder or default what an island stored", () => {
    const props = { z: 1, a: { y: [3, 2, 1] }, label: "" };
    const out = normalizeBlock({ id: "x", type: "button", content: null, props, direction: "auto" });
    expect(Object.keys(out.props)).toEqual(["z", "a", "label"]);
    expect(out.content).toBeNull();
  });

  it("treats props that is not an object as {} for islands and text blocks alike", () => {
    for (const props of [null, undefined, "x", 3, ["a"]]) {
      expect(normalizeBlock({ id: "a", type: "embed", content: {}, props }).props).toEqual({});
      expect(normalizeBlock({ id: "b", type: "paragraph", content: "t", props }).props).toEqual({});
    }
  });

  it("normalises an unknown type to an island, even one named like an Object.prototype property", () => {
    for (const type of ["mystery", "constructor", "__proto__", "toString"]) {
      const out = normalizeBlock({ id: "u", type, content: { k: 1 }, props: { p: 2 } });
      expect(out.type).toBe(type);
      expect(out.content).toEqual({ k: 1 });
      expect(out.props).toEqual({ p: 2 });
    }
  });
});

describe("normalizeBlock: idempotence and isCanonical", () => {
  for (const f of allFixtures) {
    it(`${f.name}: normalising twice equals normalising once`, () => {
      const once = normalizeBlock(f.raw);
      expect(normalizeBlock(once)).toEqual(once);
    });
  }

  for (const f of allLegacyFixtures) {
    it(`${f.name}: legacy is not canonical, its output is`, () => {
      expect(isCanonical(f.raw)).toBe(false);
      expect(isCanonical(f.expected)).toBe(true);
    });
  }

  for (const f of islandFixtures) {
    it(`${f.name}: an island already in stored form is canonical`, () => {
      expect(isCanonical(f.raw)).toBe(true);
    });
  }

  it("compares as stored JSON: key order and undefined keys do not matter", () => {
    const canonical = normalizeBlock({ id: "h", type: "heading", content: "T", props: { level: 2 } });
    expect(isCanonical({ ...canonical, props: { level: 2, extra: undefined } })).toBe(true);
    expect(isCanonical({ ...canonical, props: { level: 9 } })).toBe(false);
    expect(isCanonical({ ...canonical, type: "paragraph" })).toBe(false);
  });
});

describe("normalizeBlock: text is never dropped", () => {
  it("keeps every text of a Tiptap doc, including hard breaks between paragraphs", () => {
    const out = normalizeBlock({
      id: "p",
      type: "paragraph",
      content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }, { type: "paragraph" }, { type: "paragraph", content: [{ type: "text", text: "b" }] }] },
      props: {},
    });
    expect(plain(out.content)).toBe("a\n\nb");
  });

  it("keeps a list item's line breaks and nested list items of seed lists", () => {
    const seed: DocNode = {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "parent" }] },
            { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "child" }] }] }] },
          ],
        },
      ],
    };
    const out = normalizeBlock({ id: "l", type: "bulletList", content: seed, props: {} });
    expect(out.content).toEqual(seed);
  });

  it("keeps mention nodes inside a paragraph", () => {
    const mention: DocNode = { type: "mention", attrs: { id: "page-1", label: "Plan" } };
    const out = normalizeBlock({ id: "m", type: "paragraph", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "see " }, mention] }] }, props: {} });
    // The stored form of a mention carries its kind: the schema's default stands for a missing one (Task 10 fix round 4).
    expect(out.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "see " }, { type: "mention", attrs: { kind: "user", id: "page-1", label: "Plan" } }] });
  });

  it("drops only empty text nodes", () => {
    const out = normalizeBlock({ id: "e", type: "paragraph", content: [{ type: "text", text: "" }, { type: "text", text: "x" }], props: {} });
    expect(out.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "x" }] });
  });

  it("keeps a code string's characters exactly", () => {
    const code = "\n\n\tindented\r\n  spaces  \n\n";
    const out = normalizeBlock({ id: "c", type: "codeBlock", content: code, props: {} });
    expect(plain(out.content)).toBe(code);
  });

  it("keeps every character of text that has no Markdown in it", () => {
    for (const s of ["plain", "  leading and trailing  ", "snake_case_name", "2 * 3 * 4", "a_b_c", "50% off!", "مرحبا بالعالم", "tab\there", "emoji 🎉 ok"]) {
      const out = normalizeBlock({ id: "p", type: "paragraph", content: s, props: {} });
      expect(plain(out.content)).toBe(s);
    }
  });

  it("keeps the characters of unmatched Markdown markers", () => {
    for (const s of ["**unclosed", "*open", "_open", "`open", "[label](", "[label]( url)", "a ** b ** c", "***x***"]) {
      const out = normalizeBlock({ id: "p", type: "paragraph", content: s, props: {} });
      expect(plain(out.content).replace(/[*_`[\]()]/g, "")).toBe(s.replace(/[*_`[\]()]/g, ""));
    }
  });
});

describe("parseInlineMarkdown", () => {
  const t = (text: string, marks?: DocNode["marks"]): DocNode => (marks ? { type: "text", text, marks } : { type: "text", text });

  it("reads bold, italic, code, links and line breaks", () => {
    expect(parseInlineMarkdown("**b** *i* _j_ `c` [l](https://x.test)\nnext")).toEqual([
      t("b", [{ type: "bold" }]),
      t(" "),
      t("i", [{ type: "italic" }]),
      t(" "),
      t("j", [{ type: "italic" }]),
      t(" "),
      t("c", [{ type: "code" }]),
      t(" "),
      t("l", [{ type: "link", attrs: { href: "https://x.test" } }]),
      { type: "hardBreak" },
      t("next"),
    ]);
  });

  it("nests italic in bold and bold in a link, marks in schema order", () => {
    expect(parseInlineMarkdown("**a *b* c**")).toEqual([
      t("a ", [{ type: "bold" }]),
      t("b", [{ type: "bold" }, { type: "italic" }]),
      t(" c", [{ type: "bold" }]),
    ]);
    expect(parseInlineMarkdown("[**x**](https://u.test)")).toEqual([t("x", [{ type: "link", attrs: { href: "https://u.test" } }, { type: "bold" }])]);
  });

  it("leaves code spans inside other marks literal so no mark is lost", () => {
    expect(parseInlineMarkdown("**`x`**")).toEqual([t("`x`", [{ type: "bold" }])]);
  });

  it("does not read intra-word underscores, spaced asterisks or other Markdown as marks", () => {
    expect(parseInlineMarkdown("snake_case_name")).toEqual([t("snake_case_name")]);
    expect(parseInlineMarkdown("2 * 3 * 4")).toEqual([t("2 * 3 * 4")]);
    expect(parseInlineMarkdown("# not a heading\n- not a list\n> not a quote")).toEqual([
      t("# not a heading"),
      { type: "hardBreak" },
      t("- not a list"),
      { type: "hardBreak" },
      t("> not a quote"),
    ]);
  });

  it("reads no emphasis from intraword underscores", () => {
    for (const s of ["snake_case_name", "a_b_c", "__init__", "file_name_v2.txt", "x_1 and y_2"]) {
      expect(parseInlineMarkdown(s), s).toEqual([t(s)]);
    }
  });

  it("reads no emphasis when the opener is followed by a space or the closer is preceded by one", () => {
    for (const s of ["5 * 3 * 2", "a ** b", "a ** b ** c", "x * y", "a _ b _ c", "2 ** 3 ** 4", "*a *", "**a **", "a* b*"]) {
      expect(parseInlineMarkdown(s), s).toEqual([t(s)]);
    }
  });

  it("leaves unmatched markers literal", () => {
    for (const s of ["**unclosed", "*open", "_open", "`open", "open`", "[label](", "[label", "label](u)", "***x", "a ~~b c", "a ~~ b ~~ c", "<b>x</b>"]) {
      expect(parseInlineMarkdown(s), s).toEqual([t(s)]);
    }
  });

  it("reads a backslash-escaped marker as the literal character, the backslash consumed", () => {
    expect(parseInlineMarkdown("\\*not italic\\*")).toEqual([t("*not italic*")]);
    expect(parseInlineMarkdown("\\_a\\_ and \\`b\\` and \\[c](d)")).toEqual([t("_a_ and `b` and [c](d)")]);
    expect(parseInlineMarkdown("\\**x**")).toEqual([t("**x**")]);
  });

  it("reads a link only for [text](url) with text and a url", () => {
    expect(parseInlineMarkdown("[t](https://e.test/p?q=1)")).toEqual([t("t", [{ type: "link", attrs: { href: "https://e.test/p?q=1" } }])]);
    for (const s of ["[t]()", "[](u)", "[t] (u)", "[t](a b)", "[t](u", "[[t]](u)", "(u)[t]"]) {
      expect(parseInlineMarkdown(s).some((n) => n.marks?.some((m) => m.type === "link")), s).toBe(false);
      expect(parseInlineMarkdown(s).map((n) => n.text ?? "").join(""), s).toBe(s);
    }
  });

  it("reads a code fence as literal text, not as inline code", () => {
    for (const s of ["```", "```js", "```code```", "``` x ```"]) {
      expect(parseInlineMarkdown(s), s).toEqual([t(s)]);
    }
    expect(parseInlineMarkdown("``a ` b``")).toEqual([t("a ` b", [{ type: "code" }])]);
  });

  it("makes one hard break per newline, so blank lines survive", () => {
    expect(parseInlineMarkdown("a\n\nb")).toEqual([t("a"), { type: "hardBreak" }, { type: "hardBreak" }, t("b")]);
  });
});

describe("normalizeBlock: attribute handling", () => {
  it("takes a heading level from props, else from the node, and clamps it to 1-4", () => {
    const level = (props: unknown, content: unknown = "T") => normalizeBlock({ id: "h", type: "heading", content, props }).props.level;
    expect(level({ level: 3 })).toBe(3);
    expect(level({}, { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "T" }] })).toBe(3);
    expect(level({ level: 3 }, { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "T" }] })).toBe(3);
    expect(level({ level: 99 })).toBe(4);
    expect(level({ level: -5 })).toBe(1);
    expect(level({ level: "2" })).toBe(2);
    expect(level({ level: "x" })).toBe(2);
    expect(level({ level: 2.9 })).toBe(2);
  });

  it("removes blockId and dir from the top-level node and the legacy emoji from callout props", () => {
    const out = normalizeBlock({
      id: "c",
      type: "callout",
      content: { type: "callout", attrs: { blockId: "b1", dir: "rtl", icon: "🔥" }, content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] },
      props: { emoji: "💡", color: "green" },
    });
    expect(out.content).toEqual({ type: "callout", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] });
    expect(out.props).toEqual({ icon: "💡", color: "green" });
  });

  it("keeps other props a text block carried", () => {
    expect(normalizeBlock({ id: "p", type: "paragraph", content: "x", props: { custom: 1 } }).props).toEqual({ custom: 1 });
    expect(normalizeBlock({ id: "h", type: "heading", content: "x", props: { level: 1, custom: 1 } }).props).toEqual({ level: 1, custom: 1 });
  });

  it("gives every block a valid direction", () => {
    expect(normalizeBlock({ id: "a", type: "paragraph", content: "", props: {} }).direction).toBe("auto");
    expect(normalizeBlock({ id: "a", type: "paragraph", content: "", props: {}, direction: "ltr" }).direction).toBe("ltr");
    expect(normalizeBlock({ id: "a", type: "embed", content: {}, props: {}, direction: "up" }).direction).toBe("auto");
  });
});

describe("a 126-block mixed page", () => {
  const page = buildMixedPage(126);

  it("builds 126 rows with unique ids", () => {
    expect(page).toHaveLength(126);
    expect(new Set(page.map((b) => b.id)).size).toBe(126);
  });

  it("normalises to the expected rows, keeping ids, order and types", () => {
    const out = page.map(normalizeBlock);
    expect(out).toEqual(buildMixedPageExpected(126));
    const renamed = (type: string) => (Object.hasOwn(LEGACY_TYPE_RENAMES, type) ? LEGACY_TYPE_RENAMES[type] : type);
    expect(out.map((b) => [b.id, b.type])).toEqual(page.map((b) => [b.id, renamed(b.type)]));
  });

  it("is stable on a second pass and canonical afterwards", () => {
    const once = page.map(normalizeBlock);
    expect(once.map(normalizeBlock)).toEqual(once);
    expect(once.every(isCanonical)).toBe(true);
    expect(page.some((b) => !isCanonical(b))).toBe(true);
  });

  it("does not mutate the stored rows", () => {
    const before = JSON.stringify(page);
    page.map(normalizeBlock);
    expect(JSON.stringify(page)).toBe(before);
  });

  it("follows production: mostly {text} rows, bulletListItem the largest group, few islands", () => {
    const counts = new Map<string, number>();
    for (const b of page) counts.set(b.type, (counts.get(b.type) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    expect(top?.[0]).toBe("bulletListItem");
    const textRows = page.filter((b) => typeof b.content === "object" && b.content !== null && Object.keys(b.content).join() === "text");
    expect(textRows.length / page.length).toBeGreaterThan(0.8);
    expect(page.filter((b) => ISLAND_BLOCK_TYPES.has(b.type)).length).toBeLessThan(page.length * 0.1);
    expect(page.some((b) => Object.hasOwn(LEGACY_TYPE_RENAMES, b.type))).toBe(true);
  });

  it("is deterministic", () => {
    expect(buildMixedPage(126)).toEqual(buildMixedPage(126));
  });
});

describe("a page with every fixture once", () => {
  it("normalises to the expected rows and is stable", () => {
    const page = buildAllShapesPage();
    expect(page).toHaveLength(allFixtures.length);
    const out = page.map(normalizeBlock);
    expect(out).toEqual(buildAllShapesPageExpected());
    expect(out.map(normalizeBlock)).toEqual(out);
  });
});

describe("production shapes (measured 2026-12-14)", () => {
  const MEASURED_TYPES = [
    "bulletListItem", "paragraph", "heading", "callout", "checkListItem", "numberedListItem", "bulletList", "embed",
    "divider", "guidance", "pageMention", "quote", "equation", "tableOfContents", "video", "orderedList", "numberedList",
    "table", "gate", "scorecard", "columnList", "whiteboard_embed", "whiteboard", "diagram_embed", "codeBlock",
    "progress", "toggle",
  ];

  it("has a fixture for every measured row type", () => {
    const types = new Set(productionFixtures.map((f) => f.raw.type));
    for (const type of MEASURED_TYPES) expect(types.has(type), type).toBe(true);
  });

  for (const f of productionFixtures) {
    it(f.name, () => {
      expect(normalizeBlock(f.raw)).toEqual(f.expected);
      expect(normalizeBlock(normalizeBlock(f.raw))).toEqual(f.expected);
      expect(isCanonical(f.expected)).toBe(true);
      expect(isCanonical(f.raw)).toBe(f.alreadyCanonical === true);
    });
  }

  it("keeps island content and props deep-equal, as the same objects", () => {
    for (const f of productionFixtures.filter((x) => x.alreadyCanonical)) {
      const out = normalizeBlock(f.raw);
      expect(out.content).toBe(f.raw.content);
      expect(out.props).toBe(f.raw.props);
    }
  });

  it("reads a stored list row as one item per line, empty lines dropped, as main's ListBlock shows it (phase 9 fix round 1, C1)", () => {
    const item = (t: string) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] });
    for (const content of [{ text: "a\n\nb\nc" }, "a\n\nb\nc"]) {
      expect(normalizeBlock({ id: "l", type: "bulletListItem", content, props: {} }).content).toEqual({ type: "bulletList", content: [item("a"), item("b"), item("c")] });
    }
  });

  it("reads a stored top-level paragraph's escapes as main's Markdown does: any ASCII punctuation (phase 9 fix round 2, N2)", () => {
    const text = (b: { content: unknown }) => JSON.stringify(b.content);
    const stored = normalizeBlock({ id: "p", type: "paragraph", content: { text: "1\\. a \\# b \\- c \\* d C:\\dir" }, props: {} });
    expect(text(stored)).toBe(JSON.stringify({ type: "paragraph", content: [{ type: "text", text: "1. a # b - c * d C:\\dir" }] }));
    // A caller's Markdown keeps the seven marker escapes only; a stored heading shows every backslash.
    const input = normalizeInput({ id: "p", type: "paragraph", content: { text: "1\\. a \\* d" }, props: {} });
    expect(text(input)).toBe(JSON.stringify({ type: "paragraph", content: [{ type: "text", text: "1\\. a * d" }] }));
    const heading = normalizeBlock({ id: "h", type: "heading", content: "1\\. a \\# b", props: { level: 2 } });
    expect(text(heading)).toBe(JSON.stringify({ type: "heading", content: [{ type: "text", text: "1\\. a \\# b" }] }));
  });

  it("reads a caller's list {text} as one item, however many lines it has (the tools' contract)", () => {
    const out = normalizeInput({ id: "l", type: "bulletListItem", content: { text: "a\n\nb\nc" }, props: {} });
    expect(out.content).toEqual({
      type: "bulletList",
      content: [{ type: "listItem", content: [{ type: "paragraph", content: [
        { type: "text", text: "a" }, { type: "hardBreak" }, { type: "hardBreak" }, { type: "text", text: "b" }, { type: "hardBreak" }, { type: "text", text: "c" },
      ] }] }],
    });
  });

  it("keeps the whole text of a paragraph doc that holds a paragraph and a blockquote", () => {
    const f = productionFixtures.find((x) => x.raw.id === "pr-pd-1");
    const out = normalizeBlock(f!.raw);
    expect((out.content as DocNode).type).toBe("paragraph");
    expect(plain(out.content)).toBe("Intro\nQuoted words");
  });
});

describe("block markers at the start of a text stay literal in every text block type", () => {
  const markers = ["# Title", "## Sub", "- item", "* item", "+ item", "1. item", "12) item", "> quote", "```", "```js", "``` ", "---"];
  const types = ["paragraph", "heading", "quote", "callout", "bulletListItem", "numberedListItem", "checkListItem"];
  const marked = (n: unknown): boolean => {
    if (typeof n !== "object" || n === null) return false;
    const node = n as DocNode;
    return (node.marks?.length ?? 0) > 0 || (node.content ?? []).some(marked);
  };

  for (const marker of markers) {
    it(`${JSON.stringify(marker)} is kept as text`, () => {
      for (const type of types) {
        for (const content of [`${marker} rest of the line`, { text: `${marker} rest of the line` }]) {
          const out = normalizeBlock({ id: "m", type, content, props: {} });
          expect(plain(out.content), type).toBe(`${marker} rest of the line`);
          expect(marked(out.content), type).toBe(false);
        }
      }
    });
  }
});

describe("nothing stored is emptied (fix round 1)", () => {
  const txt = (text: string): DocNode => ({ type: "text", text });
  const para = (...inline: DocNode[]): DocNode => (inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" });
  const inspect = (type: string, content: unknown, props: unknown = {}) => inspectBlock({ id: "x", type, content, props, direction: "auto" });

  describe("rule a: numbers and booleans are text wherever text is expected", () => {
    const cases: Array<[string, unknown]> = [
      ["5", 5],
      ["true", true],
      ["false", false],
      ["0", 0],
      ["5", { text: 5 }],
      ["true", { text: true }],
    ];
    for (const [expected, content] of cases) {
      it(`paragraph ${JSON.stringify(content)} is the text ${JSON.stringify(expected)}`, () => {
        const r = inspect("paragraph", content);
        expect(r.block.content).toEqual(para(txt(expected)));
        expect(r.unrecognised).toBe(false);
      });
    }

    it("covers headings, quotes, callouts, list items, summaries, cells and code", () => {
      expect(inspect("heading", 7).block.content).toEqual({ type: "heading", content: [txt("7")] });
      expect(inspect("quote", { text: 7 }).block.content).toEqual({ type: "blockquote", content: [para(txt("7"))] });
      expect(inspect("callout", 7).block.content).toMatchObject({ content: [para(txt("7"))] });
      expect(inspect("bulletListItem", [1, { text: 2 }, false]).block.content).toEqual({
        type: "bulletList",
        content: [1, 2, false].map((v) => ({ type: "listItem", content: [para(txt(String(v)))] })),
      });
      expect(inspect("toggle", { text: 3, blocks: [4] }).block.content).toEqual({
        type: "toggle",
        content: [{ type: "toggleSummary", content: [txt("3")] }, { type: "toggleBody", content: [para(txt("4"))] }],
      });
      expect(inspect("codeBlock", 42).block.content).toMatchObject({ content: [txt("42")] });
      expect(inspect("equation", 42).block.content).toEqual({ type: "equation", attrs: { expression: "42" } });
      expect(inspect("table", { rows: [[1, true], [{ text: 3 }, 4]] }).block.content).toMatchObject({
        content: [{ content: [{ content: [para(txt("1"))] }, { content: [para(txt("true"))] }] }, { content: [{ content: [para(txt("3"))] }, { content: [para(txt("4"))] }] }],
      });
      expect(inspect("table", 9).block.content).toMatchObject({ content: [{ content: [{ content: [para(txt("9"))] }] }] });
      for (const type of ["heading", "quote", "callout", "bulletListItem", "toggle", "codeBlock", "equation", "table"]) {
        expect(inspect(type, 7).unrecognised, type).toBe(false);
      }
    });
  });

  describe("rule b: {content: [inline nodes]} is those nodes", () => {
    it("reads a paragraph given as {content: [text]}", () => {
      const r = inspect("paragraph", { content: [{ type: "text", text: "hi" }] });
      expect(r.block.content).toEqual(para(txt("hi")));
      expect(r.unrecognised).toBe(false);
    });
    it("keeps marks on those nodes and reads {type:'paragraph', content:'hi'}", () => {
      expect(inspect("paragraph", { content: [{ type: "text", text: "b", marks: [{ type: "bold" }] }] }).block.content).toEqual(
        para({ type: "text", text: "b", marks: [{ type: "bold" }] }),
      );
      expect(inspect("paragraph", { type: "paragraph", content: "hi" }).block.content).toEqual(para(txt("hi")));
    });
  });

  describe("rule c: a string inside blocks of a toggle or column is a paragraph", () => {
    it("toggle", () => {
      const r = inspect("toggle", { text: "T", blocks: ["a **string**", { type: "paragraph", content: "x", props: {} }] });
      expect(r.block.content).toEqual({
        type: "toggle",
        content: [
          { type: "toggleSummary", content: [txt("T")] },
          { type: "toggleBody", content: [para(txt("a "), { type: "text", text: "string", marks: [{ type: "bold" }] }), para(txt("x"))] },
        ],
      });
      expect(r.unrecognised).toBe(false);
    });
    it("column", () => {
      const r = inspect("columnList", { columns: [{ blocks: ["left"] }, "right", { blocks: ["a", "b"] }] });
      expect(r.block.content).toEqual({
        type: "columnList",
        content: [
          { type: "column", content: [para(txt("left"))] },
          { type: "column", content: [para(txt("right"))] },
          { type: "column", content: [para(txt("a")), para(txt("b"))] },
        ],
      });
      expect(r.unrecognised).toBe(false);
    });
    it("a sub-block that has {text} and no content keeps its text", () => {
      expect(inspect("toggle", { text: "T", blocks: [{ type: "paragraph", text: "hi" }] }).block.content).toMatchObject({
        content: [{}, { type: "toggleBody", content: [para(txt("hi"))] }],
      });
    });
  });

  describe("rule d: unrecognised content becomes literal JSON text and is reported", () => {
    const flaggedCases: Array<{ name: string; type: string; content: unknown; props?: unknown; content_out: unknown; props_out?: Record<string, unknown> }> = [
      { name: "paragraph {note}", type: "paragraph", content: { note: "hello" }, content_out: para(txt('{"note":"hello"}')) },
      { name: "paragraph with an array element that is junk", type: "paragraph", content: [{ foo: 1 }], content_out: para(txt('{"foo":1}')) },
      { name: "heading {title}", type: "heading", content: { title: "t" }, content_out: { type: "heading", content: [txt('{"title":"t"}')] }, props_out: { level: 2 } },
      { name: "codeBlock {code}", type: "codeBlock", content: { code: "x=1" }, content_out: { type: "codeBlock", content: [txt('{"code":"x=1"}')] }, props_out: { language: "plaintext" } },
      { name: "equation {latex}", type: "equation", content: { latex: "x^2" }, content_out: { type: "equation", attrs: { expression: '{"latex":"x^2"}' } } },
      { name: "image {src}", type: "image", content: { src: "u" }, content_out: { type: "image" }, props_out: { url: "", alt: '{"src":"u"}', width: null } },
      {
        name: "image {src} next to an existing alt",
        type: "image",
        content: { src: "u" },
        props: { alt: "A cat", url: "https://i.test/c.png" },
        content_out: { type: "image" },
        props_out: { url: "https://i.test/c.png", alt: 'A cat {"src":"u"}', width: null },
      },
      {
        name: "bulletListItem {items}",
        type: "bulletListItem",
        content: { items: ["a"] },
        content_out: { type: "bulletList", content: [{ type: "listItem", content: [para(txt('{"items":["a"]}'))] }] },
      },
      {
        name: "table {cells}",
        type: "table",
        content: { cells: [1] },
        content_out: { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [para(txt('{"cells":[1]}'))] }] }] },
      },
      {
        name: "toggle {title}",
        type: "toggle",
        content: { title: "x" },
        content_out: { type: "toggle", content: [{ type: "toggleSummary", content: [txt('{"title":"x"}')] }, { type: "toggleBody" }] },
      },
      {
        name: "columnList {cols}",
        type: "columnList",
        content: { cols: 2 },
        content_out: { type: "columnList", content: [{ type: "column", content: [para(txt('{"cols":2}'))] }, { type: "column", content: [para()] }] },
      },
      {
        name: "toggle block that is codeBlock {code} (nested)",
        type: "toggle",
        content: { text: "T", blocks: [{ type: "codeBlock", content: { code: "x" }, props: {} }] },
        content_out: {
          type: "toggle",
          content: [
            { type: "toggleSummary", content: [txt("T")] },
            { type: "toggleBody", content: [{ type: "codeBlock", attrs: { language: "plaintext" }, content: [txt('{"code":"x"}')] }] },
          ],
        },
      },
    ];

    for (const c of flaggedCases) {
      it(`${c.name}: exact output, reported, and stable on a second pass`, () => {
        const r = inspect(c.type, c.content, c.props ?? {});
        expect(r.block.content).toEqual(c.content_out);
        if (c.props_out) expect(r.block.props).toEqual(c.props_out);
        expect(r.unrecognised).toBe(true);
        const again = inspectBlock(r.block);
        expect(again.unrecognised).toBe(false);
        expect(again.block).toEqual(r.block);
      });
    }

    it("never reads a number or a Markdown-looking string inside the JSON as marks", () => {
      const r = inspect("paragraph", { note: "**b** and *i*" });
      expect(r.block.content).toEqual(para(txt('{"note":"**b** and *i*"}')));
    });

    it("keeps empty content empty and does not report it", () => {
      for (const type of ["paragraph", "heading", "quote", "callout", "codeBlock", "equation", "image", "divider", "toggle", "columnList", "table", "bulletListItem"]) {
        for (const content of [null, undefined, "", {}, [], { text: null }]) {
          expect(inspect(type, content).unrecognised, `${type} ${JSON.stringify(content)}`).toBe(false);
        }
      }
    });

    it("reports content on a divider, which has nowhere to keep it", () => {
      expect(inspect("divider", { text: "x" }).unrecognised).toBe(true);
      expect(inspect("divider", "x").unrecognised).toBe(true);
      expect(inspect("divider", { type: "horizontalRule" }).unrecognised).toBe(false);
    });
  });

  describe("rule e: unrecognised keys next to the ones that are read", () => {
    it("reports {text, html}", () => {
      const r = inspect("paragraph", { text: "a", html: "<b>x</b>" });
      expect(r.block.content).toEqual(para(txt("a")));
      expect(r.unrecognised).toBe(true);
    });
    it("ignores null extras and consumes the documented keys", () => {
      expect(inspect("paragraph", { text: "a", html: null }).unrecognised).toBe(false);
      // A stored {text, checked} shows unchecked on main (ListBlock.parseItems); a caller's keeps its state.
      expect(inspect("checkListItem", { text: "a", checked: true }).block.content).toEqual({
        type: "taskList",
        content: [{ type: "taskItem", attrs: { checked: false }, content: [para(txt("a"))] }],
      });
      expect(inspectInput({ id: "x", type: "checkListItem", content: { text: "a", checked: true }, props: {} }).block.content).toEqual({
        type: "taskList",
        content: [{ type: "taskItem", attrs: { checked: true }, content: [para(txt("a"))] }],
      });
      expect(inspect("checkListItem", { text: "a", checked: true }).unrecognised).toBe(false);
      expect(inspect("toggle", { text: "a", blocks: [] }).unrecognised).toBe(false);
      expect(inspect("columnList", { columns: [{ blocks: [] }] }).unrecognised).toBe(false);
      expect(inspect("table", { rows: [["a"]] }).unrecognised).toBe(false);
    });
    it("reports extras on list entries, table rows and cells, sub-blocks, columns and runs", () => {
      expect(inspect("bulletListItem", [{ text: "a", html: "x" }]).unrecognised).toBe(true);
      expect(inspect("table", { rows: [{ cells: ["a"], style: "x" }] }).unrecognised).toBe(true);
      expect(inspect("table", { rows: [[{ text: "a", style: "x" }]] }).unrecognised).toBe(true);
      expect(inspect("table", { rows: [["a"]], caption: "x" }).unrecognised).toBe(true);
      expect(inspect("toggle", { text: "a", blocks: [], open: true }).unrecognised).toBe(true);
      expect(inspect("toggle", { text: "a", blocks: [{ type: "paragraph", content: "x", props: {}, align: "z" }] }).unrecognised).toBe(true);
      expect(inspect("columnList", { columns: [{ blocks: [], width: 3 }] }).unrecognised).toBe(true);
      expect(inspect("columnList", { columns: [], gap: 3 }).unrecognised).toBe(true);
      expect(inspect("paragraph", [{ type: "text", text: "a", color: "red" }]).unrecognised).toBe(true);
      expect(inspect("image", { url: "u", caption: "c" }).unrecognised).toBe(true);
    });
    it("never reports an island or an unknown type", () => {
      expect(inspect("embed", { weird: 1 }, { more: 2 }).unrecognised).toBe(false);
      expect(inspect("mystery", { weird: 1 }).unrecognised).toBe(false);
    });
  });

  it("reports nothing for any fixture, production shape or mixed page", () => {
    for (const f of allFixtures) expect(inspectBlock(f.raw).unrecognised, f.name).toBe(false);
    for (const b of buildMixedPage(126)) expect(inspectBlock(b).unrecognised, b.id).toBe(false);
    for (const b of buildAllShapesPage()) expect(inspectBlock(b).unrecognised, b.id).toBe(false);
  });

  it("normalizeBlock returns inspectBlock's block", () => {
    const raw: StoredBlock = { id: "n", type: "paragraph", content: { note: "x" }, props: {} };
    expect(normalizeBlock(raw)).toEqual(inspectBlock(raw).block);
  });
});

describe("a key counts as consumed only when its value reached the output (fix round 2)", () => {
  const txt = (text: string, marks?: DocNode["marks"]): DocNode => (marks ? { type: "text", text, marks } : { type: "text", text });
  const para = (...inline: DocNode[]): DocNode => (inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" });
  const inspect = (type: string, content: unknown, props: unknown = {}) => inspectBlock({ id: "x", type, content, props, direction: "auto" });
  const cell = (kind: "tableHeader" | "tableCell", text: string): DocNode => ({ type: kind, content: [para(txt(text))] });
  const oneByOne = (text: string): DocNode => ({ type: "table", content: [{ type: "tableRow", content: [cell("tableHeader", text)] }] });

  describe("the five findings", () => {
    it("1. table {rows, text}: text is not read next to rows", () => {
      const r = inspect("table", { rows: [["a"]], text: "zzz" });
      expect(r.block.content).toEqual(oneByOne("a"));
      expect(r.unrecognised).toBe(true);
    });

    it("2. table {text, rows} with a rows that is not an array of rows", () => {
      for (const rows of ["zzz", { x: 1 }, 5]) {
        const r = inspect("table", { text: "a", rows });
        expect(r.block.content, JSON.stringify(rows)).toEqual(oneByOne("a"));
        expect(r.unrecognised, JSON.stringify(rows)).toBe(true);
      }
      // An empty rows next to text holds nothing and is not reported; the text becomes the table.
      for (const rows of [[], null, {}]) {
        const r = inspect("table", { text: "a", rows });
        expect(r.block.content).toEqual(oneByOne("a"));
        expect(r.unrecognised).toBe(false);
      }
    });

    it("3. image {url, alt} with a value that is not text", () => {
      const a = inspect("image", { url: { x: 1 }, alt: "a" });
      expect(a.block.content).toEqual({ type: "image" });
      expect(a.block.props).toEqual({ url: "", alt: "a", width: null });
      expect(a.unrecognised).toBe(true);
      const b = inspect("image", { url: "u", alt: { x: 1 } });
      expect(b.block.props).toEqual({ url: "u", alt: "", width: null });
      expect(b.unrecognised).toBe(true);
      expect(inspect("image", { url: "u", alt: null }).unrecognised).toBe(false);
    });

    it("4. an island or image node inside a paragraph doc is written as literal JSON text", () => {
      const island: DocNode = { type: "island", attrs: { blockType: "embed", content: {}, props: { a: 1 } } };
      const image: DocNode = { type: "image", attrs: { url: "https://i.test/a.png", alt: "", width: null } };
      for (const node of [island, image]) {
        const r = inspect("paragraph", { type: "doc", content: [node] });
        expect(r.block.content).toEqual(para(txt(JSON.stringify(node))));
        expect(r.unrecognised).toBe(true);
        const again = inspectBlock(r.block);
        expect(again.unrecognised).toBe(false);
        expect(again.block).toEqual(r.block);
      }
      const mixed = inspect("paragraph", { type: "doc", content: [para(txt("before")), island] });
      expect(mixed.block.content).toEqual(para(txt("before"), { type: "hardBreak" }, txt(JSON.stringify(island))));
    });

    it("5. keys next to a nested island's type, content and props", () => {
      const embedProps = { sourceId: "s", sourceType: "t" };
      const r = inspect("toggle", { text: "T", blocks: [{ type: "embed", content: {}, props: embedProps, text: "x" }] });
      expect(r.block.content).toEqual({
        type: "toggle",
        content: [
          { type: "toggleSummary", content: [txt("T")] },
          { type: "toggleBody", content: [{ type: "island", attrs: { blockType: "embed", content: {}, props: embedProps } }] },
        ],
      });
      expect(r.unrecognised).toBe(true);
      expect(inspect("columnList", { columns: [{ blocks: [{ type: "embed", content: {}, props: embedProps, caption: "c" }] }] }).unrecognised).toBe(true);
      // id and direction are knowingly dropped: a nested item has no row.
      expect(inspect("toggle", { text: "T", blocks: [{ type: "embed", content: {}, props: embedProps, id: "z", direction: "rtl" }] }).unrecognised).toBe(false);
      // props that is not an object is not read.
      expect(inspect("toggle", { text: "T", blocks: [{ type: "embed", content: {}, props: "x" }] }).unrecognised).toBe(true);
    });
  });

  describe("the sweep: every other place that lists keys as consumed", () => {
    it("a nested text block keeps only the props that become attributes", () => {
      expect(inspect("toggle", { text: "T", blocks: [{ type: "paragraph", content: "x", props: { align: "center" } }] }).unrecognised).toBe(true);
      expect(inspect("toggle", { text: "T", blocks: [{ type: "heading", content: "x", props: { level: 3 } }] }).unrecognised).toBe(false);
      expect(inspect("toggle", { text: "T", blocks: [{ type: "heading", content: "x", props: { level: 3, align: "x" } }] }).unrecognised).toBe(true);
      expect(inspect("toggle", { text: "T", blocks: [{ type: "callout", content: "x", props: { emoji: "!" } }] }).unrecognised).toBe(false);
      expect(inspect("toggle", { text: "T", blocks: [{ type: "paragraph", content: "x", props: {} }] }).unrecognised).toBe(false);
      expect(inspect("toggle", { text: "T", blocks: [{ type: "paragraph", content: "x", type2: 1 }] }).unrecognised).toBe(true);
      expect(inspect("toggle", { text: "T", blocks: [{ type: 5, content: "x" }] }).unrecognised).toBe(true);
    });

    it("a link run reads content, or text when there is no content, not both", () => {
      const link = (extra: Record<string, unknown>) => inspect("paragraph", [{ type: "link", href: "https://e.test", ...extra }]);
      expect(link({ content: [{ type: "text", text: "a" }] }).unrecognised).toBe(false);
      expect(link({ text: "a" }).unrecognised).toBe(false);
      expect(link({ content: [{ type: "text", text: "a" }], text: "b" }).unrecognised).toBe(true);
      expect(link({ text: { x: 1 } }).unrecognised).toBe(true);
    });

    it("a text run reads styles or marks, not both, and reports styles and marks it cannot keep", () => {
      const run = (extra: Record<string, unknown>) => inspect("paragraph", [{ type: "text", text: "a", ...extra }]);
      expect(run({ styles: { bold: true } }).unrecognised).toBe(false);
      expect(run({ marks: [{ type: "bold" }] }).unrecognised).toBe(false);
      expect(run({ styles: { bold: true }, marks: [{ type: "italic" }] }).unrecognised).toBe(true);
      expect(run({ styles: { underline: true } }).unrecognised).toBe(true);
      expect(run({ styles: { underline: false } }).unrecognised).toBe(false);
      expect(run({ styles: { code: true, bold: true } }).unrecognised).toBe(true);
      expect(run({ styles: "bold" }).unrecognised).toBe(true);
      expect(run({ marks: [{ type: "bold" }, 5] }).unrecognised).toBe(true);
      expect(run({ marks: "bold" }).unrecognised).toBe(true);
    });

    it("checked is read only as a boolean", () => {
      expect(inspect("checkListItem", { text: "a", checked: "yes" }).unrecognised).toBe(true);
      expect(inspect("checkListItem", [{ text: "a", checked: 1 }]).unrecognised).toBe(true);
      expect(inspect("checkListItem", [{ text: "a", checked: false }]).unrecognised).toBe(false);
      // A bullet list's items have no checked state: the key is dropped knowingly, as the legacy rows share one shape.
      expect(inspect("bulletListItem", [{ text: "a", checked: true }]).unrecognised).toBe(false);
    });

    it("a node with content that is not a node, or an object with content beside other keys, is reported", () => {
      expect(inspect("codeBlock", { content: [{ type: "text", text: "x" }], foo: 1 }).unrecognised).toBe(true);
      expect(inspect("codeBlock", { type: "codeBlock", content: [{ type: "text", text: "x" }, { foo: 1 }] }).unrecognised).toBe(true);
      expect(inspect("quote", { type: "blockquote", content: [para(txt("a")), "stray"] }).unrecognised).toBe(true);
    });

    it("values that compete for one output slot are reported when they differ", () => {
      expect(inspect("image", "https://a.test/1.png", { url: "https://b.test/2.png" }).unrecognised).toBe(true);
      expect(inspect("image", "https://a.test/1.png", { url: "https://a.test/1.png" }).unrecognised).toBe(false);
      expect(inspect("image", { url: "u", alt: "one" }, { alt: "two" }).unrecognised).toBe(true);
      expect(inspect("equation", "x", { expression: "y" }).unrecognised).toBe(true);
      expect(inspect("equation", "", { expression: "y" }).block.content).toEqual({ type: "equation", attrs: { expression: "y" } });
      expect(inspect("equation", "x", { expression: "x" }).unrecognised).toBe(false);
      expect(inspect("callout", "x", { icon: "A", emoji: "B" }).unrecognised).toBe(true);
      expect(inspect("callout", "x", { icon: "A", emoji: "A" }).unrecognised).toBe(false);
      expect(inspect("callout", "x", { color: "red" }).unrecognised).toBe(false);
      expect(inspect("heading", { type: "heading", attrs: { level: 1 }, content: [txt("t")] }, { level: 3 }).unrecognised).toBe(true);
      expect(inspect("heading", { type: "heading", attrs: { level: 3 }, content: [txt("t")] }, { level: 3 }).unrecognised).toBe(false);
      expect(inspect("codeBlock", { type: "codeBlock", attrs: { language: "js" }, content: [txt("x")] }, { language: "ts" }).unrecognised).toBe(true);
    });
  });
});
