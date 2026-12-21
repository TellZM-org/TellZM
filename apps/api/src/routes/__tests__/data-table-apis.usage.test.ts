import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import { generateToken } from "../../services/data-table-api/keygen.js";

/**
 * Feature 069, US5 (T030–T031) — endpoint usage: on each served read the
 * `DataTableApi.requestCount`/`lastAccessedAt` counters bump and a
 * `DataTableApiAccessLog` row is written, and the config-side
 * `GET /data-table-apis/:id/usage` route surfaces them to any table-accessor.
 */

let wsId: string, tableId: string, userId: string, otherUserId: string, memberUserId: string;
let fName: string;

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor timeout");
}

async function buildPublicApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

let actingUserId: string | null = null;

async function buildManageApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
  });
  await app.register(dataTableApisRoute);
  await app.ready();
  return app;
}

async function createEndpoint(opts: {
  accessMode?: "public" | "authenticated";
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Test endpoint",
      token,
      accessMode: opts.accessMode ?? "public",
      exposedFieldIds: [fName],
      queryableFieldIds: [fName],
      status: "active",
      publicAcknowledgedAt: new Date(),
      createdById: userId,
    },
  });
  return { id: row.id, token: row.token };
}

beforeEach(async () => {
  await prisma.dataTableApiAccessLog.deleteMany({});
  await prisma.dataTableApiKey.deleteMany({});
  await prisma.dataTableApi.deleteMany({});
  await prisma.baseRecord.deleteMany({});
  await prisma.baseField.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  userId = (
    await prisma.user.create({ data: { clerkId: "u1", email: "u1@example.com", name: "U1" } })
  ).id;
  otherUserId = (
    await prisma.user.create({ data: { clerkId: "u2", email: "u2@example.com", name: "U2" } })
  ).id;
  // Minor-4 (review): a plain in-workspace table-accessor who is neither the
  // endpoint's creator nor a workspace admin — used to assert that
  // getUsage still returns the summary counters (200, not 403) but omits
  // the per-request log rows (which carry the caller's raw `ip`).
  memberUserId = (
    await prisma.user.create({ data: { clerkId: "u3", email: "u3@example.com", name: "U3" } })
  ).id;
  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}-${Math.random()}`, companyId: company.id },
  });
  wsId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId, role: "OWNER", isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: memberUserId, role: "MEMBER", isActive: true } });

  const table = await prisma.baseTable.create({ data: { workspaceId: wsId, name: "People", createdById: userId } });
  tableId = table.id;
  fName = (await prisma.baseField.create({ data: { tableId, name: "name", type: "text", position: 0, config: {} } })).id;

  await prisma.baseRecord.create({ data: { tableId, createdById: userId, values: { [fName]: "adam" } } });
});

describe("usage counting on served reads (T030)", () => {
  it("two list reads increment requestCount by 2, set lastAccessedAt, and write two access-log rows", async () => {
    const { token, id } = await createEndpoint({});
    const publicApp = await buildPublicApp();

    const before = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(before.requestCount).toBe(0);
    expect(before.lastAccessedAt).toBeNull();

    const res1 = await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res1.statusCode).toBe(200);
    const res2 = await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res2.statusCode).toBe(200);

    const after = await waitFor(async () => {
      const row = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
      return row.requestCount >= 2 ? row : null;
    });
    expect(after.requestCount).toBe(2);
    expect(after.lastAccessedAt).not.toBeNull();

    const logs = await waitFor(async () => {
      const rows = await prisma.dataTableApiAccessLog.findMany({ where: { apiId: id } });
      return rows.length >= 2 ? rows : null;
    });
    expect(logs.length).toBe(2);
    for (const log of logs) {
      expect(log.outcome).toBe("ok");
      expect(log.keyId).toBeNull(); // public mode
      expect(log.recordsReturned).toBe(1);
    }

    await publicApp.close();
  });

  it("a single-record read also counts and logs", async () => {
    const { token, id } = await createEndpoint({});
    const publicApp = await buildPublicApp();

    const list = await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    const recordId = list.json().data[0].id as string;

    const res = await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records/${recordId}` });
    expect(res.statusCode).toBe(200);

    const after = await waitFor(async () => {
      const row = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
      return row.requestCount >= 2 ? row : null;
    });
    // one for the list read above, one for the single-record read
    expect(after.requestCount).toBe(2);

    const logs = await waitFor(async () => {
      const rows = await prisma.dataTableApiAccessLog.findMany({ where: { apiId: id }, orderBy: { at: "asc" } });
      return rows.length >= 2 ? rows : null;
    });
    expect(logs.length).toBe(2);
    expect(logs[1]!.recordsReturned).toBe(1);

    await publicApp.close();
  });

  it("a read still returns correctly even though a counting write happens alongside it", async () => {
    const { token } = await createEndpoint({});
    const publicApp = await buildPublicApp();
    const res = await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.length).toBe(1);
    expect(body.data[0].name).toBe("adam");
    await publicApp.close();
  });
});

