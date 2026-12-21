/**
 * Spec 079, T076 C1: one large block body must not stall the API. Reading content in an interpreted form
 * (`{rows}`, Markdown `{text}`) is synchronous and cost about 2 s per MB: a 4.7 MB table answered 500 after 38 s and
 * the process served nobody meanwhile. The per-block routes take at most 1 MiB; a caller's content in an interpreted
 * form above 256 KB is refused unread on every route; content in the document form (what the editor sends) is read.
 *
 * The app is built with the production body limit (5 MiB). Time bounds are generous (the VPS is shared): unbounded,
 * each refused case below takes several seconds.
 */
import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";
import { seedTwoWorkspaces } from "./authz-harness.js";

async function setup() {
  const w = await seedTwoWorkspaces();
  const page = await prisma.page.create({ data: { workspaceId: w.a.workspace.id, title: "P", ownerId: w.a.owner.id } });
  const app = Fastify({ bodyLimit: 5 * 1024 * 1024 });
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: w.a.owner.id } });
  });
  await app.register(pagesRoute);
  await app.ready();
  const block = await prisma.pageBlock.create({
    data: { pageId: page.id, type: "paragraph", content: "kept", props: {}, plainText: "kept", position: 1, direction: "auto", createdById: w.a.owner.id },
  });
  return { app, page, block };
}

type Envelope = { success: boolean; error?: { code: string; message: string }; data?: { id: string; version?: number } };

/** A `{rows}` table whose JSON is about `kb` KB. */
function rowsOf(kb: number): { rows: string[][] } {
  return { rows: Array.from({ length: Math.ceil((kb * 1024) / 95) }, (_, r) => Array.from({ length: 10 }, (_, c) => `c${r}_${c}`)) };
}

const markdown = (kb: number): string => "*a* _b_ **c** `d` [x](http://e.f) ".repeat(Math.ceil((kb * 1024) / 35));

/** What the editor sends for a 5,000-line plain-text paste: one paragraph of lines joined by hard breaks. */
function pastedParagraph(): { type: string; content: Array<Record<string, unknown>> } {
  const lines = Array.from({ length: 5000 }, (_, i) => `line ${i} of the pasted text, long enough to be realistic`);
  return {
    type: "paragraph",
    content: lines.flatMap((line, i) => (i === 0 ? [{ type: "text", text: line }] : [{ type: "hardBreak" }, { type: "text", text: line }])),
  };
}

async function timed<T>(run: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await run();
  return { ms: performance.now() - start, value };
}

describe("a large block body cannot stall the API (T076 C1)", () => {
  it("the per-block routes refuse a body over 1 MiB before reading it", async () => {
    const { app, page, block } = await setup();
    try {
      const big = rowsOf(1300);
      const cases = [
        { method: "POST" as const, url: `/pages/${page.id}/blocks`, payload: { type: "table", content: big, position: 2 } },
        { method: "PATCH" as const, url: `/pages/${page.id}/blocks/${block.id}`, payload: { content: big } },
        { method: "POST" as const, url: `/pages/${page.id}/blocks/batch`, payload: { operations: [{ op: "insert", data: { type: "table", content: big, position: 2 } }] } },
        { method: "PATCH" as const, url: `/synced-blocks/${block.id}`, payload: { content: big } },
      ];
      for (const c of cases) {
        const { ms, value: res } = await timed(() => app.inject(c));
        expect(res.statusCode, `${c.method} ${c.url}`).toBe(413);
        expect(ms).toBeLessThan(3000);
      }
      expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("POST, PATCH and batch refuse interpreted content over 256 KB at once with 400 INVALID_BLOCK_CONTENT", async () => {
    const { app, page, block } = await setup();
    try {
      const before = (await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion;
      const table = rowsOf(900);
      const text = { text: markdown(900) };
      const cases = [
        { method: "POST" as const, url: `/pages/${page.id}/blocks`, payload: { type: "table", content: table, position: 2 } },
        { method: "PATCH" as const, url: `/pages/${page.id}/blocks/${block.id}`, payload: { content: text } },
        { method: "POST" as const, url: `/pages/${page.id}/blocks/batch`, payload: { operations: [{ op: "insert", data: { type: "paragraph", content: text, position: 2 } }] } },
        { method: "POST" as const, url: `/pages/${page.id}/blocks/batch`, payload: { operations: [{ op: "update", blockId: block.id, data: { content: table, type: "table" } }] } },
      ];
      for (const c of cases) {
        const { ms, value: res } = await timed(() => app.inject(c));
        expect(res.statusCode, `${c.method} ${c.url}: ${res.body.slice(0, 200)}`).toBe(400);
        const body = res.json() as Envelope;
        expect(body.error?.code, res.body.slice(0, 300)).toBe("INVALID_BLOCK_CONTENT");
        expect(body.error?.message).toMatch(/too large/);
        expect(ms).toBeLessThan(3000);
      }
      expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
      expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } })).plainText).toBe("kept");
      expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(before);
    } finally {
      await app.close();
    }
  });

  it("PUT /document refuses a 4.5 MB Markdown paragraph at once and writes nothing", async () => {
    const { app, page, block } = await setup();
    try {
      const { ms, value: res } = await timed(() =>
        app.inject({
          method: "PUT",
          url: `/pages/${page.id}/document`,
          payload: { baseVersion: 0, blocks: [{ id: block.id, type: "paragraph", content: { text: markdown(4600) }, props: {} }] },
        }),
      );
      expect(res.statusCode, res.body.slice(0, 200)).toBe(400);
      const body = res.json() as Envelope;
      expect(body.error?.code).toBe("INVALID_BLOCK_CONTENT");
      expect(body.error?.message).toMatch(/at index 0/);
      expect(body.error?.message).toMatch(/too large/);
      expect(ms).toBeLessThan(4000);
      expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } })).plainText).toBe("kept");
    } finally {
      await app.close();
    }
  });

  it("a 5,000-line paste as the editor sends it is still saved, by PUT /document and by POST", async () => {
    const { app, page, block } = await setup();
    try {
      const content = pastedParagraph();
      expect(JSON.stringify(content).length).toBeGreaterThan(256 * 1024);
      const put = await app.inject({
        method: "PUT",
        url: `/pages/${page.id}/document`,
        payload: { baseVersion: 0, blocks: [{ id: block.id, type: "paragraph", content, props: {} }] },
      });
      expect(put.statusCode, put.body.slice(0, 200)).toBe(200);
      const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } });
      expect(row.plainText.split("\n")).toHaveLength(5000);

      const post = await app.inject({ method: "POST", url: `/pages/${page.id}/blocks`, payload: { type: "paragraph", content, position: 2 } });
      expect(post.statusCode, post.body.slice(0, 200)).toBe(201);
    } finally {
      await app.close();
    }
  });
});
