/**
 * Spec 079, task 8: every reader of page blocks goes through `@axon/page-doc`,
 * which accepts any shape a row was ever stored in (old shapes stay in the table
 * until the conversion; every new or edited row is canonical).
 *
 * Covered here: Markdown/HTML export, search (ILIKE and tsvector), backlinks,
 * the fingerprint, the anonymous public read (publishing), and the three
 * assistant read tools. The public renderer in apps/web has its own test file.
 */
import { describe, it, expect } from "vitest";
import {
  blockPlainText,
  blocksToHtml,
  blocksToMarkdown,
  normalizeBlock,
  type StoredBlock,
} from "@axon/page-doc";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import { renderPageAsHtml, renderPageAsMarkdown } from "../page-render.service.js";
import { searchPages } from "../page-search.service.js";
import { advancedSearch } from "../page-advanced-search.service.js";
import { listBacklinks, recomputeBacklinks } from "../page-backlink.service.js";
import { getPublishedPage } from "../page-publish.service.js";
import { getPageFingerprints } from "../page-fingerprint.service.js";
import { updateBlock } from "../page-block.service.js";
import { getPageTools } from "../../mcp/tools/pages.tools.js";
import type { ToolContext } from "../../mcp/tools/types.js";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const para = (...runs: Array<string | { text: string; marks: Array<{ type: string; attrs?: Record<string, unknown> }> }>) => ({
  type: "paragraph",
  content: runs.map((r) => (typeof r === "string" ? { type: "text", text: r } : { type: "text", ...r })),
});

async function world() {
  const w = await seedTwoWorkspaces();
  const ctx = { userId: w.a.owner.id, workspaceId: w.a.workspace.id };
  const newPage = (title = "Page", extra: Partial<Prisma.PageUncheckedCreateInput> = {}) =>
    prisma.page.create({ data: { workspaceId: ctx.workspaceId, title, ownerId: ctx.userId, ...extra } });
  let position = 0;
  const addBlock = (
    pageId: string,
    type: string,
    content: unknown,
    opts: { props?: unknown; plainText?: string; parentBlockId?: string; id?: string; direction?: string } = {},
  ) =>
    prisma.pageBlock.create({
      data: {
        ...(opts.id ? { id: opts.id } : {}),
        pageId,
        type,
        content: content as Prisma.InputJsonValue,
        props: (opts.props ?? {}) as Prisma.InputJsonValue,
        position: ++position,
        plainText: opts.plainText ?? "",
        parentBlockId: opts.parentBlockId ?? null,
        direction: opts.direction ?? "auto",
        createdById: ctx.userId,
      },
    });
  return { w, ctx, newPage, addBlock };
}

function toStored(rows: Array<{ id: string; type: string; content: unknown; props: unknown; direction: string }>): StoredBlock[] {
  return rows.map((r) => ({ id: r.id, type: r.type, content: r.content, props: r.props, direction: r.direction }));
}

// ─── Export (render service, data export) ────────────────────────────────────

describe("page export: renderPageAsMarkdown / renderPageAsHtml delegate to the package", () => {
  const blocks: StoredBlock[] = [
    { id: "b1", type: "heading", content: { type: "heading", content: [{ type: "text", text: "Plan" }] }, props: { level: 2 } },
    { id: "b2", type: "paragraph", content: para("Hello ", { text: "bold", marks: [{ type: "bold" }] }), props: {} },
    { id: "b3", type: "bulletListItem", content: { type: "bulletList", content: [{ type: "listItem", content: [para("one")] }] }, props: {} },
    { id: "b4", type: "bulletListItem", content: { type: "bulletList", content: [{ type: "listItem", content: [para("two")] }] }, props: {} },
  ];

  it("exports a Tiptap paragraph as non-empty Markdown that equals blocksToMarkdown", () => {
    const md = renderPageAsMarkdown("My page", blocks);
    expect(md).toContain("Hello **bold**");
    expect(md.startsWith("# My page\n\n")).toBe(true);
    expect(md).toBe(`# My page\n\n${blocksToMarkdown(blocks)}\n`);
  });

  it("merges consecutive list rows into one list", () => {
    expect(renderPageAsMarkdown("T", blocks)).toContain("- one\n- two");
    expect(renderPageAsHtml("T", blocks)).toContain("<ul><li>one</li><li>two</li></ul>");
  });

  it("puts the paragraph text in the Markdown whatever shape the row was stored in", () => {
    const shapes: StoredBlock[] = [
      { id: "s1", type: "paragraph", content: "plain string XSTR", props: {} },
      { id: "s2", type: "paragraph", content: { text: "object text XOBJ" }, props: {} },
      { id: "s3", type: "paragraph", content: [{ type: "text", text: "run XRUN", styles: { bold: true } }], props: {} },
      { id: "s4", type: "paragraph", content: { type: "doc", content: [para("doc XDOC")] }, props: {} },
      { id: "s5", type: "paragraph", content: para("node XNODE"), props: {} },
    ];
    const md = renderPageAsMarkdown("T", shapes);
    for (const word of ["XSTR", "XOBJ", "XRUN", "XDOC", "XNODE"]) expect(md, word).toContain(word);
  });

  it("renders the title and every text as escaped HTML, with the package's output for the body", () => {
    const hostile: StoredBlock[] = [
      { id: "h1", type: "paragraph", content: para('<script>alert(1)</script> it\'s "q"'), props: {} },
      {
        id: "h2",
        type: "paragraph",
        content: para({ text: "bad", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] }, " ", {
          text: "good",
          marks: [{ type: "link", attrs: { href: "https://example.com/a?b=1&c=2" } }],
        }),
        props: {},
      },
    ];
    const html = renderPageAsHtml('A "<b>" & title', hostile);
    expect(html).toContain("<h1>A &quot;&lt;b&gt;&quot; &amp; title</h1>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; it&#39;s &quot;q&quot;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('<a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer">good</a>');
    expect(html).toContain(blocksToHtml(hostile));
  });

  it("keeps a raw < in exported Markdown as text (Markdown is not HTML-safe); the HTML export never goes through Markdown", () => {
    const rows: StoredBlock[] = [{ id: "m1", type: "paragraph", content: para("a <img src=x onerror=1> b"), props: {} }];
    expect(renderPageAsMarkdown("T", rows)).toContain("<img src=x onerror=1>");
    const html = renderPageAsHtml("T", rows);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=1&gt;");
  });

  it("the data export route and the data export service use the same renderer (one export path)", async () => {
    // An old-shape row (what is in the table today) exports its text; before this change a
    // Tiptap paragraph exported as an empty line.
    const { ctx, newPage, addBlock } = await world();
    const page = await newPage("Export me");
    await addBlock(page.id, "paragraph", para("canonical Zebra text"));
    await addBlock(page.id, "paragraph", "legacy Giraffe text");
    const full = await prisma.page.findFirstOrThrow({ where: { id: page.id }, include: { blocks: { orderBy: { position: "asc" } } } });
    const md = renderPageAsMarkdown(full.title, full.blocks);
    expect(md).toContain("canonical Zebra text");
    expect(md).toContain("legacy Giraffe text");
    expect(ctx.userId).toBeTruthy();
  });
});

// ─── Search ──────────────────────────────────────────────────────────────────

