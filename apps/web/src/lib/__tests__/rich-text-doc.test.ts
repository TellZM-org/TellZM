/**
 * Run with:  npx tsx --test apps/web/src/lib/__tests__/rich-text-doc.test.ts
 * Uses node:test so apps/web needs no test-runner dependency.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { plainToTiptapDoc, toTiptapDoc, richTextToPlain, richTextToHtml } from "../rich-text.js";

type Node = { type?: string; text?: string; content?: Node[] };

const paras = (doc: { content: unknown[] }) => doc.content as Node[];

test("the reported bug: a multi-paragraph description keeps its paragraphs", () => {
  // Descriptions written by the MCP tools arrive as a bare string with \n.
  // Handed to Tiptap as-is it was read as HTML, where newlines collapse to
  // spaces — six numbered points rendered as one run-on block.
  const text = "Intro line.\n\n1) First point.\n\n2) Second point.";
  const doc = plainToTiptapDoc(text);

  assert.equal(doc.type, "doc");
  assert.equal(paras(doc).length, 3, "blank lines should start new paragraphs");
  assert.equal(paras(doc)[0]?.content?.[0]?.text, "Intro line.");
  assert.equal(paras(doc)[1]?.content?.[0]?.text, "1) First point.");
  assert.equal(paras(doc)[2]?.content?.[0]?.text, "2) Second point.");
});

test("a single newline is a hard break inside one paragraph, not a new one", () => {
  const doc = plainToTiptapDoc("line one\nline two");
  assert.equal(paras(doc).length, 1);
  const inline = paras(doc)[0]?.content ?? [];
  assert.deepEqual(
    inline.map((n) => n.type),
    ["text", "hardBreak", "text"],
  );
});

test("three or more newlines still make exactly one paragraph break", () => {
  const doc = plainToTiptapDoc("a\n\n\n\nb");
  assert.equal(paras(doc).length, 2);
});

test("CRLF is normalised, so pasted Windows text does not double up", () => {
  const doc = plainToTiptapDoc("a\r\n\r\nb");
  assert.equal(paras(doc).length, 2);
  assert.equal(paras(doc)[0]?.content?.[0]?.text, "a");
  assert.equal(paras(doc)[1]?.content?.[0]?.text, "b");
});

test("no empty text node is emitted — ProseMirror rejects those", () => {
  const doc = plainToTiptapDoc("a\n\nb");
  for (const p of paras(doc)) {
    for (const n of p.content ?? []) {
      if (n.type === "text") assert.ok((n.text ?? "").length > 0, "empty text node emitted");
    }
  }
});

test("round-trips back to the same text", () => {
  const text = "Intro.\n\n1) One.\n\n2) Two.";
  assert.equal(richTextToPlain(plainToTiptapDoc(text)), text);
});

test("toTiptapDoc passes an existing document through untouched", () => {
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] };
  assert.equal(toTiptapDoc(doc), doc, "should be the same object, not a copy");
});

test("toTiptapDoc converts a string", () => {
  const out = toTiptapDoc("a\n\nb") as { type: string; content: unknown[] };
  assert.equal(out.type, "doc");
  assert.equal(out.content.length, 2);
});

test("toTiptapDoc yields null for empty, blank and non-text values", () => {
  // null rather than an empty doc: the editor shows its placeholder, and a
  // whitespace-only string is not content worth rendering.
  assert.equal(toTiptapDoc(null), null);
  assert.equal(toTiptapDoc(undefined), null);
  assert.equal(toTiptapDoc(""), null);
  assert.equal(toTiptapDoc("   \n  "), null);
  assert.equal(toTiptapDoc(42), null);
  assert.equal(toTiptapDoc(true), null);
});

// ── richTextToHtml: the read view must render lists/marks, not flatten them ──

const bulletDoc = {
  type: "doc",
  content: [
    { type: "bulletList", content: [
      { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "first" }] }] },
      { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "second" }] }] },
    ] },
  ],
};

test("renders a bulleted list as <ul> with <li> items, not flattened text", () => {
  const html = richTextToHtml(bulletDoc);
  assert.match(html, /<ul[ >]/, "bulleted list must render a <ul>");
  assert.equal((html.match(/<li[ >]/g) ?? []).length, 2, "two list items");
  assert.match(html, />first</);
  assert.match(html, />second</);
});

test("renders a numbered list as <ol>", () => {
  const doc = { type: "doc", content: [
    { type: "orderedList", content: [
      { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] },
    ] },
  ] };
  assert.match(richTextToHtml(doc), /<ol[ >]/);
});

test("renders bold and italic marks", () => {
  const doc = { type: "doc", content: [
    { type: "paragraph", content: [
      { type: "text", text: "b", marks: [{ type: "bold" }] },
      { type: "text", text: "i", marks: [{ type: "italic" }] },
    ] },
  ] };
  const html = richTextToHtml(doc);
  assert.match(html, /<strong>b<\/strong>/);
  assert.match(html, /<em>i<\/em>/);
});

test("escapes text so stored content cannot inject markup", () => {
  const doc = { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "<script>x</script>" }] },
  ] };
  const html = richTextToHtml(doc);
  assert.doesNotMatch(html, /<script>/, "raw tags from content must be escaped");
  assert.match(html, /&lt;script&gt;/);
});

test("a bare string renders as paragraph(s), preserving blank-line breaks", () => {
  const html = richTextToHtml("one\n\ntwo");
  assert.equal((html.match(/<p[ >]/g) ?? []).length, 2, "two paragraphs");
  assert.match(html, />one</);
  assert.match(html, />two</);
});

// ── media nodes: a pasted/dropped screenshot must DISPLAY, not only edit ──

// Shape copied from a real entry: the editor stores a pasted screenshot as a
// block `media` node (atom — it has no children), with the uploaded file's URL.
const SHOT = "https://files.example/uploads/workspace/picture.png";
const mediaNode = (attrs: Record<string, unknown>) => ({ type: "media", attrs });
const docOf = (...content: unknown[]) => ({ type: "doc", content });
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

test("the reported bug: a screenshot (media node) renders as an <img>, not nothing", () => {
  const html = richTextToHtml(
    docOf(mediaNode({ src: SHOT, mimeType: "image/png", filename: "01-bug-blank-grey-screen.png" })),
  );
  assert.match(html, /<img /, "an image media node must render an <img>");
  assert.ok(html.includes(`src="${SHOT}"`), "the img must point at the uploaded file");
  assert.match(html, /alt="01-bug-blank-grey-screen\.png"/, "alt falls back to the filename");
});

test("a screenshot links to the full-size file, opening safely in a new tab", () => {
  const html = richTextToHtml(docOf(mediaNode({ src: SHOT, mimeType: "image/png", filename: "a.png" })));
  assert.match(html, /<a [^>]*href="[^"]+"[^>]*>/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
});

test("images are constrained to the panel width so a wide screenshot cannot overflow", () => {
  const html = richTextToHtml(docOf(mediaNode({ src: SHOT, mimeType: "image/png", filename: "a.png" })));
  assert.match(html, /max-width:\s*100%/);
});

test("a non-image media node renders a file chip with the filename, not an <img>", () => {
  const url = "https://api.tellzm.com/uploads/ws/doc.pdf";
  const html = richTextToHtml(docOf(mediaNode({ src: url, mimeType: "application/pdf", filename: "spec.pdf" })));
  assert.doesNotMatch(html, /<img /);
  assert.match(html, /spec\.pdf/);
  assert.ok(html.includes(`href="${url}"`));
});

test("image-ness falls back to the file extension when mimeType is missing", () => {
  const html = richTextToHtml(docOf(mediaNode({ src: SHOT, mimeType: null, filename: null })));
  assert.match(html, /<img /);
});

test("media nodes keep their place between paragraphs", () => {
  const html = richTextToHtml(
    docOf(para("before"), mediaNode({ src: SHOT, mimeType: "image/png", filename: "s.png" }), para("after")),
  );
  const iBefore = html.indexOf("before");
  const iImg = html.indexOf("<img ");
  const iAfter = html.indexOf("after");
  assert.ok(iBefore >= 0 && iImg > iBefore && iAfter > iImg, "order must be before → image → after");
});

test("a document that is ONLY screenshots is not treated as empty", () => {
  const html = richTextToHtml(docOf(mediaNode({ src: SHOT, mimeType: "image/png", filename: "s.png" })));
  assert.notEqual(html, "", "an image-only description must not render as 'empty'");
});

test("seven screenshots in one description all render", () => {
  const shots = Array.from({ length: 7 }, (_, i) =>
    mediaNode({ src: `${SHOT}?n=${i}`, mimeType: "image/png", filename: `s${i}.png` }),
  );
  const html = richTextToHtml(docOf(para("intro"), ...shots));
  assert.equal((html.match(/<img /g) ?? []).length, 7);
});

test("SECURITY: media with a javascript: / data: / vbscript: src renders nothing", () => {
  for (const src of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>x</script>", "vbscript:x"]) {
    const html = richTextToHtml(docOf(mediaNode({ src, mimeType: "image/png", filename: "x.png" })));
    assert.doesNotMatch(html, /<img /, `unsafe src rendered an <img>: ${src}`);
    assert.doesNotMatch(html, /href="(javascript|data|vbscript)/i, `unsafe src rendered a link: ${src}`);
  }
});

/** Attribute NAMES on a tag once every properly quoted value is blanked out. A
 *  breakout (an unescaped quote closing the value early) leaves the attacker's
 *  `onerror=` etc. as a bare attribute here; escaped text stays inside a value. */
