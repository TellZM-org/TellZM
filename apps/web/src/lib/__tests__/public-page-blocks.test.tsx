// @vitest-environment jsdom
/**
 * Unit and rendering tests for the published-page block parser, URL sanitiser,
 * and read-only block renderer (spec 078 T217).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import {
  buildPublicPagePath,
  parsePublicBlocks,
  sanitizeImageUrl,
  sanitizeLinkUrl,
} from "../public-page";
import { PublicBlockRenderer } from "../../components/pages/PublicBlockRenderer";

// The budget of filler cells is 300 here, so that a test page can pass it without rendering 50,000 cells: the
// renderer is asked to read every block of a page on one budget, and this is the budget it then gets.
vi.mock("@axon/page-doc/dist/table-repair.js", async (original) => {
  const actual = await original<typeof import("@axon/page-doc/dist/table-repair.js")>();
  return { ...actual, oneFillerBudget: <T,>(run: () => T): T => actual.sharingFillers(actual.fillerBudget(300), run) };
});

afterEach(() => {
  cleanup();
});

describe("public page URL helpers (T217)", () => {
  it("builds a clean encoded public page path from workspace and page slugs", () => {
    expect(buildPublicPagePath("acme", "launch-notes")).toBe("/p/acme/launch-notes");
    expect(buildPublicPagePath("acme co", "q1/notes")).toBe("/p/acme%20co/q1%2Fnotes");
  });

  it("allows only http, https, and mailto in link URLs", () => {
    expect(sanitizeLinkUrl("https://tellzm.com/docs?a=1#top")).toBe("https://tellzm.com/docs?a=1#top");
    expect(sanitizeLinkUrl("http://example.com/page")).toBe("http://example.com/page");
    expect(sanitizeLinkUrl("mailto:hello@tellzm.com")).toBe("mailto:hello@tellzm.com");
    expect(sanitizeLinkUrl("HTTPS://EXAMPLE.COM/UPPER")).toBe("https://example.com/UPPER");

    expect(sanitizeLinkUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeLinkUrl("  JaVaScRiPt:alert(1)")).toBeNull();
    expect(sanitizeLinkUrl("javascript\t:alert(1)")).toBeNull();
    expect(sanitizeLinkUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeLinkUrl("vbscript:msgbox(1)")).toBeNull();
    expect(sanitizeLinkUrl("file:///etc/passwd")).toBeNull();
    expect(sanitizeLinkUrl("//evil.example/path")).toBeNull();
    expect(sanitizeLinkUrl("/relative/path")).toBeNull();
    expect(sanitizeLinkUrl("")).toBeNull();
    expect(sanitizeLinkUrl(null)).toBeNull();
  });

  it("allows only http and https in image URLs", () => {
    expect(sanitizeImageUrl("https://cdn.example.com/img.png")).toBe("https://cdn.example.com/img.png");
    expect(sanitizeImageUrl("http://cdn.example.com/img.png")).toBe("http://cdn.example.com/img.png");
    expect(sanitizeImageUrl("mailto:hello@tellzm.com")).toBeNull();
    expect(sanitizeImageUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeImageUrl("data:image/svg+xml,<svg onload=alert(1)>")).toBeNull();
  });
});

describe("parsePublicBlocks (T217)", () => {
  it("reads only id, type, content, props, parent (or parentBlockId), and order (or position) and sorts by order", () => {
    const raw = [
      {
        id: "b2",
        type: "paragraph",
        content: "Second",
        props: { align: "left" },
        position: 2,
        parentBlockId: null,
        pageId: "secret-page-id",
        createdById: "secret-user-id",
        updatedById: "secret-editor-id",
        direction: "rtl",
      },
      {
        id: "b1",
        type: "heading",
        content: "First",
        props: { level: 2 },
        order: 1,
        parent: null,
      },
      {
        id: "b3",
        type: "paragraph",
        content: "Child of b1",
        props: {},
        position: 0,
        parentBlockId: "b1",
      },
      "invalid-entry",
      { id: "", type: "paragraph", content: "No id" },
    ];

    const parsed = parsePublicBlocks(raw);
    expect(parsed).toEqual([
      { id: "b3", type: "paragraph", content: "Child of b1", props: {}, parent: "b1", order: 0 },
      { id: "b1", type: "heading", content: "First", props: { level: 2 }, parent: null, order: 1 },
      { id: "b2", type: "paragraph", content: "Second", props: { align: "left" }, parent: null, order: 2 },
    ]);
    // Ensure internal fields are not leaked onto parsed objects
    for (const block of parsed) {
      expect(Object.keys(block).sort()).toEqual(["content", "id", "order", "parent", "props", "type"]);
    }
  });
});

describe("PublicBlockRenderer (T217)", () => {
  it("renders supported document blocks read-only and hides unsupported/internal blocks completely", () => {
    const blocks = parsePublicBlocks([
      { id: "h1", type: "heading", content: "Welcome", props: { level: 2 }, position: 1 },
      {
        id: "p1",
        type: "paragraph",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Hello " },
                { type: "text", text: "world", marks: [{ type: "bold" }] },
                { type: "text", text: " — " },
                {
                  type: "text",
                  text: "docs",
                  marks: [{ type: "link", attrs: { href: "https://tellzm.com/docs" } }],
                },
                { type: "text", text: " and " },
                {
                  type: "text",
                  text: "email us",
                  marks: [{ type: "link", attrs: { href: "mailto:hello@tellzm.com" } }],
                },
                { type: "text", text: " and " },
                {
                  type: "text",
                  text: "bad link",
                  marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
                },
              ],
            },
          ],
        },
        props: {},
        position: 2,
      },
      { id: "q1", type: "quote", content: "A wise quote", props: {}, position: 3 },
      { id: "c1", type: "codeBlock", content: "const x = '<script>alert(1)</script>';", props: { language: "ts" }, position: 4 },
      { id: "cl1", type: "checkListItem", content: [{ text: "Done item", checked: true }, { text: "Open item", checked: false }], props: {}, position: 5 },
      { id: "img1", type: "image", content: null, props: { url: "https://cdn.example.com/ok.png", alt: "Diagram" }, position: 6 },
      { id: "img-bad", type: "image", content: null, props: { url: "javascript:alert(1)", alt: "Bad" }, position: 7 },
      // Unsupported / internal block types MUST render nothing
      { id: "u1", type: "embed", content: { secret: "table-data" }, props: { sourceId: "tbl_1" }, position: 8 },
      { id: "u2", type: "synced_ref", content: "Internal synced text", props: {}, position: 9 },
      { id: "u3", type: "pageMention", content: "Secret HR Page", props: {}, position: 10 },
      { id: "u4", type: "taskMention", content: "Secret Task", props: {}, position: 11 },
      { id: "u5", type: "form", content: { title: "Internal Form" }, props: {}, position: 12 },
      { id: "u6", type: "whiteboard_embed", content: null, props: { whiteboardId: "wb_1" }, position: 13 },
      { id: "u7", type: "future_unknown_block", content: "Should not appear", props: {}, position: 14 },
    ]);

    const { container } = render(<PublicBlockRenderer blocks={blocks} />);

    expect(screen.getByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    expect(screen.getByText("world").tagName).toBe("STRONG");

    const docsLink = screen.getByRole("link", { name: "docs" });
    expect(docsLink).toHaveAttribute("href", "https://tellzm.com/docs");
    expect(docsLink).toHaveAttribute("rel", expect.stringContaining("noopener"));

    const mailLink = screen.getByRole("link", { name: "email us" });
    expect(mailLink).toHaveAttribute("href", "mailto:hello@tellzm.com");

    // Unsafe javascript: link renders plain text, NOT an anchor
    expect(screen.getByText(/bad link/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "bad link" })).toBeNull();

    // Raw HTML in stored text is never parsed as HTML
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText("const x = '<script>alert(1)</script>';")).toBeInTheDocument();

    // Safe image renders; unsafe image renders nothing
    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toHaveAttribute("src", "https://cdn.example.com/ok.png");
    expect(imgs[0]).toHaveAttribute("alt", "Diagram");

    // Unsupported block types render nothing at all
    expect(screen.queryByText(/Internal synced text/i)).toBeNull();
    expect(screen.queryByText(/Secret HR Page/i)).toBeNull();
    expect(screen.queryByText(/Secret Task/i)).toBeNull();
    expect(screen.queryByText(/Internal Form/i)).toBeNull();
    expect(screen.queryByText(/Should not appear/i)).toBeNull();
    expect(screen.queryByText(/Unsupported block/i)).toBeNull();
  });

  it("renders raw HTML inside plain paragraph text safely as text, never HTML", () => {
    const blocks = parsePublicBlocks([
      { id: "p-xss", type: "paragraph", content: '<img src=x onerror="alert(1)">Hello', props: {}, position: 1 },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText('<img src=x onerror="alert(1)">Hello')).toBeInTheDocument();
  });

  it("nests child blocks under their parent in order", () => {
    const blocks = parsePublicBlocks([
      { id: "parent-1", type: "paragraph", content: "Parent text", props: {}, position: 1 },
      { id: "child-2", type: "paragraph", content: "Child second", props: {}, parentBlockId: "parent-1", position: 2 },
      { id: "child-1", type: "paragraph", content: "Child first", props: {}, parentBlockId: "parent-1", position: 1 },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    const text = container.textContent ?? "";
    expect(text.indexOf("Parent text")).toBeLessThan(text.indexOf("Child first"));
    expect(text.indexOf("Child first")).toBeLessThan(text.indexOf("Child second"));
  });

  it("drops unsafe bookmark URLs and never uses dangerouslySetInnerHTML in the reader", () => {
    const blocks = parsePublicBlocks([
      { id: "bm-ok", type: "bookmark", content: { text: "Safe bookmark", url: "https://tellzm.com" }, props: {}, position: 1 },
      { id: "bm-bad", type: "bookmark", content: { text: "Evil bookmark", url: "javascript:alert(1)" }, props: {}, position: 2 },
    ]);
    render(<PublicBlockRenderer blocks={blocks} />);
    expect(screen.getByRole("link", { name: "Safe bookmark" })).toHaveAttribute("href", "https://tellzm.com/");
    expect(screen.queryByText("Evil bookmark")).toBeNull();

    const files = [
      join(__dirname, "../../components/pages/PublicBlockRenderer.tsx"),
      join(__dirname, "../../../app/p/[workspaceSlug]/[pageSlug]/PublishedPageClient.tsx"),
      join(__dirname, "../../../app/p/[workspaceSlug]/[pageSlug]/page.tsx"),
    ];
    for (const file of files) {
      expect(readFileSync(file, "utf8")).not.toContain("dangerouslySetInnerHTML");
    }
  });
});

// ─── Canonical blocks (spec 079, task 8) ─────────────────────────────────────
//
// New and edited rows are stored as one document node (`content`) plus the
// attributes that live in `props`; old rows keep their old shapes until the
// conversion. The reader accepts both and renders text through React only.

const txt = (text: string, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>) => ({
  type: "text",
  text,
  ...(marks ? { marks } : {}),
});
const para = (...inline: unknown[]) => ({ type: "paragraph", content: inline });
const li = (...inline: unknown[]) => ({ type: "listItem", content: [para(...inline)] });
const bullet = (...items: unknown[][]) => ({ type: "bulletList", content: items.map((i) => li(...i)) });
const ordered = (...items: unknown[][]) => ({ type: "orderedList", content: items.map((i) => li(...i)) });
const task = (...items: Array<[boolean, ...unknown[]]>) => ({
  type: "taskList",
  content: items.map(([checked, ...inline]) => ({ type: "taskItem", attrs: { checked }, content: [para(...inline)] })),
});

describe("parsePublicBlocks accepts canonical blocks (spec 079 T8)", () => {
  it("keeps a canonical block's node content and props as they are", () => {
    const node = para(txt("Hello"));
    const parsed = parsePublicBlocks([{ id: "c1", type: "paragraph", content: node, props: {}, parent: null, order: 1 }]);
    expect(parsed).toEqual([{ id: "c1", type: "paragraph", content: node, props: {}, parent: null, order: 1 }]);
  });
});

describe("PublicBlockRenderer renders canonical blocks (spec 079 T8)", () => {
  it("renders a canonical paragraph with marks, safe links with rel, and refuses a javascript: link mark", () => {
    const blocks = parsePublicBlocks([
      {
        id: "p1",
        type: "paragraph",
        position: 1,
        props: {},
        content: para(
          txt("plain "),
          txt("bold", [{ type: "bold" }]),
          txt(" "),
          txt("docs", [{ type: "link", attrs: { href: "https://tellzm.com/docs" } }]),
          txt(" "),
          txt("evil", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]),
          txt(" "),
          txt("data", [{ type: "link", attrs: { href: "data:text/html,<script>alert(1)</script>" } }]),
        ),
      },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    const docs = screen.getByRole("link", { name: "docs" });
    expect(docs).toHaveAttribute("href", "https://tellzm.com/docs");
    expect(docs.getAttribute("rel")).toContain("noopener");
    expect(docs.getAttribute("rel")).toContain("noreferrer");
    expect(screen.getByText(/evil/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "evil" })).toBeNull();
    expect(screen.queryByRole("link", { name: "data" })).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(1);
    expect(container.querySelector("script")).toBeNull();
  });

  it("renders hostile text and image alt as text and attributes, never as markup", () => {
    const blocks = parsePublicBlocks([
      { id: "p1", type: "paragraph", position: 1, props: {}, content: para(txt('"><script>alert(1)</script><img src=x onerror=alert(2)>')) },
      { id: "img", type: "image", position: 2, content: { type: "image" }, props: { url: "https://cdn.example.com/ok.png", alt: '"><script>alert(3)</script>' } },
      { id: "h", type: "heading", position: 3, content: { type: "heading", content: [txt("<b>not bold</b>")] }, props: { level: 2 } },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(container.querySelector("img[onerror]")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText('"><script>alert(1)</script><img src=x onerror=alert(2)>')).toBeInTheDocument();
    expect(container.querySelector("img")?.getAttribute("alt")).toBe('"><script>alert(3)</script>');
    expect(screen.getByRole("heading", { name: "<b>not bold</b>" })).toBeInTheDocument();
  });

  it("renders an unknown block type, a placeholder and a hidden type as nothing", () => {
    const blocks = parsePublicBlocks([
      { id: "u1", type: "future_unknown_block", position: 1, content: para(txt("must not appear")), props: {} },
      { id: "u2", type: "paragraph", position: 2, content: null, props: {} },
      { id: "u3", type: "checkListItem", position: 3, content: null, props: {} },
      { id: "u4", type: "bulletListItem", position: 4, content: null, props: {} },
      { id: "u5", type: "embed", position: 5, content: { secret: "hidden embed" }, props: {} },
      { id: "u6", type: "bulletList", position: 6, content: null, props: {} },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(container.textContent).toBe("");
    expect(container.querySelector("li")).toBeNull();
  });

  it("renders consecutive list rows as one list; numbering starts at 1", () => {
    const blocks = parsePublicBlocks([
      { id: "a", type: "bulletListItem", position: 1, content: bullet([txt("one")]), props: {} },
      { id: "b", type: "bulletListItem", position: 2, content: bullet([txt("two")]), props: {} },
      { id: "x", type: "paragraph", position: 3, content: para(txt("break")), props: {} },
      { id: "c", type: "numberedListItem", position: 4, content: ordered([txt("first")]), props: {} },
      { id: "d", type: "numberedListItem", position: 5, content: ordered([txt("second")]), props: {} },
      { id: "e", type: "numberedListItem", position: 6, content: ordered([txt("third")]), props: {} },
      { id: "f", type: "checkListItem", position: 7, content: task([true, txt("done")]), props: {} },
      { id: "g", type: "checkListItem", position: 8, content: task([false, txt("todo")]), props: {} },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    const uls = container.querySelectorAll("ul");
    const ols = container.querySelectorAll("ol");
    expect(ols).toHaveLength(1);
    expect(ols[0]!.querySelectorAll("li")).toHaveLength(3);
    // one bullet list of two items, one task list of two items
    expect(uls).toHaveLength(2);
    expect(uls[0]!.querySelectorAll("li")).toHaveLength(2);
    expect(uls[1]!.querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByLabelText("Completed")).toBeInTheDocument();
    expect(screen.getByLabelText("Not completed")).toBeInTheDocument();
  });

  it("renders a mention as plain text, not a link", () => {
    const blocks = parsePublicBlocks([
      {
        id: "m",
        type: "paragraph",
        position: 1,
        props: {},
        content: para(txt("ask "), { type: "mention", attrs: { kind: "page", id: "p1", label: "Roadmap" } }),
      },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(screen.getByText("@Roadmap")).toBeInTheDocument();
    expect(container.querySelector("a")).toBeNull();
  });

  it("draws a mention from the published label alone, as text without an anchor, and nothing for a bare mention", () => {
    const blocks = parsePublicBlocks([
      {
        id: "m",
        type: "paragraph",
        position: 1,
        props: {},
        content: para(txt("ask "), { type: "mention", attrs: { label: "Sara" } }, txt(" about it "), { type: "mention" }),
      },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(container.textContent).toBe("ask @Sara about it ");
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("[href]")).toBeNull();
  });

  for (const key of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    it(`a stored callout colour or heading level "${key}" does not resolve through the prototype`, () => {
      const blocks = parsePublicBlocks([
        { id: "co", type: "callout", position: 1, content: { type: "callout", content: [para(txt("Careful"))] }, props: { icon: "!", color: key } },
        { id: "h", type: "heading", position: 2, content: { type: "heading", content: [txt("Head")] }, props: { level: key } },
      ]);
      const { container } = render(<PublicBlockRenderer blocks={blocks} />);
      expect(screen.getByText("Careful")).toBeInTheDocument();
      const html = container.innerHTML;
      expect(html).not.toContain("function");
      expect(html).not.toContain("[native code]");
      expect(html).not.toContain("=>");
      // the fallback colour (blue) is used
      expect(html).toContain("bg-info/10");
    });
  }

  it("renders canonical callout (icon from props), code (language from props), heading level, quote, table, toggle and columns", () => {
    const blocks = parsePublicBlocks([
      { id: "co", type: "callout", position: 1, content: { type: "callout", content: [para(txt("Careful"))] }, props: { icon: "🔥", color: "red" } },
      { id: "cb", type: "codeBlock", position: 2, content: { type: "codeBlock", content: [txt("let x = 1 < 2;")] }, props: { language: "ts" } },
      { id: "h3", type: "heading", position: 3, content: { type: "heading", content: [txt("Third")] }, props: { level: 3 } },
      { id: "q", type: "quote", position: 4, content: { type: "blockquote", content: [para(txt("Wise words"))] }, props: {} },
      {
        id: "t",
        type: "table",
        position: 5,
        props: {},
        content: {
          type: "table",
          content: [
            { type: "tableRow", content: [{ type: "tableHeader", content: [para(txt("H1"))] }, { type: "tableHeader", content: [para(txt("H2"))] }] },
            { type: "tableRow", content: [{ type: "tableCell", content: [para(txt("c1"))] }, { type: "tableCell", content: [para(txt("c2"))] }] },
          ],
        },
      },
      {
        id: "tg",
        type: "toggle",
        position: 6,
        props: {},
        content: {
          type: "toggle",
          content: [
            { type: "toggleSummary", content: [txt("More")] },
            { type: "toggleBody", content: [para(txt("hidden text"))] },
          ],
        },
      },
      {
        id: "cl",
        type: "columnList",
        position: 7,
        props: { ratio: "1:1" },
        content: {
          type: "columnList",
          content: [
            { type: "column", content: [para(txt("left col"))] },
            { type: "column", content: [para(txt("right col"))] },
          ],
        },
      },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(screen.getByText("🔥")).toBeInTheDocument();
    expect(screen.getByText("Careful")).toBeInTheDocument();
    expect(screen.getByText("ts")).toBeInTheDocument();
    expect(screen.getByText("let x = 1 < 2;")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Third", level: 3 })).toBeInTheDocument();
    expect(container.querySelector("blockquote")?.textContent).toBe("Wise words");
    expect(screen.getByText("H1").closest("th")).not.toBeNull();
    expect(screen.getByText("c2").closest("td")).not.toBeNull();
    expect(container.querySelector("details summary")?.textContent).toBe("More");
    expect(screen.getByText("hidden text")).toBeInTheDocument();
    expect(screen.getByText("left col")).toBeInTheDocument();
    expect(screen.getByText("right col")).toBeInTheDocument();
  });

  it("renders a canonical image from props, accepting http(s) and root-relative sources only", () => {
    const blocks = parsePublicBlocks([
      { id: "i1", type: "image", position: 1, content: { type: "image" }, props: { url: "https://cdn.example.com/a.png", alt: "A" } },
      { id: "i2", type: "image", position: 2, content: { type: "image" }, props: { url: "/uploads/b.png", alt: "B" } },
      { id: "i3", type: "image", position: 3, content: { type: "image" }, props: { url: "javascript:alert(1)", alt: "C" } },
      { id: "i4", type: "image", position: 4, content: { type: "image" }, props: { url: "//evil.example/x.png", alt: "D" } },
      { id: "i5", type: "image", position: 5, content: { type: "image" }, props: { url: "data:image/svg+xml,<svg onload=alert(1)>", alt: "E" } },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    const srcs = [...container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toEqual(["https://cdn.example.com/a.png", "/uploads/b.png"]);
  });

  it("builds the table of contents from canonical headings", () => {
    const blocks = parsePublicBlocks([
      { id: "toc", type: "tableOfContents", position: 1, content: null, props: {} },
      { id: "h1", type: "heading", position: 2, content: { type: "heading", content: [txt("Intro")] }, props: { level: 1 } },
      { id: "h2", type: "heading", position: 3, content: "Legacy heading", props: { level: 2 } },
    ]);
    render(<PublicBlockRenderer blocks={blocks} />);
    const nav = screen.getByRole("navigation", { name: "Table of contents" });
    expect(nav.textContent).toContain("Intro");
    expect(nav.textContent).toContain("Legacy heading");
  });

  it("still renders the old shapes (list items as an array, a toggle with blocks, columns with blocks)", () => {
    const blocks = parsePublicBlocks([
      { id: "l", type: "bulletListItem", position: 1, content: [{ text: "old one" }, { text: "old two" }], props: {} },
      { id: "tg", type: "toggle", position: 2, content: { text: "Old toggle", blocks: [{ id: "x", type: "paragraph", content: { text: "old child" } }] }, props: {} },
      { id: "cl", type: "columnList", position: 3, content: { columns: [{ blocks: [{ id: "y", type: "paragraph", content: { text: "old column" } }] }] }, props: {} },
      { id: "tb", type: "table", position: 4, content: { rows: [["a", "b"], ["c", "d"]] }, props: {} },
    ]);
    const { container } = render(<PublicBlockRenderer blocks={blocks} />);
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByText("Old toggle")).toBeInTheDocument();
    expect(screen.getByText("old child")).toBeInTheDocument();
    expect(screen.getByText("old column")).toBeInTheDocument();
    expect(screen.getByText("a").closest("th")).not.toBeNull();
    expect(screen.getByText("d").closest("td")).not.toBeNull();
  });

  it("does not use dangerouslySetInnerHTML (the file is checked too)", () => {
    expect(readFileSync(join(__dirname, "../public-page.ts"), "utf8")).not.toContain("dangerouslySetInnerHTML");
  });
});

// Spec 079 T097 fix round 5 (A): a published page is one read of one page in the visitor's browser.
describe("PublicBlockRenderer: one budget of filler cells for the page", () => {
  it("five tables that each miss 100 places: three are filled, two stay as they are, and every cell with text is shown", () => {
    // Ten cells above ten empty rows, in the older form: alone each is filled with 100 cells.
    const blocks = Array.from({ length: 5 }, (_, i) => ({
      id: `t${i}`,
      type: "table",
      content: { rows: [Array.from({ length: 10 }, (_, c) => `t${i}c${c}`), ...Array.from({ length: 10 }, () => [])] },
      props: {},
      parent: null,
      order: i,
    }));
    const { container } = render(<PublicBlockRenderer blocks={parsePublicBlocks(blocks)} />);
    const tables = Array.from(container.querySelectorAll("table"));
    expect(tables.map((table) => table.querySelectorAll("th, td").length)).toEqual([110, 110, 110, 10, 10]);
    expect(screen.getByText("t4c9")).toBeTruthy();
  });
});