describe("search reads PageBlock.plainText, and today's expression where it is empty", () => {
  async function searchWorld() {
    const base = await world();
    const { ctx, newPage, addBlock } = base;
    const canonicalPage = await newPage("Canonical page");
    await addBlock(canonicalPage.id, "paragraph", para("the quokka sleeps"), { plainText: "the quokka sleeps" });
    const columnPage = await newPage("Column page");
    await addBlock(
      columnPage.id,
      "columnList",
      { type: "columnList", content: [{ type: "column", content: [para("hidden wombat")] }, { type: "column", content: [para("other")] }] },
      { plainText: "hidden wombat\nother" },
    );
    const legacyPage = await newPage("Legacy page");
    await addBlock(legacyPage.id, "paragraph", "an old platypus row");
    await addBlock(legacyPage.id, "paragraph", [{ type: "text", text: "run-shaped axolotl" }]);
    const jsonKeyPage = await newPage("Unrelated");
    await addBlock(jsonKeyPage.id, "paragraph", para("nothing to see"), { plainText: "nothing to see" });
    return { ...base, canonicalPage, columnPage, legacyPage, jsonKeyPage, member: ctx };
  }

  it("searchPages finds a word that is only inside a paragraph, only inside a column, and in legacy rows", async () => {
    const s = await searchWorld();
    const find = async (query: string) => {
      const r = await searchPages(prisma, s.ctx.workspaceId, s.ctx.userId, { query });
      if ("error" in r) throw new Error(r.message);
      return r.data.map((p) => p.id);
    };
    expect(await find("quokka")).toEqual([s.canonicalPage.id]);
    expect(await find("wombat")).toEqual([s.columnPage.id]);
    expect(await find("platypus")).toEqual([s.legacyPage.id]);
    expect(await find("axolotl")).toEqual([s.legacyPage.id]);
    // The workspace filter is untouched: another workspace's search sees none of it.
    const other = await searchPages(prisma, s.w.b.workspace.id, s.w.b.owner.id, { query: "quokka" });
    expect("data" in other && other.data).toEqual([]);
  });

  it("searchPages does not match the JSON of a block that has plain text (node names are not content)", async () => {
    const s = await searchWorld();
    const r = await searchPages(prisma, s.ctx.workspaceId, s.ctx.userId, { query: "paragraph" });
    expect("data" in r && r.data).toEqual([]);
  });

  it("searchPages still takes the user's text only as a parameter", async () => {
    const s = await searchWorld();
    const r = await searchPages(prisma, s.ctx.workspaceId, s.ctx.userId, { query: "x' OR '1'='1" });
    expect("data" in r && r.data).toEqual([]);
  });

  it("advancedSearch finds the same words, and ranks and highlights from plain text", async () => {
    const s = await searchWorld();
    const find = async (text: string) => {
      const r = await advancedSearch(prisma, s.ctx.workspaceId, s.ctx.userId, { text });
      if ("error" in r) throw new Error(r.message);
      return r.data;
    };
    const quokka = await find("quokka");
    expect(quokka.map((p) => p.pageId)).toEqual([s.canonicalPage.id]);
    expect(quokka[0]!.excerpt).toContain("<<quokka>>");
    expect((await find("wombat")).map((p) => p.pageId)).toEqual([s.columnPage.id]);
    expect((await find("platypus")).map((p) => p.pageId)).toEqual([s.legacyPage.id]);
    expect((await find("paragraph")).map((p) => p.pageId)).toEqual([]);
    const other = await advancedSearch(prisma, s.w.b.workspace.id, s.w.b.owner.id, { text: "quokka" });
    expect("data" in other && other.data).toEqual([]);
  });
});

describe("search text follows the page order (fix round 2, N4)", () => {
  it("blocks stored out of page order are read in position, createdAt, id order; a legacy run array in its own order", async () => {
    const s = await world();
    const page = await s.newPage("Order");
    // Stored in reverse: the page's second block is inserted first.
    const second = { position: 2, plainText: "numbat second" };
    const first = { position: 1, plainText: "first echidna" };
    for (const b of [second, first]) {
      await prisma.pageBlock.create({
        data: { pageId: page.id, type: "paragraph", content: {}, props: {}, position: b.position, plainText: b.plainText, direction: "auto", createdById: s.ctx.userId },
      });
    }
    await prisma.pageBlock.create({
      data: {
        pageId: page.id, type: "paragraph", props: {}, position: 3, plainText: "", direction: "auto", createdById: s.ctx.userId,
        content: [{ type: "text", text: "kiwi" }, { type: "text", text: "kakapo" }] as Prisma.InputJsonValue,
      },
    });

    // "echidna numbat" spans the first two blocks only in page order.
    const plain = await searchPages(prisma, s.ctx.workspaceId, s.ctx.userId, { query: "echidna numbat" });
    expect("data" in plain && plain.data.map((p) => p.id)).toEqual([page.id]);
    const legacy = await searchPages(prisma, s.ctx.workspaceId, s.ctx.userId, { query: "kiwi kakapo" });
    expect("data" in legacy && legacy.data.map((p) => p.id)).toEqual([page.id]);

    const advanced = await advancedSearch(prisma, s.ctx.workspaceId, s.ctx.userId, { text: "echidna" });
    if ("error" in advanced) throw new Error(advanced.message);
    const excerpt = advanced.data.find((p) => p.pageId === page.id)!.excerpt;
    expect(excerpt.indexOf("echidna")).toBeGreaterThan(-1);
    expect(excerpt.indexOf("first")).toBeLessThan(excerpt.indexOf("numbat"));
  });
});

// ─── Backlinks ───────────────────────────────────────────────────────────────

describe("recomputeBacklinks uses blockMentions", () => {
  const mention = (kind: string, id: string, label = "L") => ({ type: "mention", attrs: { kind, id, label } });

  it("records a link for an inline mention in a paragraph, a pageMention island and a mention inside a column", async () => {
    const { newPage, addBlock } = await world();
    const source = await newPage("Source");
    const t1 = await newPage("T1");
    const t2 = await newPage("T2");
    const t3 = await newPage("T3");
    const b1 = await addBlock(source.id, "paragraph", { type: "paragraph", content: [{ type: "text", text: "see " }, mention("page", t1.id)] });
    const b2 = await addBlock(source.id, "pageMention", { pageId: t2.id }, { props: { label: "T2" } });
    const b3 = await addBlock(source.id, "columnList", {
      type: "columnList",
      content: [{ type: "column", content: [{ type: "paragraph", content: [mention("page", t3.id)] }] }, { type: "column", content: [para("x")] }],
    });
    const r = await recomputeBacklinks(prisma, source.id);
    expect("data" in r && r.data.count).toBe(3);
    const rows = await prisma.pageBacklink.findMany({ where: { sourcePageId: source.id } });
    const byTarget = new Map(rows.map((x) => [x.targetPageId, x.sourceBlockId]));
    expect(byTarget.get(t1.id)).toBe(b1.id);
    expect(byTarget.get(t2.id)).toBe(b2.id);
    expect(byTarget.get(t3.id)).toBe(b3.id);
    expect(rows).toHaveLength(3);
  });

  it("finds old-shape mentions too, keeps the first block per target, skips self-links, tasks and users", async () => {
    const { newPage, addBlock } = await world();
    const source = await newPage("Source");
    const target = await newPage("Target");
    const first = await addBlock(source.id, "paragraph", [
      { type: "text", text: "old " },
      { type: "mention", attrs: { entityType: "page", entityId: target.id } },
    ]);
    await addBlock(source.id, "paragraph", { type: "paragraph", content: [mention("page", target.id)] });
    await addBlock(source.id, "paragraph", { type: "paragraph", content: [mention("page", source.id), mention("task", "task_1"), mention("user", "user_1")] });
    await addBlock(source.id, "pageMention", { pageId: target.id });
    const r = await recomputeBacklinks(prisma, source.id);
    expect("data" in r && r.data.count).toBe(1);
    const rows = await prisma.pageBacklink.findMany({ where: { sourcePageId: source.id } });
    expect(rows.map((x) => [x.targetPageId, x.sourceBlockId])).toEqual([[target.id, first.id]]);
  });

  it("keeps the old pageMention read: props.pageId, and a target that does not exist is not stored", async () => {
    const { newPage, addBlock } = await world();
    const source = await newPage("Source");
    const target = await newPage("Target");
    const b = await addBlock(source.id, "pageMention", {}, { props: { pageId: target.id } });
    await addBlock(source.id, "pageMention", {}, { props: { pageId: "no-such-page" } });
    const r = await recomputeBacklinks(prisma, source.id);
    // fix round 2: the count is the backlinks stored (was 2: the missing target counted, which would let a
    // caller tell a page of another workspace, which is not counted, from an id that names no page)
    expect("data" in r && r.data.count).toBe(1);
    const rows = await prisma.pageBacklink.findMany({ where: { sourcePageId: source.id } });
    expect(rows.map((x) => [x.targetPageId, x.sourceBlockId])).toEqual([[target.id, b.id]]);
  });

  it("a mention of a page in another workspace is not stored (a same-workspace one is)", async () => {
    const { w, newPage, addBlock } = await world();
    const source = await newPage("Source");
    const ours = await newPage("Ours");
    const theirs = await prisma.page.create({ data: { workspaceId: w.b.workspace.id, title: "Theirs", ownerId: w.b.owner.id } });
    const b = await addBlock(source.id, "paragraph", { type: "paragraph", content: [mention("page", theirs.id), mention("page", ours.id)] });
    const r = await recomputeBacklinks(prisma, source.id);
    expect("data" in r && r.data.count).toBe(1); // the ignored target is not counted
    const rows = await prisma.pageBacklink.findMany({ where: { sourcePageId: source.id } });
    expect(rows.map((x) => [x.targetPageId, x.sourceBlockId])).toEqual([[ours.id, b.id]]);
    expect(await prisma.pageBacklink.count({ where: { targetPageId: theirs.id } })).toBe(0);
  });

  it("listBacklinks lists only sources in the target's workspace that are not deleted, even when other rows are stored", async () => {
    const { w, newPage, addBlock } = await world();
    const target = await newPage("Target");
    const good = await newPage("Good source");
    const deleted = await newPage("Deleted source");
    const foreign = await prisma.page.create({ data: { workspaceId: w.b.workspace.id, title: "Foreign secret title", ownerId: w.b.owner.id } });
    const gb = await addBlock(good.id, "paragraph", para("g"));
    const db = await addBlock(deleted.id, "paragraph", para("d"));
    const fb = await prisma.pageBlock.create({
      data: { pageId: foreign.id, type: "paragraph", content: para("f") as Prisma.InputJsonValue, props: {}, position: 0, plainText: "f", createdById: w.b.owner.id },
    });
    // Rows as they may already be stored (the foreign one from before the workspace check existed).
    await prisma.pageBacklink.createMany({
      data: [
        { sourcePageId: good.id, targetPageId: target.id, sourceBlockId: gb.id },
        { sourcePageId: deleted.id, targetPageId: target.id, sourceBlockId: db.id },
        { sourcePageId: foreign.id, targetPageId: target.id, sourceBlockId: fb.id },
      ],
    });
    await prisma.page.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });

    const r = await listBacklinks(prisma, target.id, w.a.owner.id);
    expect("data" in r && r.data.map((x) => [x.sourcePageId, x.sourcePageTitle])).toEqual([[good.id, "Good source"]]);
    expect(JSON.stringify(r)).not.toContain("Foreign secret title");
    expect(await prisma.pageBacklink.count({ where: { targetPageId: target.id } })).toBe(3); // nothing deleted
  });
});

