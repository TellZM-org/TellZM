/**
 * Spec 079, task 7: the one row builder (`toBlockRow`) and the version bump.
 *
 * The builder tests are pure. The bump tests use the throwaway test database
 * that global-setup builds.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { BlockContentError, MAX_INTERPRETED_CONTENT, bumpContentVersion, storableJson, toBlockRow } from "../page-block-row.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);

async function seedPage() {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${s}`, email: `u_${s}@local`, name: "Test User", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Test Co", slug: `co-${s}` } });
  const workspace = await prisma.workspace.create({
    data: { name: "Test Workspace", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  const page = await prisma.page.create({ data: { workspaceId: workspace.id, title: "My Page", ownerId: user.id } });
  return { user, page };
}

describe("toBlockRow", () => {
  it("builds the canonical row of an Arabic paragraph given as {text}", () => {
    const row = toBlockRow({ type: "paragraph", content: { text: "مرحبا" } });
    expect(row.type).toBe("paragraph");
    expect(row.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "مرحبا" }] });
    expect(row.props).toEqual({});
    expect(row.plainText).toBe("مرحبا");
    expect(row.direction).toBe("rtl");
  });

  it("detects ltr from a plain string and keeps the heading level in props", () => {
    const row = toBlockRow({ type: "heading", content: "Title", props: { level: 2 } });
    expect(row.content).toEqual({ type: "heading", content: [{ type: "text", text: "Title" }] });
    expect(row.props).toEqual({ level: 2 });
    expect(row.plainText).toBe("Title");
    expect(row.direction).toBe("ltr");
  });

  it("stores an explicit direction unchanged, including 'auto', and detects only when it is absent", () => {
    expect(toBlockRow({ type: "paragraph", content: "Hello", direction: "rtl" }).direction).toBe("rtl");
    expect(toBlockRow({ type: "paragraph", content: "مرحبا", direction: "ltr" }).direction).toBe("ltr");
    expect(toBlockRow({ type: "paragraph", content: "مرحبا", direction: "auto" }).direction).toBe("auto");
    expect(toBlockRow({ type: "paragraph", content: "مرحبا", direction: undefined }).direction).toBe("rtl");
    expect(toBlockRow({ type: "paragraph", content: "مرحبا" }).direction).toBe("rtl");
    expect(toBlockRow({ type: "paragraph", content: "123 !!" }).direction).toBe("auto");
  });

  it("joins the text of an array of {text} items and fills plainText for it", () => {
    const row = toBlockRow({ type: "paragraph", content: [{ text: "a" }, { text: "b" }] });
    expect(row.plainText).toBe("ab");
  });

  it("makes an empty paragraph of a missing content", () => {
    const row = toBlockRow({ type: "paragraph" });
    expect(row.content).toEqual({ type: "paragraph" });
    expect(row.plainText).toBe("");
    expect(row.direction).toBe("auto");
  });

  it("leaves an island's content and props untouched and reads its text", () => {
    const content = { phases: [{ label: "Planning", status: "active" }] };
    const row = toBlockRow({ type: "progress", content, props: { a: 1 } });
    expect(row.content).toEqual(content);
    expect(row.props).toEqual({ a: 1 });
    expect(row.plainText).toContain("Planning");
  });

  it("passes an unknown block type through in both modes", () => {
    for (const onUnrecognised of ["reject", "keep"] as const) {
      const row = toBlockRow({ type: "mystery", content: { a: 1 }, props: { b: 2 } }, { onUnrecognised });
      expect(row.type).toBe("mystery");
      expect(row.content).toEqual({ a: 1 });
      expect(row.props).toEqual({ b: 2 });
    }
  });

  it("refuses an empty type in reject mode and keeps it in keep mode (T093: such a row is carried opaque by the live document)", () => {
    expect(() => toBlockRow({ type: "", content: { type: "paragraph", content: [{ type: "text", text: "x" }] } })).toThrow(BlockContentError);
    expect(toBlockRow({ type: "", content: { a: 1 }, props: {} }, { onUnrecognised: "keep" }).type).toBe("");
  });

  it("rejects content that has no shape for its type, by default", () => {
    let thrown: unknown;
    try {
      toBlockRow({ type: "paragraph", content: { weird: 1 } });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(BlockContentError);
    expect((thrown as BlockContentError).code).toBe("INVALID_BLOCK_CONTENT");
    expect(() => toBlockRow({ type: "paragraph", content: { weird: 1 } }, { onUnrecognised: "reject" })).toThrow(BlockContentError);
  });

  it("keeps the source type, content and props when a flagged row is kept, and still fills the derived columns", () => {
    const row = toBlockRow(
      { type: "paragraph", content: { weird: 1 }, props: { x: true }, direction: "rtl" },
      { onUnrecognised: "keep" },
    );
    expect(row.type).toBe("paragraph");
    expect(row.content).toEqual({ weird: 1 });
    expect(row.props).toEqual({ x: true });
    expect(row.direction).toBe("rtl");
    expect(row.plainText).not.toBe("");
  });

  it("renames a legacy type to its canonical name when the content is recognised", () => {
    const row = toBlockRow({
      type: "bulletList",
      content: { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] }] },
    });
    expect(row.type).toBe("bulletListItem");
    expect(row.plainText).toBe("a");
  });
});

// Fix round 4 of phases 10-11, item 3: a surrogate pair split across two text nodes (a mark edge inside an emoji).
describe("toBlockRow: a surrogate pair split across two text nodes", () => {
  const bold = [{ type: "bold" }];
  const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
  const text = (value: string, marks?: unknown[]) => (marks ? { type: "text", text: value, marks } : { type: "text", text: value });

  it("puts the two halves back together: the pair is stored, not two replacement characters", () => {
    const row = toBlockRow({ type: "paragraph", content: paragraph(text("x\uD83D", bold), text("\uDE00y")) });
    expect(row.content).toEqual(paragraph(text("x\u{1F600}", bold), text("y")));
    expect(row.plainText).toBe("x\u{1F600}y");
  });

  it("drops a text node the rejoining leaves empty", () => {
    const row = toBlockRow({ type: "paragraph", content: paragraph(text("x\uD83D", bold), text("\uDE00")) });
    expect(row.content).toEqual(paragraph(text("x\u{1F600}", bold)));
    expect(row.plainText).toBe("x\u{1F600}");
    // Two nodes of one half each.
    expect(toBlockRow({ type: "paragraph", content: paragraph(text("\uD83D", bold), text("\uDE00")) }).content).toEqual(paragraph(text("\u{1F600}", bold)));
  });

  it("rejoins every split pair of a run of text nodes", () => {
    const row = toBlockRow({
      type: "paragraph",
      content: paragraph(text("a\uD83D", bold), text("\uDE00b\uD83D"), text("\uDE01c", [{ type: "italic" }])),
    });
    expect(row.plainText).toBe("a\u{1F600}b\u{1F601}c");
    expect(row.plainText).not.toContain("\uFFFD");
  });

  it("still replaces a surrogate with no partner", () => {
    // A high half at the end of a node, the next node starting with ordinary text.
    expect(toBlockRow({ type: "paragraph", content: paragraph(text("x\uD83D", bold), text("y")) }).plainText).toBe("x\uFFFDy");
    // A low half at the start of a node, the node before ending with ordinary text.
    expect(toBlockRow({ type: "paragraph", content: paragraph(text("x", bold), text("\uDE00y")) }).plainText).toBe("x\uFFFDy");
    // Two high halves, then a low one: only the second high has a partner.
    expect(toBlockRow({ type: "paragraph", content: paragraph(text("\uD83D\uD83D", bold), text("\uDE00")) }).plainText).toBe("\uFFFD\u{1F600}");
    // The halves in the wrong order.
    expect(toBlockRow({ type: "paragraph", content: paragraph(text("x\uDE00", bold), text("\uD83Dy")) }).plainText).toBe("x\uFFFD\uFFFDy");
    // Within one node, as before.
    expect(toBlockRow({ type: "paragraph", content: "half\uD800here" }).plainText).toBe("half\uFFFDhere");
  });

  it("does not join across a node that is not text", () => {
    const row = toBlockRow({ type: "paragraph", content: paragraph(text("x\uD83D", bold), { type: "hardBreak" }, text("\uDE00y")) });
    expect(row.plainText).toContain("x\uFFFD");
    expect(row.plainText).toContain("\uFFFDy");
    expect(row.plainText).not.toContain("\u{1F600}");
  });

  it("is stable: what it stored is stored again unchanged, and content with nothing to clean is not copied", () => {
    const first = toBlockRow({ type: "paragraph", content: paragraph(text("x\uD83D", bold), text("\uDE00y")) });
    const again = toBlockRow({ type: first.type, content: first.content, props: first.props, direction: first.direction });
    expect(again).toEqual(first);
    const clean = paragraph(text("x\u{1F600}", bold), text("y"));
    expect(storableJson(clean)).toBe(clean);
    const split = paragraph(text("x\uD83D", bold), text("\uDE00y"));
    const joined = storableJson(split);
    expect(joined).toEqual(paragraph(text("x\u{1F600}", bold), text("y")));
    // The value given is not changed.
    expect(split).toEqual(paragraph(text("x\uD83D", bold), text("\uDE00y")));
  });
});

/**
 * T076 C1: reading content in an interpreted form (`{rows}`, `{text}` Markdown, a string) costs about 2 s per MB of
 * synchronous work, which stalled the whole API. A caller's block in such a form above the limit is refused before it
 * is read; content in the document form (nodes) is read at about a tenth of that cost and is not limited here (the
 * request body limit bounds it). Time bounds are generous: the unbounded read of these bodies takes several seconds.
 */
