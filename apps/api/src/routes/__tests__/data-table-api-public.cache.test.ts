// Feature 069 caching — read responses are cached in Redis with a TTL and
// invalidated when the backing table changes (BaseTable.updatedAt, bumped by the
// record write funnel) or when the endpoint is manually purged (cachePurgedAt).
// A fake in-memory Redis makes the hit/miss transitions observable.
import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { generateToken } from "../../services/data-table-api/keygen.js";
import { createRecord } from "../../services/base/base-record.service.js";
import { touchTableVersion } from "../../services/base/table-version.js";
import { deleteField } from "../../services/base/base-field.service.js";
import { purgeDataTableApiCache } from "../../services/data-table-api/data-table-api.service.js";

// Minimal Redis stub: get/set with EX (TTL ignored — tests don't wait it out).
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, _mode: "EX", _ttl: number) => {
      store.set(k, v);
      return "OK";
    },
  };
}

let wsId: string, tableId: string, userId: string, fName: string;

async function buildApp(redis: ReturnType<typeof fakeRedis>) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis as never);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function createEndpoint(): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId, tableId, name: "cache ep", token, accessMode: "public",
      exposedFieldIds: [fName], queryableFieldIds: [fName], status: "active",
      publicAcknowledgedAt: new Date(), cacheTtlSeconds: 600,
      createdById: userId,
    },
  });
  return { id: row.id, token: row.token };
}

beforeEach(async () => {
  await prisma.dataTableApiAccessLog.deleteMany({});
  await prisma.dataTableApi.deleteMany({});
  await prisma.baseRecord.deleteMany({});
  await prisma.baseField.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  userId = (await prisma.user.create({ data: { clerkId: "u1", email: "u1@ex.com", name: "U1" } })).id;
  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({ data: { name: "WS", slug: `ws-${Date.now()}-${Math.random()}`, companyId: company.id } });
  wsId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId, role: "OWNER", isActive: true } });
  const table = await prisma.baseTable.create({ data: { workspaceId: wsId, name: "T", createdById: userId } });
  tableId = table.id;
  fName = (await prisma.baseField.create({ data: { tableId, name: "name", type: "text", position: 0, config: {} } })).id;
  await createRecord(prisma, { tableId, values: { [fName]: "one" }, createdById: userId });
});

describe("data-table API read cache", () => {
  it("serves a second identical request from cache (X-Cache HIT)", async () => {
    const redis = fakeRedis();
    const { token } = await createEndpoint();
    const app = await buildApp(redis);

    const r1 = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(r1.statusCode).toBe(200);
    expect(r1.headers["x-cache"]).toBe("MISS");
    expect(redis.store.size).toBe(1);

    const r2 = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(r2.headers["x-cache"]).toBe("HIT");
    expect(r2.json()).toEqual(r1.json());
    await app.close();
  });

  it("invalidates when the table data changes (write bumps table version)", async () => {
    const redis = fakeRedis();
    const { token } = await createEndpoint();
    const app = await buildApp(redis);

    const r1 = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(r1.json().count).toBe(1);
    expect(r1.headers["x-cache"]).toBe("MISS");

    // A new record bumps BaseTable.updatedAt via the write funnel → new cache key.
    await createRecord(prisma, { tableId, values: { [fName]: "two" }, createdById: userId });

    const r2 = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(r2.headers["x-cache"]).toBe("MISS"); // fresh key, not the stale hit
    expect(r2.json().count).toBe(2);
    await app.close();
  });

  it("manual purge (cachePurgedAt bump) forces a fresh read", async () => {
    const redis = fakeRedis();
    const { id, token } = await createEndpoint();
    const app = await buildApp(redis);

    await app.inject({ method: "GET", url: `/data-apis/${token}/records` }); // MISS → cached
    const hit = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(hit.headers["x-cache"]).toBe("HIT");

    await purgeDataTableApiCache(prisma, userId, id);

    const afterPurge = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(afterPurge.headers["x-cache"]).toBe("MISS");
    await app.close();
  });

  it("gives nothing from the cache that the endpoint no longer gives out", async () => {
    const fCity = (await prisma.baseField.create({ data: { tableId, name: "city", type: "text", position: 1, config: {} } })).id;
    await createRecord(prisma, { tableId, values: { [fName]: "two", [fCity]: "Cairo" }, createdById: userId });
    const { id, token } = await createEndpoint();
    const app = await buildApp(fakeRedis());
    const read = async () => {
      const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
      return { cache: res.headers["x-cache"], body: res.body };
    };

    await prisma.dataTableApi.update({ where: { id }, data: { exposedFieldIds: [fName, fCity] } });
    expect((await read()).body).toContain("Cairo");
    expect((await read()).cache).toBe("HIT");
    await prisma.dataTableApi.update({ where: { id }, data: { exposedFieldIds: [fName] } });
    expect((await read()).body).not.toContain("Cairo");

    expect((await read()).body).toContain("one");
    await prisma.dataTableApi.update({
      where: { id },
      data: { rowFilter: { op: "and", children: [{ fieldId: fName, op: "equals", value: "two" }] } },
    });
    expect((await read()).body).not.toContain("one");

    await prisma.dataTableApi.update({ where: { id }, data: { exposedFieldIds: [fName, fCity] } });
    expect((await read()).body).toContain("Cairo");
    await deleteField(prisma, fCity);
    expect((await read()).body).not.toContain("Cairo");
    await app.close();
  });

  it("caches the single-record read too (MISS then HIT)", async () => {
    const redis = fakeRedis();
    const { token } = await createEndpoint();
    const app = await buildApp(redis);
    const rec = await prisma.baseRecord.findFirstOrThrow({ where: { tableId }, select: { id: true } });

    const r1 = await app.inject({ method: "GET", url: `/data-apis/${token}/records/${rec.id}` });
    expect(r1.statusCode).toBe(200);
    expect(r1.headers["x-cache"]).toBe("MISS");
    const r2 = await app.inject({ method: "GET", url: `/data-apis/${token}/records/${rec.id}` });
    expect(r2.headers["x-cache"]).toBe("HIT");
    expect(r2.json()).toEqual(r1.json());
    await app.close();
  });

  it("touchTableVersion bumps BaseTable.updatedAt", async () => {
    const before = await prisma.baseTable.findUniqueOrThrow({ where: { id: tableId }, select: { updatedAt: true } });
    await new Promise((r) => setTimeout(r, 5));
    await touchTableVersion(prisma, tableId);
    const after = await prisma.baseTable.findUniqueOrThrow({ where: { id: tableId }, select: { updatedAt: true } });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
  });
});