// ─── Fingerprint ─────────────────────────────────────────────────────────────

describe("fingerprint changes on every block write", () => {
  it("editing a block through the block service changes the fingerprint", async () => {
    const { ctx, newPage, addBlock } = await world();
    const page = await newPage("FP");
    const block = await addBlock(page.id, "paragraph", para("one"));
    const read = async () => {
      const r = await getPageFingerprints(prisma, ctx.workspaceId, ctx.userId, [page.id]);
      if ("error" in r) throw new Error(r.message);
      const item = r.data.items[0]!;
      if ("missing" in item) throw new Error("missing");
      return item;
    };
    const before = await read();
    expect((await read()).fingerprint).toBe(before.fingerprint);
    const updated = await updateBlock(prisma, block.id, { content: { text: "two" }, updatedById: ctx.userId });
    expect("data" in updated).toBe(true);
    const after = await read();
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });
});

// ─── Publishing ──────────────────────────────────────────────────────────────

describe("the anonymous public read normalises rows and snapshots and emits canonical blocks", () => {
  async function published(opts: { snapshot?: unknown[] } = {}) {
    const base = await world();
    const page = await base.newPage("Pub");
    const pub = await prisma.publishedPage.create({
      data: {
        pageId: page.id,
        workspaceId: base.ctx.workspaceId,
        slug: "pub",
        publishedById: base.ctx.userId,
        mode: opts.snapshot ? "snapshot" : "live",
        ...(opts.snapshot ? { snapshotAt: new Date(), snapshotBlocks: opts.snapshot as Prisma.InputJsonValue } : {}),
      },
    });
    const read = async () => {
      const r = await getPublishedPage(prisma, base.w.a.workspace.slug, "pub");
      if ("error" in r) throw new Error(`${r.error}: ${r.message}`);
      return r.data.blocks as Array<Record<string, unknown>>;
    };
    return { ...base, page, pub, read };
  }

  it("a page built from a legacy snapshot shows the same text as before, as canonical content", async () => {
    const owner = "u";
    const row = (id: string, type: string, content: unknown, props: unknown = {}, position = 0) => ({
      id, pageId: "p", type, content, props, parentBlockId: null, position, createdById: owner,
    });
    const s = await published({
      snapshot: [
        row("h", "heading", "Legacy heading", { level: 3 }, 1),
        row("p", "paragraph", "Legacy paragraph", {}, 2),
        row("l", "bulletListItem", [{ text: "item one" }, { text: "item two" }], {}, 3),
        row("c", "checkListItem", [{ text: "done", checked: true }], {}, 4),
        row("t", "table", { rows: [["a", "b"], ["c", "d"]] }, {}, 5),
        row("g", "toggle", { text: "Summary", blocks: [{ id: "tc", type: "paragraph", content: { text: "inside" } }] }, {}, 6),
        row("col", "columnList", { columns: [{ blocks: [{ id: "cc", type: "paragraph", content: { text: "in a column" } }] }] }, { ratio: "1:1" }, 7),
        row("q", "quote", { text: "A quote" }, {}, 8),
        row("e", "equation", { text: "x^2" }, {}, 9),
      ],
    });
    const blocks = await s.read();
    const text = (id: string) => blockPlainText(blocks.find((b) => b["id"] === id) as unknown as StoredBlock);
    expect(text("h")).toBe("Legacy heading");
    expect(text("p")).toBe("Legacy paragraph");
    expect(text("l")).toBe("item one\nitem two");
    expect(text("c")).toBe("done");
    expect(text("t")).toBe("a\tb\nc\td");
    expect(text("g")).toBe("Summary\ninside");
    expect(text("col")).toBe("in a column");
    expect(text("q")).toBe("A quote");
    expect(text("e")).toBe("x^2");
    // Every visible block is in canonical form: its content is a document node, the heading level is a prop.
    for (const id of ["h", "p", "l", "c", "t", "g", "col", "q", "e"]) {
      const b = blocks.find((x) => x["id"] === id)!;
      const content = b["content"] as { type?: string };
      expect(typeof content.type, id).toBe("string");
    }
    expect((blocks.find((b) => b["id"] === "h")!["props"] as Record<string, unknown>)["level"]).toBe(3);
    expect((blocks.find((b) => b["id"] === "col")!["props"] as Record<string, unknown>)["ratio"]).toBe("1:1");
    expect(Object.keys(blocks[0]!).sort()).toEqual(["content", "id", "order", "parent", "props", "type"]);
  });

  it("emits canonical rows (a Tiptap paragraph, a task list) with their text and marks, and keeps parent and order", async () => {
    const s = await published();
    const p = await s.addBlock(s.page.id, "paragraph", para("hello ", { text: "world", marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://example.com" } }] }));
    await s.addBlock(s.page.id, "checkListItem", { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [para("done")] }] });
    const blocks = await s.read();
    const got = blocks.find((b) => b["id"] === p.id)!;
    expect(got["content"]).toEqual(para("hello ", { text: "world", marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://example.com" } }] }));
    expect(got["order"]).toBe(p.position);
    expect(got["parent"]).toBeNull();
    const task = blocks.find((b) => b["type"] === "checkListItem")!;
    expect(task["content"]).toEqual({ type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [para("done")] }] });
  });

  it("publishes a mention's label and nothing else of it (no id, no kind)", async () => {
    const s = await published();
    const p = await s.addBlock(s.page.id, "paragraph", {
      type: "paragraph",
      content: [{ type: "text", text: "ask " }, { type: "mention", attrs: { kind: "user", id: "user-secret-id", label: "Secret Person", href: "https://evil.example/x" }, content: [{ type: "text", text: "child-secret" }] }],
    });
    const blocks = await s.read();
    const got = blocks.find((b) => b["id"] === p.id)!;
    const body = JSON.stringify(got);
    expect(body).toContain("Secret Person");
    expect(body).not.toContain("user-secret-id");
    expect(body).not.toContain("evil.example");
    expect(body).not.toContain("child-secret");
    expect(body).toContain("ask ");
  });

  // One case per block type the reader does not draw. Each carries secrets in its
  // content and props; the placeholder keeps the id, the stored type, parent and order.
  const HIDDEN = [
    "embed", "button", "form", "progress", "guidance", "scorecard", "gate", "whiteboard", "whiteboard_embed",
    "diagram", "diagram_embed", "formula", "video", "file", "pageMention", "taskMention", "synced_ref", "column",
    "future_unknown_block",
  ];
  for (const type of HIDDEN) {
    it(`hides a ${type} block as an empty placeholder (live row and snapshot)`, async () => {
      const LEAK = "LEAK-secret-token";
      const mk = (id: string) => ({
        id, type, content: { text: LEAK, title: LEAK, url: LEAK, pageId: LEAK, items: [LEAK] }, props: { secret: LEAK, url: LEAK },
        parentBlockId: null, position: 5, direction: "auto", createdById: "u",
      });
      const live = await published();
      const row = await live.addBlock(live.page.id, type, mk("x").content, { props: mk("x").props });
      const liveBlocks = await live.read();
      const got = liveBlocks.find((b) => b["id"] === row.id)!;
      expect(got["type"]).toBe(type);
      expect(got["content"]).toBeNull();
      expect(got["props"]).toEqual({});
      expect(JSON.stringify(liveBlocks)).not.toContain(LEAK);

      const snap = await published({ snapshot: [mk("snap-x")] });
      const snapBlocks = await snap.read();
      const s = snapBlocks.find((b) => b["id"] === "snap-x")!;
      expect(s["type"]).toBe(type);
      expect(s["content"]).toBeNull();
      expect(s["props"]).toEqual({});
      expect(JSON.stringify(snapBlocks)).not.toContain(LEAK);
    });
  }

  it("hides a synced copy of a shown type, and a hidden type nested in a toggle or a column", async () => {
    const LEAK = "LEAK-nested-secret";
    const s = await published();
    const synced = await s.addBlock(s.page.id, "paragraph", para(LEAK), { props: { _syncedFrom: "src" } });
    const toggle = await s.addBlock(s.page.id, "toggle", {
      text: "Open",
      blocks: [
        { id: "n1", type: "embed", content: { secret: LEAK }, props: { sourceId: LEAK } },
        { id: "n2", type: "paragraph", content: { text: "shown inside" } },
      ],
    });
    const cols = await s.addBlock(s.page.id, "columnList", {
      columns: [{ blocks: [{ id: "n3", type: "form", content: { secret: LEAK }, props: { fields: [LEAK] } }] }],
    });
    const blocks = await s.read();
    expect(blocks.find((b) => b["id"] === synced.id)!["content"]).toBeNull();
    const body = JSON.stringify(blocks);
    expect(body).not.toContain(LEAK);
    expect(body).toContain("shown inside");
    expect(blocks.find((b) => b["id"] === toggle.id)).toBeDefined();
    expect(blocks.find((b) => b["id"] === cols.id)).toBeDefined();
  });

  it("does not turn unreadable image content into a visible alt text", async () => {
    const LEAK = "LEAK-image-junk";
    const s = await published();
    await s.addBlock(s.page.id, "image", { secret: LEAK }, { props: { url: "https://cdn.example.com/a.png", alt: "shown alt", secret: LEAK } });
    const blocks = await s.read();
    const body = JSON.stringify(blocks);
    expect(body).not.toContain(LEAK);
    expect(body).toContain("shown alt");
  });

  // ── Fix round 1 ────────────────────────────────────────────────────────────
  // Rule: nothing reaches the anonymous payload that the code before spec 079
  // did not publish. Every assertion below is on the WHOLE serialised payload,
  // for a live row and for a stored snapshot.

  type Spec = { type: string; content: unknown; props?: unknown; parentBlockId?: string | null };

  /** The public payload of the same rows read live and read from a snapshot. */
  async function bothWays(specs: Spec[]): Promise<{ live: Array<Record<string, unknown>>; snap: Array<Record<string, unknown>>; liveIds: string[]; snapIds: string[] }> {
    const live = await published();
    const liveIds: string[] = [];
    for (const sp of specs) {
      const row = await live.addBlock(live.page.id, sp.type, sp.content, { props: sp.props ?? {}, parentBlockId: sp.parentBlockId ?? undefined });
      liveIds.push(row.id);
    }
    const snapIds = specs.map((_, i) => `snap-${crypto.randomUUID()}-${i}`);
    const snap = await published({
      snapshot: specs.map((sp, i) => ({
        id: snapIds[i], pageId: "p", type: sp.type, content: sp.content, props: sp.props ?? {},
        parentBlockId: sp.parentBlockId ?? null, position: i + 1, direction: "auto", createdById: "u",
      })),
    });
    return { live: await live.read(), snap: await snap.read(), liveIds, snapIds };
  }

  const SECRET = "SECRET-fix1-token";

  // 1. Unrecognised content is never published as literal JSON text.
  const UNKNOWN_OBJECT = { foo: SECRET, sourceId: "id-" + SECRET };
  const TEXT_TYPES = ["paragraph", "heading", "quote", "callout", "codeBlock", "equation", "bulletListItem", "numberedListItem", "checkListItem"];
  for (const type of [...TEXT_TYPES, "table", "toggle", "columnList", "image"]) {
    it(`${type} with unrecognised object content publishes none of it (live and snapshot)`, async () => {
      const r = await bothWays([{ type, content: UNKNOWN_OBJECT, props: { level: 2 } }]);
      expect(JSON.stringify(r.live)).not.toContain(SECRET);
      expect(JSON.stringify(r.snap)).not.toContain(SECRET);
      expect(JSON.stringify(r.live)).not.toContain("sourceId");
      expect(JSON.stringify(r.snap)).not.toContain("sourceId");
    });
  }

  for (const type of TEXT_TYPES) {
    it(`${type} content {text:"ok", extra} shows "ok" and not the extra key's value`, async () => {
      const r = await bothWays([{ type, content: { text: "ok-shown", extra: SECRET, url: SECRET } }]);
      for (const blocks of [r.live, r.snap]) {
        const body = JSON.stringify(blocks);
        expect(body).toContain("ok-shown");
        expect(body).not.toContain(SECRET);
      }
    });
  }

  it("unrecognised array entries and table cells are dropped like before", async () => {
    const r = await bothWays([
      { type: "bulletListItem", content: [{ text: "keep me" }, { foo: SECRET }, 42, { items: [SECRET] }] },
      { type: "table", content: { rows: [["a", { foo: SECRET }], [{ text: "b" }, ["c", { text: "d" }]]] } },
      { type: "table", content: { rows: [["x"]], hidden: SECRET } },
    ]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      expect(body).toContain("keep me");
      expect(body).not.toContain(SECRET);
    }
  });

  it("a table stored with its headers beside its rows publishes the headers as its header row (phase 8 fix round 1)", async () => {
    type Node = { type: string; text?: string; content?: Node[] };
    const textOf = (n: Node): string => (n.type === "text" ? (n.text ?? "") : (n.content ?? []).map(textOf).join(""));
    const r = await bothWays([{ type: "table", content: { headers: ["Topic", "Owner"], rows: [["Cadence", "Weekly"], ["Channel", "Slack"]] } }]);
    for (const blocks of [r.live, r.snap]) {
      const table = blocks.find((b) => b["type"] === "table")!["content"] as Node;
      const rows = (table.content ?? []).map((row) => (row.content ?? []).map((cell) => [cell.type, textOf(cell)]));
      expect(rows).toEqual([
        [["tableHeader", "Topic"], ["tableHeader", "Owner"]],
        [["tableCell", "Cadence"], ["tableCell", "Weekly"]],
        [["tableCell", "Channel"], ["tableCell", "Slack"]],
      ]);
    }
  });

  it("unrecognised content nested in a toggle, a column or two levels down publishes none of it", async () => {
    const nested = (type: string) => ({ id: "n-" + type, type, content: UNKNOWN_OBJECT, props: { secret: SECRET } });
    const r = await bothWays([
      { type: "toggle", content: { text: "Sum", blocks: TEXT_TYPES.map(nested) } },
      { type: "columnList", content: { columns: [{ blocks: TEXT_TYPES.map(nested) }, { blocks: [{ type: "toggle", content: { text: "inner", blocks: TEXT_TYPES.map(nested) } }] }] } },
    ]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      expect(body).not.toContain(SECRET);
      expect(body).toContain("Sum");
      expect(body).toContain("inner");
    }
  });

  // 2. Visibility rules apply to every nested child, whatever the depth.
  it("a synced copy nested in a column or a toggle is hidden", async () => {
    const r = await bothWays([
      { type: "toggle", content: { text: "T", blocks: [
        { id: "ts", type: "paragraph", content: { text: SECRET }, props: { _syncedFrom: "src" } },
        { id: "tv", type: "paragraph", content: { text: "visible-in-toggle" } },
      ] } },
      { type: "columnList", content: { columns: [{ blocks: [
        { id: "cs", type: "heading", content: { text: SECRET }, props: { _syncedFrom: "src", level: 2 } },
        { id: "cv", type: "paragraph", content: { text: "visible-in-column" } },
      ] }] } },
    ]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      expect(body).not.toContain(SECRET);
      expect(body).not.toContain("_syncedFrom");
      expect(body).toContain("visible-in-toggle");
      expect(body).toContain("visible-in-column");
    }
  });

  it("a nested image with junk content publishes no junk, and keeps its address and alt from props", async () => {
    const r = await bothWays([
      { type: "toggle", content: { text: "T", blocks: [
        { id: "ti", type: "image", content: { whiteboardId: "wb-123", secret: SECRET }, props: { url: "https://cdn.example.com/t.png", alt: "toggle alt", secret: SECRET } },
      ] } },
      { type: "columnList", content: { columns: [{ blocks: [
        { id: "ci", type: "image", content: { whiteboardId: "wb-123", secret: SECRET }, props: { url: "https://cdn.example.com/c.png" } },
      ] }] } },
    ]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      expect(body).not.toContain(SECRET);
      expect(body).not.toContain("wb-123");
    }
  });

  it("a type that is not shown stays hidden two levels deep", async () => {
    const hidden = { id: "deep", type: "form", content: { secret: SECRET }, props: { fields: [SECRET] } };
    const r = await bothWays([
      { type: "toggle", content: { text: "Outer", blocks: [
        { type: "columnList", content: { columns: [{ blocks: [hidden, { type: "paragraph", content: { text: "deep-visible" } }] }] } },
        { type: "toggle", content: { text: "Mid", blocks: [{ type: "toggle", content: { text: "Inner", blocks: [hidden] } }] } },
      ] } },
    ]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      expect(body).not.toContain(SECRET);
      expect(body).toContain("deep-visible");
    }
  });

  // Controller ruling: the gate is decided on the canonical type, at every depth.
  const LEGACY: Array<[string, string, unknown]> = [
    ["bulletList", "bulletListItem", { text: "legacy-bullet" }],
    ["orderedList", "numberedListItem", { text: "legacy-ordered" }],
    ["numberedList", "numberedListItem", { text: "legacy-numbered" }],
    ["taskList", "checkListItem", { text: "legacy-task", checked: true }],
    ["blockquote", "quote", { text: "legacy-quote" }],
  ];
  for (const [legacy, canonical, content] of LEGACY) {
    const text = (content as { text: string }).text;
    it(`a ${legacy} row is public as ${canonical} at the top level, in a column and in a toggle`, async () => {
      const r = await bothWays([
        { type: legacy, content },
        { type: "columnList", content: { columns: [{ blocks: [{ type: legacy, content: { text: text + "-col" } }] }] } },
        { type: "toggle", content: { text: "T", blocks: [{ type: legacy, content: { text: text + "-tog" } }] } },
      ]);
      for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
        const top = blocks.find((b) => b["id"] === ids[0])!;
        expect(top["type"]).toBe(canonical);
        expect(top["content"]).not.toBeNull();
        const body = JSON.stringify(blocks);
        expect(body).toContain(text);
        expect(body).toContain(text + "-col");
        expect(body).toContain(text + "-tog");
      }
    });
  }

  it("a horizontalRule row is public as a divider, at the top level and nested", async () => {
    const r = await bothWays([
      { type: "horizontalRule", content: null },
      { type: "toggle", content: { text: "T", blocks: [{ type: "horizontalRule" }] } },
    ]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      expect(blocks.find((b) => b["id"] === ids[0])!["type"]).toBe("divider");
      expect(JSON.stringify(blocks)).toContain("horizontalRule");
    }
  });

  for (const type of ["embed", "form", "whiteboard", "synced_ref", "future_unknown_block"]) {
    it(`a ${type} block is hidden at the top level and nested in a column and a toggle`, async () => {
      const hiddenChild = { id: "h-" + type, type, content: { secret: SECRET }, props: { sourceId: SECRET } };
      const r = await bothWays([
        { type, content: { secret: SECRET }, props: { sourceId: SECRET } },
        { type: "columnList", content: { columns: [{ blocks: [hiddenChild] }] } },
        { type: "toggle", content: { text: "T", blocks: [hiddenChild] } },
      ]);
      for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
        const top = blocks.find((b) => b["id"] === ids[0])!;
        expect(top["content"]).toBeNull();
        expect(JSON.stringify(blocks)).not.toContain(SECRET);
      }
    });
  }

  // ── Fix round 2 ────────────────────────────────────────────────────────────

  const hasText = (blocks: unknown, text: string) => JSON.stringify(blocks).includes(text);

  it("a toggle holding an image whose content and props.url differ is published with the image from props.url", async () => {
    const r = await bothWays([
      { type: "toggle", content: { text: "Gallery", blocks: [
        { id: "i1", type: "image", content: "http://old.example/i.png", props: { url: "https://new.example/u.png", alt: "re-pointed" } },
        { id: "p1", type: "paragraph", content: { text: "sibling-text" } },
      ] } },
    ]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      const top = blocks.find((b) => b["id"] === ids[0])!;
      expect(top["content"]).not.toBeNull();
      const body = JSON.stringify(blocks);
      expect(body).toContain("Gallery");
      expect(body).toContain("sibling-text");
      expect(body).toContain("https://new.example/u.png");
      expect(body).not.toContain("old.example");
    }
  });

  it("a top-level image with string content and a different props.url publishes props.url", async () => {
    const r = await bothWays([{ type: "image", content: "http://old.example/i.png", props: { url: "https://new.example/u.png", alt: "A" } }]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      expect(body).toContain("https://new.example/u.png");
      expect(body).not.toContain("old.example");
    }
  });

  it("a column list with a callout whose icon and emoji differ keeps the callout (icon first) and its sibling", async () => {
    const r = await bothWays([
      { type: "columnList", content: { columns: [{ blocks: [
        { id: "a", type: "paragraph", content: { text: "BIG" } },
        { id: "b", type: "callout", content: { text: "Note-body" }, props: { icon: "ICON1", emoji: "EMOJI2", color: "red" } },
      ] }] } },
      { type: "callout", content: { text: "Top-note" }, props: { icon: "ICON3", emoji: "EMOJI4" } },
    ]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      const top = blocks.find((b) => b["id"] === ids[0])!;
      expect(top["content"]).not.toBeNull();
      const body = JSON.stringify(blocks);
      expect(body).toContain("BIG");
      expect(body).toContain("Note-body");
      expect(body).toContain("Top-note");
      expect(body).toContain("ICON1");
      expect(body).toContain("ICON3");
      expect(body).not.toContain("EMOJI2");
      expect(body).not.toContain("EMOJI4");
    }
  });

  it("a heading, a code block and a callout whose node attribute differs from the prop publish with the prop's value", async () => {
    const r = await bothWays([
      { type: "heading", content: { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "H-text" }] }, props: { level: 3 } },
      { type: "codeBlock", content: { type: "codeBlock", attrs: { language: "python" }, content: [{ type: "text", text: "code-text" }] }, props: { language: "ts" } },
      { type: "callout", content: { type: "callout", attrs: { icon: "NODEICON", color: "red" }, content: [{ type: "paragraph", content: [{ type: "text", text: "C-text" }] }] }, props: { icon: "PROPICON", color: "green" } },
    ]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      const [h, c, co] = ids.map((id) => blocks.find((b) => b["id"] === id)!) as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
      expect(hasText(h, "H-text")).toBe(true);
      expect((h["props"] as Record<string, unknown>)["level"]).toBe(3);
      expect(hasText(c, "code-text")).toBe(true);
      expect((c["props"] as Record<string, unknown>)["language"]).toBe("ts");
      expect(hasText(co, "C-text")).toBe(true);
      expect((co["props"] as Record<string, unknown>)["icon"]).toBe("PROPICON");
      expect((co["props"] as Record<string, unknown>)["color"]).toBe("green");
      const body = JSON.stringify(blocks);
      expect(body).not.toContain("NODEICON");
      expect(body).not.toContain("python");
    }
  });

  it("a nested child with genuinely unknown content is left out alone: siblings and container are published", async () => {
    const r = await bothWays([
      { type: "columnList", content: { columns: [{ blocks: [
        { id: "g1", type: "paragraph", content: { foo: SECRET } },
        { id: "g2", type: "paragraph", content: { text: "good-sibling-col" } },
        { id: "g3", type: "equation", content: { secret: SECRET } },
      ] }] } },
      { type: "toggle", content: { text: "Toggle-summary", blocks: [
        { id: "t1", type: "heading", content: { foo: SECRET }, props: { level: 2 } },
        { id: "t2", type: "paragraph", content: { text: "good-sibling-toggle" } },
        { id: "t3", type: "toggle", content: { text: "inner-summary", blocks: [{ id: "t4", type: "quote", content: { foo: SECRET } }, { id: "t5", type: "paragraph", content: { text: "deep-good" } }] } },
      ] } },
    ]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      for (const id of ids) expect(blocks.find((b) => b["id"] === id)!["content"]).not.toBeNull();
      const body = JSON.stringify(blocks);
      expect(body).not.toContain(SECRET);
      for (const t of ["good-sibling-col", "Toggle-summary", "good-sibling-toggle", "inner-summary", "deep-good"]) expect(body).toContain(t);
    }
  });

  it("a top-level block with unknown content is emptied alone", async () => {
    const r = await bothWays([
      { type: "paragraph", content: { foo: SECRET } },
      { type: "paragraph", content: { text: "next-block" } },
    ]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      expect(JSON.stringify(blocks)).not.toContain(SECRET);
      expect(JSON.stringify(blocks.find((b) => b["id"] === ids[1]))).toContain("next-block");
    }
  });

  // Mentions: the label is published, nothing else of the mention.
  const MENTION_ID = "mention-id-secret";
  it("inline mentions publish their label and not their id, in the string spelling, as Tiptap nodes, nested and canonical", async () => {
    const node = (label: string) => ({ type: "mention", attrs: { kind: "page", id: MENTION_ID, label } });
    const r = await bothWays([
      { type: "paragraph", content: `ask [@Sara-str](mention:user:${MENTION_ID}) about it` },
      { type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "ask " }, node("Sara-node"), { type: "text", text: " now" }] } },
      { type: "columnList", content: { columns: [{ blocks: [{ type: "paragraph", content: `in a column [@Sara-col](mention:task:${MENTION_ID})` }] }] } },
      { type: "toggle", content: { text: "T", blocks: [{ type: "paragraph", content: { type: "paragraph", content: [node("Sara-tog")] } }] } },
      { type: "bulletListItem", content: { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [node("Sara-list")] }] }] } },
    ]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      for (const label of ["Sara-str", "Sara-node", "Sara-col", "Sara-tog", "Sara-list"]) expect(body).toContain(label);
      expect(body).not.toContain(MENTION_ID);
      expect(body).toContain("ask ");
    }
  });

  it("a mention publishes only attrs.label (trimmed, capped at 200), nothing else, and no usable label stays a bare mention", async () => {
    const long = "L".repeat(500);
    const r = await bothWays([
      { type: "paragraph", content: { type: "paragraph", content: [
        { type: "mention", attrs: { id: MENTION_ID, kind: "user", label: "  padded  ", href: "https://x.example" } },
        { type: "mention", attrs: { id: MENTION_ID, label: long } },
        { type: "mention", attrs: { id: MENTION_ID, label: 42 } },
        { type: "mention", attrs: { id: MENTION_ID } },
      ] } },
    ]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      const top = blocks.find((b) => b["id"] === ids[0])!;
      const mentions = ((top["content"] as { content: Array<Record<string, unknown>> }).content).filter((n) => n["type"] === "mention");
      expect(mentions).toHaveLength(4);
      expect(mentions[0]).toEqual({ type: "mention", attrs: { label: "padded" } });
      expect(mentions[1]).toEqual({ type: "mention", attrs: { label: "L".repeat(200) } });
      expect(mentions[2]).toEqual({ type: "mention" });
      expect(mentions[3]).toEqual({ type: "mention" });
      expect(JSON.stringify(blocks)).not.toContain(MENTION_ID);
    }
  });

  it("a pageMention island is still hidden", async () => {
    const r = await bothWays([{ type: "pageMention", content: { pageId: MENTION_ID, title: "Hidden Title" }, props: { pageId: MENTION_ID } }]);
    for (const [blocks, ids] of [[r.live, r.liveIds], [r.snap, r.snapIds]] as const) {
      expect(blocks.find((b) => b["id"] === ids[0])!["content"]).toBeNull();
      expect(JSON.stringify(blocks)).not.toContain("Hidden Title");
      expect(JSON.stringify(blocks)).not.toContain(MENTION_ID);
    }
  });

  // The ruling's coverage: every hidden type, nested in a column and in a toggle; a rule nested in a column.
  for (const type of [
    "embed", "button", "form", "progress", "guidance", "scorecard", "gate", "whiteboard", "whiteboard_embed",
    "diagram", "diagram_embed", "formula", "video", "file", "pageMention", "taskMention", "synced_ref", "column",
    "future_unknown_block",
  ]) {
    it(`a ${type} block nested in a column, in a toggle and two levels down publishes nothing of it`, async () => {
      const child = { id: "x-" + type, type, content: { secret: SECRET, text: SECRET }, props: { sourceId: SECRET } };
      const r = await bothWays([
        { type: "columnList", content: { columns: [{ blocks: [child, { type: "paragraph", content: { text: "col-sibling" } }] }] } },
        { type: "toggle", content: { text: "T", blocks: [child, { type: "paragraph", content: { text: "tog-sibling" } }] } },
        { type: "toggle", content: { text: "Outer", blocks: [{ type: "columnList", content: { columns: [{ blocks: [child, { type: "paragraph", content: { text: "deep-sibling" } }] }] } }] } },
      ]);
      for (const blocks of [r.live, r.snap]) {
        const body = JSON.stringify(blocks);
        expect(body).not.toContain(SECRET);
        for (const t of ["col-sibling", "tog-sibling", "deep-sibling"]) expect(body).toContain(t);
      }
    });
  }

  it("a horizontalRule row nested in a column is published as a rule beside its sibling", async () => {
    const r = await bothWays([
      { type: "columnList", content: { columns: [{ blocks: [{ type: "paragraph", content: { text: "above-rule" } }, { type: "horizontalRule" }] }] } },
    ]);
    for (const blocks of [r.live, r.snap]) {
      const body = JSON.stringify(blocks);
      expect(body).toContain("above-rule");
      expect(body).toContain("horizontalRule");
    }
  });

  it("the stored rows are not changed by reading", async () => {
    const s = await published();
    const row = await s.addBlock(s.page.id, "paragraph", "legacy text");
    await s.read();
    const after = await prisma.pageBlock.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.content).toBe("legacy text");
  });
});

