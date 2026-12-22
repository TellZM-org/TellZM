import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import rateLimitPlugin from "../../plugins/rate-limit.plugin.js";
import { generateToken } from "../../services/data-table-api/keygen.js";
import {
  clearPendingThrottles,
  flushThrottles,
} from "../../services/data-table-api/data-table-api-throttle-aggregator.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

let wsId: string, tableId: string, userId: string, memberUserId: string;
let fName: string;

async function buildPublicApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function buildRateLimitedApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  app.setErrorHandler<Error & { statusCode?: number }>(async (err, _request, reply) => {
    const statusCode = (err as { statusCode?: number }).statusCode ?? 500;
    const errWithResponse = err as Error & { response?: unknown };
    if (errWithResponse.response) {
      return reply.status(statusCode).send(errWithResponse.response);
    }
    return reply.status(statusCode).send({ success: false, error: { code: "INTERNAL_ERROR", message: err.message } });
  });
  await app.register(rateLimitPlugin);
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

async function createEndpoint(opts?: {
  allowlistIps?: string[] | null;
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Allowlist test",
      token,
      accessMode: "public",
      exposedFieldIds: [fName],
      queryableFieldIds: [fName],
      status: "active",
      publicAcknowledgedAt: new Date(),
      allowlistIps: opts?.allowlistIps ?? undefined,
      createdById: userId,
    },
  });
  return { id: row.id, token: row.token };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor timeout");
}

beforeEach(async () => {
  clearPendingThrottles();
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
  memberUserId = (
    await prisma.user.create({ data: { clerkId: "u3", email: "u3@example.com", name: "U3" } })
  ).id;
  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}-${Math.random()}`, companyId: company.id },
  });
  wsId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId, role: "OWNER", isActive: true } });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: memberUserId, role: "MEMBER", isActive: true },
  });

  const table = await prisma.baseTable.create({ data: { workspaceId: wsId, name: "People", createdById: userId } });
  tableId = table.id;
  fName = (await prisma.baseField.create({ data: { tableId, name: "name", type: "text", position: 0, config: {} } }))
    .id;

  await prisma.baseRecord.create({ data: { tableId, createdById: userId, values: { [fName]: "adam" } } });
});

describe("IP allowlist on public reads", () => {
  it("blocks a non-listed IP with 403 and logs denied", async () => {
    const { id, token } = await createEndpoint({ allowlistIps: ["203.0.113.1"] });
    const app = await buildPublicApp();

    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      remoteAddress: "203.0.113.99",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");

    const log = await waitFor(async () => {
      const logs = await prisma.dataTableApiAccessLog.findMany({ where: { apiId: id } });
      return logs.length === 1 ? logs[0] : null;
    });
    expect(log.outcome).toBe("denied");
    expect(log.ip).toBe("203.0.113.99");

    await app.close();
  });

  it("allows a listed IP", async () => {
    const { token } = await createEndpoint({ allowlistIps: ["203.0.113.1"] });
    const app = await buildPublicApp();

    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      remoteAddress: "203.0.113.1",
    });
    expect(res.statusCode).toBe(200);

    await app.close();
  });

  it("empty allowlist remains unrestricted", async () => {
    const { token } = await createEndpoint({ allowlistIps: null });
    const app = await buildPublicApp();

    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      remoteAddress: "198.51.100.2",
    });
    expect(res.statusCode).toBe(200);

    await app.close();
  });
});

describe("user-agent + throttled logging", () => {
  it("captures userAgent on a served read", async () => {
    const { id, token } = await createEndpoint({});
    const app = await buildPublicApp();

    await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { "user-agent": "AxonTestBot/1.0" },
    });

    const log = await waitFor(() =>
      prisma.dataTableApiAccessLog.findFirst({ where: { apiId: id } }),
    );
    expect(log.userAgent).toBe("AxonTestBot/1.0");

    await app.close();
  });

  it("logs rate-limited reads as outcome throttled after flush (not synchronously)", async () => {
    await redis.flushdb();
    const { id, token } = await createEndpoint({});
    await prisma.dataTableApi.updateMany({ where: { token }, data: { rateLimitPerMin: 1 } });

    const app = await buildRateLimitedApp();
    const url = `/data-apis/${token}/records`;

    await app.inject({ method: "GET", url });
    const limited = await app.inject({ method: "GET", url });
    expect(limited.statusCode).toBe(429);

    const immediate = await prisma.dataTableApiAccessLog.findMany({
      where: { apiId: id, outcome: "throttled" },
    });
    expect(immediate).toHaveLength(0);

    await flushThrottles(prisma);
    const throttled = await prisma.dataTableApiAccessLog.findMany({
      where: { apiId: id, outcome: "throttled" },
    });
    expect(throttled.length).toBeGreaterThanOrEqual(1);
    expect(throttled[0]!.count).toBeGreaterThanOrEqual(1);

    await app.close();
  });
});

describe("GET /data-table-apis/:id/insights", () => {
  it("aggregates totals, byIp, byUserAgent, and timeseries", async () => {
    const { id } = await createEndpoint({});
    const now = new Date();
    await prisma.dataTableApiAccessLog.createMany({
      data: [
        {
          apiId: id,
          at: now,
          outcome: "ok",
          ip: "1.1.1.1",
          userAgent: "AgentA",
        },
        {
          apiId: id,
          at: new Date(now.getTime() - 60_000),
          outcome: "denied",
          ip: "1.1.1.1",
          userAgent: "AgentA",
        },
        {
          apiId: id,
          at: now,
          outcome: "throttled",
          ip: "2.2.2.2",
          userAgent: "AgentB",
        },
      ],
    });

    actingUserId = userId;
    const manage = await buildManageApp();
    const res = await manage.inject({ method: "GET", url: `/data-table-apis/${id}/insights?window=1h` });
    expect(res.statusCode).toBe(200);

    const body = res.json().data;
    expect(body.totals.total).toBe(3);
    expect(body.totals.ok).toBe(1);
    expect(body.totals.denied).toBe(1);
    expect(body.totals.throttled).toBe(1);
    expect(body.byIp.some((row: { ip: string }) => row.ip === "1.1.1.1")).toBe(true);
    expect(body.byUserAgent.some((row: { userAgent: string }) => row.userAgent === "AgentA")).toBe(true);
    expect(body.timeseries.length).toBeGreaterThan(0);

    await manage.close();
  });

  it("sums count on aggregated throttled rows in insights", async () => {
    const { id } = await createEndpoint({});
    const now = new Date();
    await prisma.dataTableApiAccessLog.create({
      data: {
        apiId: id,
        at: now,
        outcome: "throttled",
        ip: "3.3.3.3",
        userAgent: "FloodBot",
        count: 5,
      },
    });

    actingUserId = userId;
    const manage = await buildManageApp();
    const res = await manage.inject({ method: "GET", url: `/data-table-apis/${id}/insights?window=1h` });
    expect(res.statusCode).toBe(200);

    const body = res.json().data;
    expect(body.totals.throttled).toBe(5);
    expect(body.totals.total).toBe(5);
    const ipRow = body.byIp.find((row: { ip: string }) => row.ip === "3.3.3.3");
    expect(ipRow?.count).toBe(5);
    expect(ipRow?.outcomes.throttled).toBe(5);

    await manage.close();
  });

  it("returns 403 for a non-owner non-admin table member", async () => {
    const { id } = await createEndpoint({});
    actingUserId = memberUserId;
    const manage = await buildManageApp();
    const res = await manage.inject({ method: "GET", url: `/data-table-apis/${id}/insights` });
    expect(res.statusCode).toBe(403);
    await manage.close();
  });
});