describe("toBlockRow: the size of content in an interpreted form (T076 C1)", () => {
  const rows = (count: number) => ({ rows: Array.from({ length: count }, (_, r) => Array.from({ length: 10 }, (_, c) => `c${r}_${c}`)) });
  const timed = <T>(fn: () => T): { ms: number; value?: T; error?: unknown } => {
    const start = performance.now();
    try {
      const value = fn();
      return { ms: performance.now() - start, value };
    } catch (error) {
      return { ms: performance.now() - start, error };
    }
  };

  it("refuses a {rows} table of about 2 MB at once, with a message that says what to do", () => {
    const content = rows(17000);
    expect(JSON.stringify(content).length).toBeGreaterThan(1.5 * 1024 * 1024);
    const out = timed(() => toBlockRow({ type: "table", content }, { onUnrecognised: "reject" }));
    expect(out.error).toBeInstanceOf(BlockContentError);
    const error = out.error as BlockContentError;
    expect(error.code).toBe("INVALID_BLOCK_CONTENT");
    expect(error.message).toMatch(/too large/);
    expect(error.message).toMatch(/256 KB/);
    expect(error.message).toMatch(/document form|several blocks/);
    expect(out.ms).toBeLessThan(1500);
  });

  it("refuses Markdown {text} and a plain string above the limit; keeps the index when one is given", () => {
    const text = "*a* _b_ **c** `d` [x](http://e.f) ".repeat(9000);
    expect(text.length).toBeGreaterThan(MAX_INTERPRETED_CONTENT);
    for (const content of [{ text }, text]) {
      const out = timed(() => toBlockRow({ type: "paragraph", content }));
      expect(out.error).toBeInstanceOf(BlockContentError);
      expect(out.ms).toBeLessThan(1500);
      const indexed = (out.error as BlockContentError).atIndex(3);
      expect(indexed.message).toMatch(/at index 3/);
      expect(indexed.message).toMatch(/too large/);
    }
  });

  it("reads the same content just under the limit as before", () => {
    const text = "word ".repeat(Math.floor((MAX_INTERPRETED_CONTENT - 64) / 5));
    const row = toBlockRow({ type: "paragraph", content: { text } });
    expect(row.plainText.trim()).toBe(text.trim());
  });

  it("accepts what the editor sends for a 5,000-line paste: one paragraph in the document form, about 500 KB", () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i} some words here to pad it out a bit more text here`);
    const content = {
      type: "paragraph",
      content: lines.flatMap((line, i) => (i === 0 ? [{ type: "text", text: line }] : [{ type: "hardBreak" }, { type: "text", text: line }])),
    };
    expect(JSON.stringify(content).length).toBeGreaterThan(MAX_INTERPRETED_CONTENT);
    const out = timed(() => toBlockRow({ id: "b_paste", type: "paragraph", content }));
    expect(out.error).toBeUndefined();
    expect(out.value!.plainText.split("\n")).toHaveLength(5000);
    expect(out.ms).toBeLessThan(3000);
  });

  it("accepts a large table in the document form", () => {
    const cell = (text: string) => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const content = { type: "table", content: Array.from({ length: 2000 }, (_, r) => ({ type: "tableRow", content: Array.from({ length: 10 }, (_, c) => cell(`c${r}_${c}`)) })) };
    expect(JSON.stringify(content).length).toBeGreaterThan(MAX_INTERPRETED_CONTENT);
    expect(() => toBlockRow({ type: "table", content })).not.toThrow();
  });

  it("refuses a document-form node that carries an interpreted part above the limit", () => {
    const content = { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", text: "x ".repeat(MAX_INTERPRETED_CONTENT) }] }] };
    expect(() => toBlockRow({ type: "table", content })).toThrow(/too large/);
  });

  // T076 re-review R1: a node-shaped tree whose root is not the node its block type stores is read as text (a table's
  // or a toggle's content then goes through the Markdown reader whole): 4.4 MB took 7 s.
  const TEXT_TYPES = ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote", "callout", "codeBlock", "divider", "toggle", "columnList", "table", "image", "equation"];
  const big = "*a* _b_ **c** `d` ".repeat(Math.ceil((2 * MAX_INTERPRETED_CONTENT) / 18));
  const otherRoots: Array<[string, unknown]> = [
    ["a node no block stores", { type: "weird", content: [{ type: "odd", content: [{ type: "text", text: big }] }] }],
    ["a text node", { type: "text", text: big }],
    ["a doc", { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: big }] }] }],
  ];
  for (const type of TEXT_TYPES) {
    for (const [label, content] of otherRoots) {
      if (type === "paragraph" && label === "a doc") continue;
      it(`refuses a ${type} whose content over the limit has ${label} at its root, at once`, () => {
        const out = timed(() => toBlockRow({ type, content }));
        expect(out.error).toBeInstanceOf(BlockContentError);
        expect((out.error as BlockContentError).message).toMatch(/too large/);
        expect(out.ms).toBeLessThan(1500);
      });
    }
  }

  it("accepts a paragraph given as a doc of paragraphs over the limit (the previous web's form; read fast)", () => {
    const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: big }] }] };
    const out = timed(() => toBlockRow({ type: "paragraph", content }));
    expect(out.error).toBeUndefined();
    expect(out.ms).toBeLessThan(3000);
  });

  it("does not limit a copy of a stored row (keep) or an island's content", () => {
    const content = rows(3000);
    expect(JSON.stringify(content).length).toBeGreaterThan(MAX_INTERPRETED_CONTENT);
    expect(() => toBlockRow({ type: "table", content }, { onUnrecognised: "keep" })).not.toThrow();
    expect(() => toBlockRow({ type: "embed", content: { data: "x".repeat(2 * MAX_INTERPRETED_CONTENT) } })).not.toThrow();
  });
});

describe("bumpContentVersion", () => {
  it("increments Page.contentVersion by one and returns the new value", async () => {
    const { page } = await seedPage();
    const first = await prisma.$transaction((tx) => bumpContentVersion(tx, page.id));
    const second = await prisma.$transaction((tx) => bumpContentVersion(tx, page.id));
    expect(first).toBe(1);
    expect(second).toBe(2);
    expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(2);
  });

  it("is undone when the surrounding transaction fails", async () => {
    const { page } = await seedPage();
    await expect(
      prisma.$transaction(async (tx) => {
        await bumpContentVersion(tx, page.id);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(0);
  });
});
