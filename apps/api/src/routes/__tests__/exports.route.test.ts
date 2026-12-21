/**
 * Spec 078 T130 — the export routes are for a signed-in person only.
 *
 * `request.user` is set for assistant, demo and service tokens as well
 * (authKind "machine"), and with ASSISTANT_TOKEN_REST=allow an assistant
 * token reaches ordinary routes. An export archive is a copy of a whole
 * workspace, so starting one and downloading one both refuse a token.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import exportsRoute from "../exports.route.js";

let actingUserId = "";
let actingAuthKind: "clerk" | "machine" = "clerk";
let seq = 0;
const sfx = () => `${Date.now().toString(36)}${(seq += 1).toString(36)}`;

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.addHook("onRequest", async (request) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
    request.authKind = request.user ? actingAuthKind : null;
  });
  await app.register(exportsRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  actingUserId = "";
  actingAuthKind = "clerk";
});

async function seedOwner() {
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${sfx()}`, email: `exp-route-${sfx()}@example.com` },
  });
  const company = await prisma.company.create({ data: { name: "Export Co", slug: `co-${sfx()}` } });
  const ws = await prisma.workspace.create({
    data: {
      name: "Export WS",
      slug: `ws-${sfx()}`,
      companyId: company.id,
      members: { create: { userId: user.id, role: "OWNER", isActive: true } },
    },
  });
  return { user, ws };
}

describe("export routes — who may call them", () => {
  it("401 without a user on all four routes", async () => {
    for (const [method, url] of [
      ["POST", "/users/me/export"],
      ["POST", "/workspaces/x/export"],
      ["GET", "/exports/x"],
      ["GET", "/exports/x/download"],
    ] as const) {
      const res = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("403 for a token on the two start routes — no job is created", async () => {
    const { user, ws } = await seedOwner();
    actingUserId = user.id;
    actingAuthKind = "machine";

    const mine = await app.inject({ method: "POST", url: "/users/me/export", payload: {} });
    const workspace = await app.inject({ method: "POST", url: `/workspaces/${ws.id}/export`, payload: {} });

    expect(mine.statusCode).toBe(403);
    expect(workspace.statusCode).toBe(403);
    expect(await prisma.dataExportJob.count({ where: { requestedById: user.id } })).toBe(0);
  });

  it("403 for a token on the download route, even for the requester's own finished job", async () => {
    const { user, ws } = await seedOwner();
    const job = await prisma.dataExportJob.create({
      data: {
        scope: "WORKSPACE",
        targetId: ws.id,
        requestedById: user.id,
        status: "DONE",
        objectKey: `exports/${sfx()}.zip`,
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    actingUserId = user.id;
    actingAuthKind = "machine";

    const res = await app.inject({ method: "GET", url: `/exports/${job.id}/download` });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  it("404 on status and download for another person's job", async () => {
    const { user, ws } = await seedOwner();
    const other = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `exp-other-${sfx()}@example.com` },
    });
    const job = await prisma.dataExportJob.create({
      data: { scope: "WORKSPACE", targetId: ws.id, requestedById: user.id, status: "DONE", objectKey: "exports/none.zip", expiresAt: new Date(Date.now() + 3600_000) },
    });
    actingUserId = other.id;

    const status = await app.inject({ method: "GET", url: `/exports/${job.id}` });
    const download = await app.inject({ method: "GET", url: `/exports/${job.id}/download` });

    expect(status.statusCode).toBe(404);
    expect(download.statusCode).toBe(404);
  });
});