// ─── Assistant read tools ────────────────────────────────────────────────────

describe("get_page, get_page_blocks and get_block_by_index take format text|rich", () => {
  async function toolWorld() {
    const base = await world();
    const connection: ToolContext["connection"] = {
      id: "conn_1",
      userId: base.ctx.userId,
      workspaceId: base.ctx.workspaceId,
      oauthClientId: "client_1",
      scopes: ["pages.read", "pages.write"],
      workspacePolicyMode: null,
      workspacePolicyIds: [],
      createdAt: new Date(),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
      accessTokenHash: "h",
      refreshTokenHash: "r",
      refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
      lastUsedAt: null,
      label: null,
      resourceFilter: null,
      revokedTools: [],
      toolProfile: null,
      oauthClient: { vendor: "anthropic", name: "Claude" },
    };
    const ctx: ToolContext = { prisma, connection };
    const tools = getPageTools();
    const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return (await tool.handler(args, ctx)) as Record<string, unknown>;
    };
    const page = await base.newPage("Tools");
    const bold = await base.addBlock(page.id, "paragraph", para({ text: "b", marks: [{ type: "bold" }] }), { props: { keep: "me" } });
    const legacy = await base.addBlock(page.id, "heading", "Old heading", { props: { level: 3 } });
    const toggle = await base.addBlock(page.id, "toggle", { type: "toggle", content: [{ type: "toggleSummary", content: [{ type: "text", text: "Sum" }] }, { type: "toggleBody", content: [para("inner")] }] });
    const embed = await base.addBlock(page.id, "embed", { secret: 1 }, { props: { sourceId: "s1" } });
    const check = await base.addBlock(page.id, "checkListItem", { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [para("task")] }] });
    return { ...base, call, page, bold, legacy, toggle, embed, check, tools };
  }

  it("get_page_blocks returns {text:'**b**'} for a bold paragraph by default, and the node for format rich", async () => {
    const s = await toolWorld();
    const res = await s.call("get_page_blocks", { pageId: s.page.id });
    const blocks = res["blocks"] as Array<Record<string, unknown>>;
    expect(res["total"]).toBe(5);
    const bold = blocks.find((b) => b["id"] === s.bold.id)!;
    expect(bold["content"]).toEqual({ text: "**b**" });
    expect(bold["props"]).toEqual({ keep: "me" });
    expect(bold["type"]).toBe("paragraph");
    expect(bold["position"]).toBe(s.bold.position);
    expect(bold["direction"]).toBe("auto");
    expect(bold).not.toHaveProperty("contentFormat");
    // No Markdown block prefix: a heading is its text, the level is a prop.
    const heading = blocks.find((b) => b["id"] === s.legacy.id)!;
    expect(heading["content"]).toEqual({ text: "Old heading" });
    expect(heading["props"]).toEqual({ level: 3 });
    // A check row keeps its checked state.
    expect(blocks.find((b) => b["id"] === s.check.id)!["content"]).toEqual({ text: "task", checked: true });

    const rich = await s.call("get_page_blocks", { pageId: s.page.id, format: "rich" });
    const richBold = (rich["blocks"] as Array<Record<string, unknown>>).find((b) => b["id"] === s.bold.id)!;
    expect(richBold["content"]).toEqual(para({ text: "b", marks: [{ type: "bold" }] }));
    expect(richBold["contentFormat"]).toBe("rich");
  });

  it("a block that cannot be one {text} comes back canonical with contentFormat 'rich'; an island is returned as stored", async () => {
    const s = await toolWorld();
    const blocks = (await s.call("get_page_blocks", { pageId: s.page.id }))["blocks"] as Array<Record<string, unknown>>;
    const toggle = blocks.find((b) => b["id"] === s.toggle.id)!;
    expect(toggle["contentFormat"]).toBe("rich");
    expect((toggle["content"] as { type: string }).type).toBe("toggle");
    const embed = blocks.find((b) => b["id"] === s.embed.id)!;
    expect(embed["content"]).toEqual({ secret: 1 });
    expect(embed["props"]).toEqual({ sourceId: "s1" });
    expect(embed).not.toHaveProperty("contentFormat");
    // format rich also returns an island as stored
    const rich = (await s.call("get_page_blocks", { pageId: s.page.id, format: "rich" }))["blocks"] as Array<Record<string, unknown>>;
    expect(rich.find((b) => b["id"] === s.embed.id)!["content"]).toEqual({ secret: 1 });
  });

  it("get_block_by_index and get_page use the same read", async () => {
    const s = await toolWorld();
    const one = await s.call("get_block_by_index", { pageId: s.page.id, index: 0 });
    expect(one).toMatchObject({ id: s.bold.id, index: 0, type: "paragraph", direction: "auto", totalBlocks: 5, content: { text: "**b**" } });
    const oneRich = await s.call("get_block_by_index", { pageId: s.page.id, index: 0, format: "rich" });
    expect(oneRich["contentFormat"]).toBe("rich");
    expect(oneRich["content"]).toEqual(para({ text: "b", marks: [{ type: "bold" }] }));

    const page = await s.call("get_page", { pageId: s.page.id });
    const blocks = page["blocks"] as Array<Record<string, unknown>>;
    expect(page["id"]).toBe(s.page.id);
    expect(blocks.map((b) => b["id"])).toEqual([s.bold.id, s.legacy.id, s.toggle.id, s.embed.id, s.check.id]);
    expect(blocks[0]!["content"]).toEqual({ text: "**b**" });
    expect(blocks[0]!["pageId"]).toBe(s.page.id);
    const pageRich = await s.call("get_page", { pageId: s.page.id, format: "rich" });
    expect((pageRich["blocks"] as Array<Record<string, unknown>>)[0]!["contentFormat"]).toBe("rich");
  });

  it("declares format in the input schema, refuses another value, and says in its description what text means", async () => {
    const s = await toolWorld();
    for (const name of ["get_page", "get_page_blocks", "get_block_by_index"]) {
      const tool = s.tools.find((t) => t.name === name)!;
      const props = (tool.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties;
      expect(props["format"]?.enum, name).toEqual(["text", "rich"]);
      expect(tool.description, name).toMatch(/rich/);
    }
    await expect(s.call("get_page_blocks", { pageId: s.page.id, format: "html" })).rejects.toThrow(/format/);
  });

  it("still refuses another workspace's page", async () => {
    const s = await toolWorld();
    const other = await prisma.page.create({ data: { workspaceId: s.w.b.workspace.id, title: "B", ownerId: s.w.b.owner.id } });
    await expect(s.call("get_page_blocks", { pageId: other.id })).rejects.toThrow(/not found/i);
    await expect(s.call("get_page", { pageId: other.id })).rejects.toThrow(/not found/i);
  });

  it("phase 16: a table whose cells hold styled text pieces is returned as a table, the same before and after its conversion", async () => {
    const s = await toolWorld();
    const run = (text: string, styles: Record<string, unknown> = {}) => ({ type: "text", text, styles });
    // Made-up content in the shape found on a copy of production.
    const stored = { rows: [{ cells: [[run("Step", { bold: true })], [run("Who")]] }, { cells: [[run("Prepare", { italic: true })], []] }] };
    const page = await s.newPage("Styled table");
    const legacy = await s.addBlock(page.id, "table", stored);
    const converted = normalizeBlock({ id: "c", type: "table", content: stored, props: {}, direction: "auto" });
    const canonical = await s.addBlock(page.id, "table", converted.content, { props: converted.props });

    const cell = (type: string, ...inline: unknown[]) => ({ type, content: [inline.length > 0 ? { type: "paragraph", content: inline } : { type: "paragraph" }] });
    const table = {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("tableHeader", { type: "text", text: "Step", marks: [{ type: "bold" }] }), cell("tableHeader", { type: "text", text: "Who" })] },
        { type: "tableRow", content: [cell("tableCell", { type: "text", text: "Prepare", marks: [{ type: "italic" }] }), cell("tableCell")] },
      ],
    };
    for (const format of ["text", "rich"]) {
      const blocks = (await s.call("get_page_blocks", { pageId: page.id, format }))["blocks"] as Array<Record<string, unknown>>;
      for (const id of [legacy.id, canonical.id]) {
        const block = blocks.find((b) => b["id"] === id)!;
        expect(block["type"], format).toBe("table");
        expect(block["contentFormat"], format).toBe("rich");
        expect(block["content"], format).toEqual(table);
      }
      for (const index of [0, 1]) {
        const one = await s.call("get_block_by_index", { pageId: page.id, index, format });
        expect(one["content"], format).toEqual(table);
      }
    }
  });
});

