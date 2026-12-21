/**
 * Spec 080, M6: a block write over REST (here: POST /pages/:pageId/blocks) asks for `page.updated` through the
 * debounced helper, with the page's workspace and the writer. A user outside the page's workspace gets 404 (the same as a missing page) and nothing
 * is asked for. The helper is mocked so the test sees the arguments, not the Redis window.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import { PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";

vi.mock("../../services/workflow/page-events.js", () => ({
  publishPageUpdated: vi.fn(async () => undefined),
}));

import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";
import { publishPageUpdated } from "../../services/workflow/page-events.js";

const sfx = () => Math.random().toString(36).slice(2, 10);

let actingUserId = "";
let app: FastifyInstance;
/** A stand-in Redis handle: the route passes it through, and the helper is mocked, so it is never called. */
const redisHandle = {} as Redis;

async function buildApp(): Promise<FastifyInstance> {
  const instance = Fastify();
  instance.decorate("prisma", prisma);
  instance.decorate("redis", redisHandle);
  instance.decorateRequest("user", null);
  instance.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await instance.register(pagesRoute);
  await instance.ready();
  return instance;
}

type Fx = { workspaceId: string; ownerId: string; outsiderId: string; pageId: string };

async function seed(): Promise<Fx> {
  const owner = await prisma.user.create({
    data: { clerkId: `c_${sfx()}`, email: `o${sfx()}@local`, name: "Owner", updatedAt: new Date() },
  });
  const outsider = await prisma.user.create({
    data: { clerkId: `c_${sfx()}`, email: `x${sfx()}@local`, name: "Outsider", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${sfx()}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: ws.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  const page = await prisma.page.create({
    data: { workspaceId: ws.id, ownerId: owner.id, title: "Page", status: "draft" },
  });
  return { workspaceId: ws.id, ownerId: owner.id, outsiderId: outsider.id, pageId: page.id };
}

beforeEach(async () => {
  app = await buildApp();
  vi.mocked(publishPageUpdated).mockClear();
});

afterAll(async () => {
  await app?.close();
});

describe("M6: a REST block write asks for page.updated through the debounced helper", () => {
  it("a member's block insert publishes once, for the page's workspace and the writer", async () => {
    const fx = await seed();
    actingUserId = fx.ownerId;

    const res = await app.inject({
      method: "POST",
      url: `/pages/${fx.pageId}/blocks`,
      headers: { [PAGE_FORMAT_HEADER]: PAGE_FORMAT },
      payload: { type: "paragraph", content: "hello", position: 1 },
    });

    expect(res.statusCode).toBe(201);
    expect(publishPageUpdated).toHaveBeenCalledTimes(1);
    // The clients are compared by identity: a deep compare of PrismaClient recurses without end.
    const call = vi.mocked(publishPageUpdated).mock.calls[0];
    expect(call?.[0]).toBe(prisma);
    expect(call?.[1]).toBe(redisHandle);
    expect(call?.slice(2)).toEqual([{ pageId: fx.pageId, workspaceId: fx.workspaceId }, fx.ownerId]);
  });

  it("a user outside the page's workspace gets 404, as for a missing page, and nothing is published", async () => {
    const fx = await seed();
    actingUserId = fx.outsiderId;

    const res = await app.inject({
      method: "POST",
      url: `/pages/${fx.pageId}/blocks`,
      headers: { [PAGE_FORMAT_HEADER]: PAGE_FORMAT },
      payload: { type: "paragraph", content: "hello", position: 1 },
    });

    expect(res.statusCode).toBe(404);
    expect(publishPageUpdated).not.toHaveBeenCalled();
  });
});
