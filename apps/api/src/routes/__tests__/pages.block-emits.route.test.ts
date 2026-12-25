/**
 * Spec 079, task 9: every block mutation over REST broadcasts one content-free
 * `page:updated {pageId}` to the workspace room, and the old `page:block_*` /
 * `page:blocks_*` events are gone. The page's live document is what carries
 * content now.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import type { SocketService } from "../../lib/socket-service.js";
import { setRealtimeSocketService } from "../../lib/realtime-slot.js";
import pagesRoute from "../pages.route.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "./authz-harness.js";

type Emit = [workspaceId: string, event: string, payload: unknown, excludeSocketId: string | undefined];

let world: TwoWorkspaceWorld;
let app: FastifyInstance;
let emits: Emit[];
let pageId = "";
let hostPageId = "";
let blockIds: string[] = [];

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const owner = world.a.owner;
  const page = await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "P", ownerId: owner.id } });
  const host = await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "Host", ownerId: owner.id } });
  pageId = page.id;
  hostPageId = host.id;
  blockIds = [];
  for (let i = 0; i < 2; i++) {
    const row = await prisma.pageBlock.create({
      data: {
        pageId,
        type: "paragraph",
        content: { type: "paragraph", content: [{ type: "text", text: `t${i}` }] },
        props: {},
        position: i + 1,
        direction: "auto",
        plainText: `t${i}`,
        createdById: owner.id,
      },
    });
    blockIds.push(row.id);
  }
  emits = [];
  app = Fastify();
  app.decorate("prisma", prisma);
  const socket: Pick<SocketService, "emitToWorkspace"> = {
    emitToWorkspace: (workspaceId, event, payload, excludeSocketId) => {
      emits.push([workspaceId, event, payload, excludeSocketId]);
    },
  };
  app.decorate("socketService", socket as never);
  setRealtimeSocketService(() => socket as SocketService);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: owner.id } });
    request.authKind = "clerk";
    // The current web client declares the page format on every request (spec 079 T106).
    request.headers[PAGE_FORMAT_HEADER] ??= PAGE_FORMAT;
  });
  await app.register(pagesRoute);
  await app.ready();
});

afterEach(() => setRealtimeSocketService(null));

const SENDER = "socket-of-the-sender";
const headers = { "x-socket-id": SENDER };

async function expectOnlyContentFreeUpdate(forPage: string, status: number, res: { statusCode: number; body: string }) {
  expect(res.statusCode, res.body).toBe(status);
  const names = emits.map((e) => e[1]);
  expect(names.filter((n) => n.startsWith("page:block"))).toEqual([]);
  // The sender's own socket is excluded, as for every other REST broadcast that takes X-Socket-Id.
  expect(emits).toContainEqual([world.a.workspace.id, "page:updated", { pageId: forPage }, SENDER]);
  for (const [, event, payload] of emits) {
    if (event === "page:updated") expect(Object.keys(payload as object)).toEqual(["pageId"]);
  }
}

describe("block routes broadcast page:updated {pageId} and nothing with content", () => {
  it("POST /pages/:id/blocks", async () => {
    const res = await app.inject({ method: "POST", url: `/pages/${pageId}/blocks`, payload: { type: "paragraph", content: "new", position: 9 }, headers });
    await expectOnlyContentFreeUpdate(pageId, 201, res);
  });

  it("PATCH /pages/:id/blocks/:blockId", async () => {
    const res = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[0]}`, payload: { content: "changed" }, headers });
    await expectOnlyContentFreeUpdate(pageId, 200, res);
  });

  it("DELETE /pages/:id/blocks/:blockId", async () => {
    const res = await app.inject({ method: "DELETE", url: `/pages/${pageId}/blocks/${blockIds[0]}`, headers });
    await expectOnlyContentFreeUpdate(pageId, 200, res);
  });

  it("POST /pages/:id/blocks/reorder", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/pages/${pageId}/blocks/reorder`,
      payload: { blocks: [{ id: blockIds[0], position: 5 }] },
      headers,
    });
    await expectOnlyContentFreeUpdate(pageId, 200, res);
  });

  it("POST /pages/:id/blocks/batch", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/pages/${pageId}/blocks/batch`,
      payload: { operations: [{ op: "update", blockId: blockIds[1], data: { content: "batched" } }] },
      headers,
    });
    await expectOnlyContentFreeUpdate(pageId, 200, res);
  });

  it("POST /pages/:id/blocks/sync-ref and PATCH /synced-blocks/:id (one broadcast per host page)", async () => {
    const ref = await app.inject({
      method: "POST",
      url: `/pages/${hostPageId}/blocks/sync-ref`,
      payload: { canonicalBlockId: blockIds[0] },
      headers,
    });
    await expectOnlyContentFreeUpdate(hostPageId, 201, ref);

    emits.length = 0;
    const patched = await app.inject({
      method: "PATCH",
      url: `/synced-blocks/${blockIds[0]}`,
      payload: { content: "canonical changed" },
      headers,
    });
    await expectOnlyContentFreeUpdate(hostPageId, 200, patched);
  });

  it("without an X-Socket-Id header nobody is excluded", async () => {
    const res = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[0]}`, payload: { content: "anonymous" } });
    expect(res.statusCode).toBe(200);
    expect(emits).toContainEqual([world.a.workspace.id, "page:updated", { pageId }, undefined]);
  });

  it("a failed mutation broadcasts nothing", async () => {
    const res = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[0]}`, payload: { content: { weird: 1 } } });
    expect(res.statusCode).toBe(400);
    expect(emits).toEqual([]);
  });
});