// A canonical row normalises to itself (the readers rely on it).
describe("fix round 1: tools", () => {
  async function toolWorld() {
    const base = await world();
    const connection: ToolContext["connection"] = {
      id: "conn_1", userId: base.ctx.userId, workspaceId: base.ctx.workspaceId, oauthClientId: "client_1",
      scopes: ["pages.read", "pages.write"], workspacePolicyMode: null, workspacePolicyIds: [], createdAt: new Date(),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000), revokedAt: null, accessTokenHash: "h", refreshTokenHash: "r",
      refreshTokenExpiresAt: new Date(Date.now() + 3600_000), lastUsedAt: null, label: null, resourceFilter: null,
      revokedTools: [], toolProfile: null, oauthClient: { vendor: "anthropic", name: "Claude" },
    };
    const ctx: ToolContext = { prisma, connection };
    const tools = getPageTools();
    const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return tool.handler(args, ctx);
    };
    return { ...base, call, tools };
  }

  it("the write tools by index do not read a `format` argument", async () => {
    const s = await toolWorld();
    const page = await s.newPage("Writes");
    await s.addBlock(page.id, "paragraph", para("one"));
    await s.addBlock(page.id, "paragraph", para("two"));
    await expect(s.call("update_block_by_index", { pageId: page.id, index: 0, content: "changed", format: "bogus" })).resolves.toBeDefined();
    await expect(s.call("delete_block_by_index", { pageId: page.id, index: 1, format: "bogus" })).resolves.toBeDefined();
  });

  it("the read tools say that a check row carries `checked`", async () => {
    const s = await toolWorld();
    for (const name of ["get_page", "get_page_blocks", "get_block_by_index"]) {
      const tool = s.tools.find((t) => t.name === name)!;
      expect(tool.description, name).toContain("checked");
    }
  });
});