describe("GET /data-table-apis/:id/usage (T031)", () => {
  it("the endpoint owner sees the counters AND the recent log rows (with ip) — Minor-4", async () => {
    const { token, id } = await createEndpoint({});
    const publicApp = await buildPublicApp();
    await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    await publicApp.close();

    actingUserId = userId;
    const manageApp = await buildManageApp();
    // recordUsage runs fire-and-forget (void … .catch()) in the public read path,
    // so the counter bump + access-log row commit AFTER the response has returned.
    // Poll the usage endpoint until that write lands rather than reading once and
    // racing it. Bounded (<=5s); normally resolves on the first or second poll.
    let body: { success: boolean; data: { requestCount: number; lastAccessedAt: string | null; recent: Array<{ outcome: string }> } } | undefined;
    for (let i = 0; i < 100; i++) {
      const res = await manageApp.inject({ method: "GET", url: `/data-table-apis/${id}/usage` });
      expect(res.statusCode).toBe(200);
      body = res.json();
      if (body!.data.requestCount >= 1 && body!.data.recent.length >= 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(body!.success).toBe(true);
    expect(body!.data.requestCount).toBe(1);
    expect(body!.data.lastAccessedAt).not.toBeNull();
    expect(Array.isArray(body!.data.recent)).toBe(true);
    expect(body!.data.recent.length).toBe(1);
    expect(body!.data.recent[0]!.outcome).toBe("ok");
    expect(body!.data.recent[0]).toHaveProperty("ip");
    await manageApp.close();
  });

  it("a table-accessor who is NOT owner/admin sees the counters but no log rows (no ip leak) — Minor-4", async () => {
    const { token, id } = await createEndpoint({});
    const publicApp = await buildPublicApp();
    await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    await publicApp.close();
    // The usage write is fire-and-forget: wait until the counter lands before reading the summary.
    await waitFor(async () => {
      const row = await prisma.dataTableApi.findUnique({ where: { id }, select: { requestCount: true } });
      return row !== null && row.requestCount >= 1 ? row : null;
    });

    actingUserId = memberUserId;
    const manageApp = await buildManageApp();
    const res = await manageApp.inject({
      method: "GET",
      url: `/data-table-apis/${id}/usage`,
    });
    // Still 200 with the summary — this is a read visible to any
    // table-accessor per FR-012, not gated like edit/delete.
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.requestCount).toBe(1);
    expect(body.data.lastAccessedAt).not.toBeNull();
    expect(Array.isArray(body.data.recent)).toBe(true);
    expect(body.data.recent.length).toBe(0);
    await manageApp.close();
  });

  it("a non-accessor gets NOT_FOUND (never reveals existence)", async () => {
    const { id } = await createEndpoint({});
    actingUserId = otherUserId;
    const manageApp = await buildManageApp();
    const res = await manageApp.inject({
      method: "GET",
      url: `/data-table-apis/${id}/usage`,
    });
    expect(res.statusCode).toBe(404);
    await manageApp.close();
  });

  it("unauthenticated caller gets 401", async () => {
    const { id } = await createEndpoint({});
    actingUserId = null;
    const manageApp = await buildManageApp();
    const res = await manageApp.inject({ method: "GET", url: `/data-table-apis/${id}/usage` });
    expect(res.statusCode).toBe(401);
    await manageApp.close();
  });
});