function attrNames(tag: string): string[] {
  return (tag.replace(/"[^"]*"/g, '""').match(/\s([a-zA-Z][\w-]*)=/g) ?? []).map((m) => m.trim().slice(0, -1));
}

test("SECURITY: quotes in src / filename / alt cannot break out of the attribute", () => {
  const html = richTextToHtml(
    docOf(mediaNode({ src: `https://x.example/a.png"onerror="alert(1)`, mimeType: "image/png", filename: `a" onload="x` })),
  );
  const img = html.match(/<img [^>]*>/)?.[0] ?? "";
  const link = html.match(/<a [^>]*>/)?.[0] ?? "";
  assert.ok(img && link, "the image should still render (the URL scheme is fine)");
  // Only the attributes WE wrote may exist — no injected handler survives as an attribute.
  assert.deepEqual(attrNames(img).sort(), ["alt", "loading", "src", "style"]);
  assert.deepEqual(attrNames(link).sort(), ["href", "rel", "target"]);
  assert.ok(!img.includes('"onerror='), "a raw quote in src must be escaped, not close the attribute");
});

test("SECURITY: quotes in a file-chip filename cannot inject attributes either", () => {
  const html = richTextToHtml(
    docOf(mediaNode({ src: "https://x.example/a.pdf", mimeType: "application/pdf", filename: `a" onmouseover="x` })),
  );
  const link = html.match(/<a [^>]*>/)?.[0] ?? "";
  assert.deepEqual(attrNames(link).sort(), ["href", "rel", "style", "target"]);
});

test("a root-relative upload path is allowed; a bare relative or empty src is not", () => {
  const ok = richTextToHtml(docOf(mediaNode({ src: "/uploads/ws/a.png", mimeType: "image/png", filename: "a.png" })));
  assert.match(ok, /<img /);
  for (const src of ["", "uploads/a.png", "//evil.example/a.png"]) {
    const html = richTextToHtml(docOf(mediaNode({ src, mimeType: "image/png", filename: "a.png" })));
    assert.doesNotMatch(html, /<img /, `should not render: "${src}"`);
  }
});

test("empty / unrenderable values yield an empty string", () => {
  assert.equal(richTextToHtml(null), "");
  assert.equal(richTextToHtml(""), "");
  assert.equal(richTextToHtml(42), "");
  assert.equal(richTextToHtml({ type: "doc", content: [] }), "");
});