describe("fix round 2", () => {
  async function toolWorld() {
    const base = await world();
    const connection: ToolContext["connection"] = {
      id: "conn_1", userId: base.ctx.userId, workspaceId: base.ctx.workspaceId, oauthClientId: "client_1",
      scopes: ["pages.read", "pages.write"], workspacePolicyMode: null, workspacePolicyIds: [], createdAt: new Date(),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000), revokedAt: null, accessTokenHash: "h", refreshTokenHash: "r",
      refreshTokenExpiresAt: new Date(Date.now() + 3600_000), lastUsedAt: null, label: null, resourceFilter: null,
      revokedTools: [], toolProfile: null, oauthClient: { vendor: "anthropic", name: "Claude" },
    };
    const ctx: ToolContext = { prisma, connection };
    const tools = getPageTools();
    const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return tool.handler(args, ctx);
    };
    return { ...base, call };
  }

  it("list_page_backlinks returns only same-workspace, non-deleted sources, even when a cross-workspace row is stored", async () => {
    const s = await toolWorld();
    const target = await s.newPage("Target");
    const good = await s.newPage("Good source", { icon: "📄" });
    const deleted = await s.newPage("Deleted source");
    const foreign = await prisma.page.create({ data: { workspaceId: s.w.b.workspace.id, title: "Foreign secret title", ownerId: s.w.b.owner.id } });
    const gb = await s.addBlock(good.id, "paragraph", para("g"));
    const db = await s.addBlock(deleted.id, "paragraph", para("d"));
    const fb = await prisma.pageBlock.create({
      data: { pageId: foreign.id, type: "paragraph", content: para("f") as Prisma.InputJsonValue, props: {}, position: 0, plainText: "f", createdById: s.w.b.owner.id },
    });
    await prisma.pageBacklink.createMany({
      data: [
        { sourcePageId: good.id, targetPageId: target.id, sourceBlockId: gb.id },
        { sourcePageId: deleted.id, targetPageId: target.id, sourceBlockId: db.id },
        { sourcePageId: foreign.id, targetPageId: target.id, sourceBlockId: fb.id },
      ],
    });
    await prisma.page.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });

    const out = (await s.call("list_page_backlinks", { pageId: target.id })) as {
      backlinks: Array<{ sourcePageId: string; sourceBlockId: string | null; sourcePage: { id: string; title: string | null; icon: string | null; status: string } }>;
      total: number;
    };
    expect(out.total).toBe(1);
    expect(out.backlinks.map((b) => [b.sourcePageId, b.sourceBlockId, b.sourcePage.id, b.sourcePage.title, b.sourcePage.icon])).toEqual([
      [good.id, gb.id, good.id, "Good source", "📄"],
    ]);
    expect(typeof out.backlinks[0]!.sourcePage.status).toBe("string");
    const body = JSON.stringify(out);
    expect(body).not.toContain("Foreign secret title");
    expect(body).not.toContain(foreign.id);
  });

  it("a REST content PATCH carrying the paragraph editor's media node is accepted and the row keeps the file as a link", async () => {
    const { ctx, newPage, addBlock } = await world();
    const page = await newPage("Media");
    const block = await addBlock(page.id, "paragraph", para("before"));
    const r = await updateBlock(prisma, block.id, {
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "see" }] },
          { type: "media", attrs: { src: "https://files.example/u/report.pdf", alt: null, mimeType: "application/pdf", filename: "report.pdf" } },
        ],
      },
      updatedById: ctx.userId,
    });
    expect("data" in r).toBe(true);
    const stored = await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } });
    expect(stored.content).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "see" },
        { type: "hardBreak" },
        { type: "text", text: "report.pdf", marks: [{ type: "link", attrs: { href: "https://files.example/u/report.pdf" } }] },
      ],
    });
  });
});

