/**
 * Spec 079, task 7: the page block routes answer 400 INVALID_BLOCK_CONTENT for
 * content a block of that type cannot hold, and store the canonical row for
 * content they can.
 */
import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";
import { seedTwoWorkspaces } from "./authz-harness.js";

async function setup() {
  const w = await seedTwoWorkspaces();
  const page = await prisma.page.create({
    data: { workspaceId: w.a.workspace.id, title: "P", ownerId: w.a.owner.id },
  });
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: w.a.owner.id } });
  });
  await app.register(pagesRoute);
  await app.ready();
  return { app, page };
}

type Envelope = { success: boolean; error?: { code: string; message: string }; data?: { id: string } };

describe("page block routes: block content", () => {
  it("POST /pages/:id/blocks stores canonical content and plainText", async () => {
    const { app, page } = await setup();
    try {
      const res = await app.inject({
        method: "POST",
        url: `/pages/${page.id}/blocks`,
        payload: { type: "paragraph", content: { text: "مرحبا" }, position: 1 },
      });
      expect(res.statusCode).toBe(201);
      const id = (res.json() as Envelope).data!.id;
      const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id } });
      expect(row.content).toEqual({ type: "paragraph", content: [{ type: "text", text: "مرحبا" }] });
      expect(row.plainText).toBe("مرحبا");
      expect(row.direction).toBe("rtl");
    } finally {
      await app.close();
    }
  });

  it("POST, PATCH and batch answer 400 INVALID_BLOCK_CONTENT and write nothing", async () => {
    const { app, page } = await setup();
    try {
      const created = await app.inject({
        method: "POST",
        url: `/pages/${page.id}/blocks`,
        payload: { type: "paragraph", content: "ok", position: 1 },
      });
      const blockId = (created.json() as Envelope).data!.id;
      const before = (await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion;

      const post = await app.inject({
        method: "POST",
        url: `/pages/${page.id}/blocks`,
        payload: { type: "paragraph", content: { weird: 1 }, position: 2 },
      });
      const patch = await app.inject({
        method: "PATCH",
        url: `/pages/${page.id}/blocks/${blockId}`,
        payload: { content: { weird: 1 } },
      });
      const batch = await app.inject({
        method: "POST",
        url: `/pages/${page.id}/blocks/batch`,
        payload: { operations: [{ op: "insert", data: { type: "paragraph", content: { weird: 1 }, position: 3 } }] },
      });

      for (const res of [post, patch, batch]) {
        expect(res.statusCode).toBe(400);
        const body = res.json() as Envelope;
        expect(body.success).toBe(false);
        expect(body.error?.code).toBe("INVALID_BLOCK_CONTENT");
      }
      expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
      expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(before);
      expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: blockId } })).plainText).toBe("ok");
    } finally {
      await app.close();
    }
  });

  it("fix round 3: POST and PATCH of a link the converter refuses (example.com) answer 400 INVALID_BLOCK_CONTENT and write nothing", async () => {
    const { app, page } = await setup();
    try {
      const created = await app.inject({ method: "POST", url: `/pages/${page.id}/blocks`, payload: { type: "paragraph", content: "ok", position: 1 } });
      const blockId = (created.json() as Envelope).data!.id;
      const before = (await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion;
      const linked = { type: "paragraph", content: [{ type: "text", text: "go", marks: [{ type: "link", attrs: { href: "example.com" } }] }] };
      const post = await app.inject({ method: "POST", url: `/pages/${page.id}/blocks`, payload: { type: "paragraph", content: linked, position: 2 } });
      const patch = await app.inject({ method: "PATCH", url: `/pages/${page.id}/blocks/${blockId}`, payload: { content: linked } });
      for (const res of [post, patch]) {
        expect(res.statusCode).toBe(400);
        expect((res.json() as Envelope).error?.code).toBe("INVALID_BLOCK_CONTENT");
      }
      expect(await prisma.pageBlock.count({ where: { pageId: page.id } })).toBe(1);
      expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(before);
      expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: blockId } })).plainText).toBe("ok");
    } finally {
      await app.close();
    }
  });

  it("PATCH /synced-blocks/:id answers 400 INVALID_BLOCK_CONTENT for content the block cannot hold, and 200 for content it can", async () => {
    const { app, page } = await setup();
    try {
      const block = await prisma.pageBlock.create({
        data: { pageId: page.id, type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "v1" }] }, props: {}, position: 1, createdById: page.ownerId },
      });
      const before = (await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion;
      const bad = await app.inject({ method: "PATCH", url: `/synced-blocks/${block.id}`, payload: { content: { weird: 1 } } });
      expect(bad.statusCode).toBe(400);
      expect((bad.json() as Envelope).error?.code).toBe("INVALID_BLOCK_CONTENT");
      expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentVersion).toBe(before);
      expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } })).plainText).toBe("");

      const good = await app.inject({ method: "PATCH", url: `/synced-blocks/${block.id}`, payload: { content: { text: "v2" } } });
      expect(good.statusCode).toBe(200);
      expect((await prisma.pageBlock.findUniqueOrThrow({ where: { id: block.id } })).plainText).toBe("v2");
    } finally {
      await app.close();
    }
  });
});