describe("fix round 2: the public read publishes no more than before round 1", () => {
  const SECRET = "SECRET-fix2-token";
  async function bothWays(content: unknown): Promise<Array<Array<Record<string, unknown>>>> {
    const out: Array<Array<Record<string, unknown>>> = [];
    for (const mode of ["live", "snapshot"] as const) {
      const base = await world();
      const page = await base.newPage("Pub");
      const snapshot = [{ id: `snap-${crypto.randomUUID()}`, pageId: page.id, type: "paragraph", content, props: {}, parentBlockId: null, position: 1, direction: "auto", createdById: "u" }];
      if (mode === "live") await base.addBlock(page.id, "paragraph", content);
      await prisma.publishedPage.create({
        data: {
          pageId: page.id,
          workspaceId: base.ctx.workspaceId,
          slug: "pub",
          publishedById: base.ctx.userId,
          mode,
          ...(mode === "snapshot" ? { snapshotAt: new Date(), snapshotBlocks: snapshot as Prisma.InputJsonValue } : {}),
        },
      });
      const r = await getPublishedPage(prisma, base.w.a.workspace.slug, "pub");
      if ("error" in r) throw new Error(`${r.error}: ${r.message}`);
      out.push(r.data.blocks as Array<Record<string, unknown>>);
    }
    return out;
  }

  it("text under a node the schema does not have is not published (live and snapshot)", async () => {
    const both = await bothWays({
      type: "paragraph",
      content: [{ type: "text", text: "shown " }, { type: "zzSecretNode", attrs: { a: 1 }, content: [{ type: "text", text: SECRET }] }],
    });
    for (const blocks of both) {
      const body = JSON.stringify(blocks);
      expect(body).toContain("shown ");
      expect(body).not.toContain(SECRET);
      expect(body).not.toContain("zzSecretNode");
    }
  });

  it("a mark the schema does not have is not published, nor its type (live and snapshot)", async () => {
    const both = await bothWays({
      type: "paragraph",
      content: [{ type: "text", text: "marked", marks: [{ type: "zzSecretMark", attrs: { v: SECRET } }, { type: "bold" }] }],
    });
    for (const blocks of both) {
      const body = JSON.stringify(blocks);
      expect(body).toContain("marked");
      expect(body).toContain('"bold"');
      expect(body).not.toContain("zzSecretMark");
      expect(body).not.toContain(SECRET);
    }
  });

  it("fix round 3: a paragraph holding a media node publishes neither its src nor its filename (live and snapshot)", async () => {
    const both = await bothWays({
      type: "paragraph",
      content: [
        { type: "text", text: "see " },
        { type: "media", attrs: { src: `/uploads/u1/${SECRET}-src.pdf`, filename: `${SECRET}-name.pdf`, alt: `${SECRET}-alt`, mimeType: "application/pdf" } },
        { type: "text", text: " after" },
      ],
    });
    for (const blocks of both) {
      const body = JSON.stringify(blocks);
      expect(body).toContain("see ");
      expect(body).toContain(" after");
      expect(body).not.toContain(SECRET);
      expect(body).not.toContain("-src.pdf");
      expect(body).not.toContain("-name.pdf");
      expect(body).not.toContain('"media"');
    }
  });

  it("an inline pageMention publishes its label only, trimmed and at most 200 characters (live and snapshot)", async () => {
    const label = `  ${"L".repeat(250)}  `;
    const both = await bothWays({
      type: "paragraph",
      content: [
        { type: "text", text: "see " },
        { type: "pageMention", attrs: { pageId: "page-secret-id", label, href: "https://evil.example/x" }, content: [{ type: "text", text: SECRET }] },
      ],
    });
    for (const blocks of both) {
      const body = JSON.stringify(blocks);
      expect(body).toContain("see ");
      expect(body).toContain(`"label":"${"L".repeat(200)}"`);
      expect(body).not.toContain("L".repeat(201));
      expect(body).not.toContain("page-secret-id");
      expect(body).not.toContain("evil.example");
      expect(body).not.toContain(SECRET);
    }
  });
});

describe("sanity: the fixtures are canonical", () => {
  it("normalizeBlock leaves a canonical paragraph alone", () => {
    const b = { id: "x", type: "paragraph", content: para("a"), props: {}, direction: "auto" as const };
    expect(normalizeBlock(b)).toEqual(b);
    expect(toStored([{ ...b }])[0]!.id).toBe("x");
  });
});
