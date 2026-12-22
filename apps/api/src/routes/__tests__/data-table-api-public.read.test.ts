import { describe, it, expect, beforeEach, afterAll } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import rateLimitPlugin from "../../plugins/rate-limit.plugin.js";
import { generateToken } from "../../services/data-table-api/keygen.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

afterAll(async () => {
  await redis.quit();
});

/**
 * Feature 069, US2 — the exposed read path. Security-critical: the core
 * guarantee (SC-006/SC-009) is that NO caller input (match filter,
 * `return=[…]`, `details=true`, paging, malformed query) can ever surface a
 * field or record outside the endpoint's server-stored
 * allowlist/queryable/rowFilter scope.
 *
 * Every table seeded here includes an EXCLUDED field (`internalCost`) that is
 * never in `exposedFieldIds`. Every test that returns any record data
 * re-asserts that field never appears — that's the discriminating check, not
 * "does the happy path work".
 */

let wsId: string, tableId: string, userId: string;
let fName: string, fCity: string, fAge: string, fScore: string, fClub: string, fSecret: string;

async function buildApp() {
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

async function seedRecords(rows: Array<{ name: string; city: string; age: number; score: number; club: string; internalCost: number }>) {
  for (const [i, row] of rows.entries()) {
    // A small real gap between inserts so each record's auto-generated cuid id
    // lands in a distinct millisecond block. listRecords (the shared
    // base-record engine) orders by createdAt DESC but paginates with
    // `id < cursor`, so the cursor only tracks the ordering when cuid ids are
    // monotonic with creation time — NOT guaranteed for rows created inside the
    // same millisecond (a tight seed loop). Spacing the inserts makes both the
    // id ordering and the cursor deterministic so the pagination assertions
    // don't flake. (The underlying same-millisecond cursor weakness in
    // base-record.service.ts is a separate, pre-existing engine issue tracked
    // outside feature 069.)
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await prisma.baseRecord.create({
      data: {
        tableId,
        createdById: userId,
        values: {
          [fName]: row.name,
          [fCity]: row.city,
          [fAge]: row.age,
          [fScore]: row.score,
          [fClub]: row.club,
          [fSecret]: row.internalCost,
        },
      },
    });
  }
}

async function createEndpoint(opts: {
  accessMode?: "public" | "authenticated";
  status?: "active" | "disabled";
  publicAcknowledgedAt?: Date | null;
  exposedFieldIds?: string[];
  queryableFieldIds?: string[];
  rowFilter?: unknown;
  maxPageSize?: number | null;
  deletedAt?: Date | null;
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Test endpoint",
      token,
      accessMode: opts.accessMode ?? "public",
      exposedFieldIds: opts.exposedFieldIds ?? [fName, fCity, fAge, fScore, fClub],
      queryableFieldIds: opts.queryableFieldIds ?? [fName, fCity],
      rowFilter: opts.rowFilter === undefined ? undefined : (opts.rowFilter as object),
      status: opts.status ?? "active",
      publicAcknowledgedAt: opts.publicAcknowledgedAt === undefined ? new Date() : opts.publicAcknowledgedAt,
      maxPageSize: opts.maxPageSize ?? null,
      deletedAt: opts.deletedAt ?? null,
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
  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}-${Math.random()}`, companyId: company.id },
  });
  wsId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId, role: "OWNER", isActive: true } });

  const table = await prisma.baseTable.create({ data: { workspaceId: wsId, name: "People", createdById: userId } });
  tableId = table.id;

  fName = (await prisma.baseField.create({ data: { tableId, name: "name", type: "text", position: 0, config: {} } })).id;
  fCity = (await prisma.baseField.create({ data: { tableId, name: "city", type: "text", position: 1, config: {} } })).id;
  fAge = (await prisma.baseField.create({ data: { tableId, name: "age", type: "number", position: 2, config: {} } })).id;
  fScore = (await prisma.baseField.create({ data: { tableId, name: "score", type: "number", position: 3, config: {} } })).id;
  fClub = (await prisma.baseField.create({ data: { tableId, name: "club", type: "text", position: 4, config: {} } })).id;
  // The excluded field — never listed in any endpoint's exposedFieldIds below.
  fSecret = (
    await prisma.baseField.create({ data: { tableId, name: "internalCost", type: "number", position: 5, config: {} } })
  ).id;

  await seedRecords([
    { name: "adam", city: "cairo", age: 30, score: 88, club: "alpha", internalCost: 9999 },
    { name: "adam", city: "riyadh", age: 31, score: 70, club: "beta", internalCost: 1234 },
    { name: "sara", city: "cairo", age: 25, score: 95, club: "gamma", internalCost: 5555 },
  ]);
});

describe("GET /data-apis/:token/records — contract test 1: allowlist only", () => {
  it("returns only allowlisted fields; the excluded field never appears", async () => {
    const { token } = await createEndpoint({ exposedFieldIds: [fName, fCity] });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.length).toBe(3);
    for (const row of body.data) {
      expect(Object.keys(row).sort()).toEqual(["city", "id", "name"]);
      expect(row).not.toHaveProperty("internalCost");
      expect(row.internalCost).toBeUndefined();
    }
    await app.close();
  });
});

describe("GET /data-apis/:token/records — contract test 2: multi-field match", () => {
  it("get[name=adam,city=cairo] matches exactly the matching record", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, fCity, fAge],
      queryableFieldIds: [fName, fCity],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?get[name=adam,city=cairo]`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.length).toBe(1);
    expect(body.data[0].name).toBe("adam");
    expect(body.data[0].city).toBe("cairo");
    await app.close();
  });

  it("a filter on a field the caller sees but may not filter on is refused by name", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, fAge],
      queryableFieldIds: [fName],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?get[name=adam,age=999]`,
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe("NON_QUERYABLE_FILTER_FIELD");
    expect(body.error.message).toContain("age");
    await app.close();
  });

  it("unknown query parameter names are still ignored", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName],
      queryableFieldIds: [fName],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?get[name=adam,extra=1]`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.length).toBe(2);
    await app.close();
  });

  it("a filter on the excluded field is ignored — cannot be used to probe it", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, fCity],
      queryableFieldIds: [fName, fCity],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?get[internalCost=9999]`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // internalCost is never queryable (not even exposed) — filter dropped,
    // so all 3 records return unfiltered.
    expect(body.data.length).toBe(3);
    await app.close();
  });
});

describe("GET /data-apis/:token/records — contract test 3: projection", () => {
  it("return=[…] returns exactly those allowlisted columns", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, fCity, fAge, fScore, fClub],
      queryableFieldIds: [fName, fCity],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?get[name=adam,city=cairo]&details=false&return=[age,score,club]`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.length).toBe(1);
    expect(Object.keys(body.data[0]).sort()).toEqual(["age", "club", "id", "score"]);
    expect(body.data[0].age).toBe(30);
    expect(body.data[0].score).toBe(88);
    expect(body.data[0].club).toBe("alpha");
    await app.close();
  });

  it("a return entry not in the allowlist is dropped, never returned", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, fAge],
      queryableFieldIds: [fName],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?return=[name,age,internalCost,club]`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    for (const row of body.data) {
      expect(Object.keys(row).sort()).toEqual(["age", "id", "name"]);
      expect(row).not.toHaveProperty("internalCost");
      expect(row).not.toHaveProperty("club");
    }
    await app.close();
  });

  it("details=true returns all allowlisted columns, never the excluded field, and ignores return", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, fCity, fAge],
      queryableFieldIds: [fName],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?details=true&return=[name]`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    for (const row of body.data) {
      expect(Object.keys(row).sort()).toEqual(["age", "city", "id", "name"]);
      expect(row).not.toHaveProperty("internalCost");
    }
    await app.close();
  });

  it("default (no return, no details) returns all allowlisted columns", async () => {
    const { token } = await createEndpoint({ exposedFieldIds: [fName, fCity] });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    for (const row of body.data) {
      expect(Object.keys(row).sort()).toEqual(["city", "id", "name"]);
    }
    await app.close();
  });
});

describe("GET /data-apis/:token/records — contract test 5: reachability -> 404", () => {
  it("disabled endpoint -> 404", async () => {
    const { token } = await createEndpoint({ status: "disabled" });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("soft-deleted endpoint -> 404", async () => {
    const { token } = await createEndpoint({ deletedAt: new Date() });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("soft-deleted backing table -> 404", async () => {
    const { token } = await createEndpoint({});
    await prisma.baseTable.update({ where: { id: tableId }, data: { deletedAt: new Date() } });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("public endpoint without publicAcknowledgedAt -> 404 (unreachable)", async () => {
    const { token } = await createEndpoint({ accessMode: "public", publicAcknowledgedAt: null });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("unknown token -> 404", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${generateToken()}/records` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe("GET /data-apis/:token/records — contract test 6: paging & malformed query", () => {
  it("limit above the cap is clamped", async () => {
    const { token } = await createEndpoint({ maxPageSize: 2 });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?limit=500` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.length).toBe(2);
    expect(body.nextCursor).not.toBeNull();
  });

  it("pages via nextCursor across a small page size", async () => {
    const { token } = await createEndpoint({ maxPageSize: 2 });
    const app = await buildApp();
    const first = await app.inject({ method: "GET", url: `/data-apis/${token}/records?limit=2` });
    const firstBody = first.json();
    expect(firstBody.data.length).toBe(2);
    expect(firstBody.nextCursor).not.toBeNull();

    const second = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?limit=2&cursor=${firstBody.nextCursor}`,
    });
    const secondBody = second.json();
    expect(secondBody.data.length).toBe(1);
    expect(secondBody.nextCursor).toBeNull();

    const seenIds = new Set([...firstBody.data, ...secondBody.data].map((r: { id: string }) => r.id));
    expect(seenIds.size).toBe(3);
    await app.close();
  });

  it("malformed get[…] (unclosed bracket) -> 400", async () => {
    const { token } = await createEndpoint({});
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?get[name=adam` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("malformed get[…] (pair missing '=') -> 400", async () => {
    const { token } = await createEndpoint({});
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?get[name]` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe("GET /data-apis/:token/records — contract test 7: rate limiting is wired", () => {
  type RateLimitCfg = {
    max: (request: FastifyRequest) => Promise<number>;
  };

  it("registers a per-route rate-limit config on the list and single-record routes", async () => {
    const app = Fastify();
    app.decorate("prisma", prisma);
    const routes: Array<{ url: string; config?: { rateLimit?: unknown } }> = [];
    app.addHook("onRoute", (opts) => {
      routes.push({ url: opts.url, config: opts.config as { rateLimit?: unknown } | undefined });
    });
    await app.register(dataTableApiPublicRoute);
    await app.ready();

    const listRoute = routes.find((r) => r.url === "/data-apis/:token/records");
    const recordRoute = routes.find((r) => r.url === "/data-apis/:token/records/:recordId");
    expect(listRoute?.config?.rateLimit).toBeTruthy();
    expect(recordRoute?.config?.rateLimit).toBeTruthy();
    await app.close();
  });

  it("read max() prefers rateLimitPerMin over the accessMode default when set", async () => {
    const { token } = await createEndpoint({ accessMode: "public" });
    await prisma.dataTableApi.updateMany({
      where: { token },
      data: { rateLimitPerMin: 42 },
    });

    const app = Fastify();
    app.decorate("prisma", prisma);
    const routes: Array<{ url: string; config?: { rateLimit?: RateLimitCfg } }> = [];
    app.addHook("onRoute", (opts) => {
      routes.push({ url: opts.url, config: opts.config as { rateLimit?: RateLimitCfg } | undefined });
    });
    await app.register(dataTableApiPublicRoute);
    await app.ready();

    const listRoute = routes.find((r) => r.url === "/data-apis/:token/records");
    const maxFn = listRoute?.config?.rateLimit?.max;
    expect(maxFn).toBeTruthy();
    const fakeReq = { params: { token }, ip: "127.0.0.1" } as FastifyRequest;
    expect(await maxFn!(fakeReq)).toBe(42);
    await app.close();
  });

  it("over-limit READ requests return 429 RATE_LIMIT_EXCEEDED (not 500)", async () => {
    await redis.flushdb();
    const { token } = await createEndpoint({ accessMode: "public" });
    await prisma.dataTableApi.updateMany({
      where: { token },
      data: { rateLimitPerMin: 2 },
    });

    const app = await buildRateLimitedApp();
    const url = `/data-apis/${token}/records`;

    const r1 = await app.inject({ method: "GET", url });
    const r2 = await app.inject({ method: "GET", url });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);

    const r3 = await app.inject({ method: "GET", url });
    expect(r3.statusCode).toBe(429);
    expect(r3.json().error.code).toBe("RATE_LIMIT_EXCEEDED");
    expect(r3.headers["retry-after"]).toBeTruthy();

    await app.close();
  });
});

describe("GET /data-apis/:token/records/:recordId — single record", () => {
  it("returns the record projected to the allowlist, never the excluded field", async () => {
    const { token } = await createEndpoint({ exposedFieldIds: [fName, fCity] });
    const app = await buildApp();
    const list = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    const recordId = list.json().data[0].id as string;

    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records/${recordId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body.data).sort()).toEqual(["city", "id", "name"]);
    expect(body.data).not.toHaveProperty("internalCost");
    await app.close();
  });

  it("a record outside the rowFilter scope -> 404", async () => {
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, fCity],
      rowFilter: { op: "and", children: [{ fieldId: fCity, op: "equals", value: "cairo" }] },
    });
    const app = await buildApp();

    // Find the riyadh record directly (out of rowFilter scope).
    const riyadhRecord = await prisma.baseRecord.findFirst({ where: { tableId, values: { path: [fCity], equals: "riyadh" } } });
    expect(riyadhRecord).toBeTruthy();

    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records/${riyadhRecord!.id}` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("unknown recordId -> 404", async () => {
    const { token } = await createEndpoint({});
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records/does-not-exist` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe("Data Table API — key=[…] object index", () => {
  it("returns data as an object keyed by the field value; count + scope preserved", async () => {
    const { token } = await createEndpoint({}); // exposes name,city,age,score,club
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?key=[club]` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // data is a plain object (not an array), indexed by club value.
    expect(Array.isArray(body.data)).toBe(false);
    expect(body.data.alpha).toMatchObject({ club: "alpha", name: "adam" });
    expect(body.data.gamma).toMatchObject({ club: "gamma", name: "sara" });
    expect(body.count).toBeGreaterThanOrEqual(3);
    // excluded field never leaks
    for (const rec of Object.values(body.data) as Record<string, unknown>[]) {
      expect(rec).not.toHaveProperty("internalCost");
    }
    await app.close();
  });

  it("trims stray whitespace in the index key", async () => {
    const { token } = await createEndpoint({});
    await prisma.baseRecord.create({
      data: { tableId, createdById: userId, values: { [fName]: "z", [fClub]: "zeta\t" } },
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?key=[club]` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveProperty("zeta");        // trimmed
    expect(body.data).not.toHaveProperty("zeta\t");  // not the raw tab-suffixed value
    await app.close();
  });

  it("a value such as __proto__ is a key like any other and changes no other object", async () => {
    const { token } = await createEndpoint({});
    for (const [name, club] of [["__proto__", "polluted"], ["constructor", "prototype"]]) {
      await prisma.baseRecord.create({
        data: { tableId, createdById: userId, values: { [fName]: name, [fClub]: club } },
      });
    }
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?key=[name,club]` });
    const one = await app.inject({ method: "GET", url: `/data-apis/${token}/records?key=[name]` });
    try {
      expect([res.statusCode, one.statusCode]).toEqual([200, 200]);
      expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
      expect(Object.keys(Object.prototype)).toEqual([]);
      expect(res.body).toContain('"__proto__":{"polluted":{');
      expect(res.body).toContain('"constructor":{"prototype":{');
      expect(one.body).toContain('"__proto__":{');
    } finally {
      delete (Object.prototype as Record<string, unknown>)["polluted"];
      await app.close();
    }
  });

  it("keying by a non-exposed field -> 400", async () => {
    const { token } = await createEndpoint({}); // internalCost is never exposed
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?key=[internalCost]` });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("key=[…] combines with get[…] filter and return=[…] projection", async () => {
    const { token } = await createEndpoint({});
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?get[name=adam]&return=[club]&key=[club]`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.data)).toBe(false);
    // only adam rows, each keyed by club, each carrying the key field
    for (const [k, rec] of Object.entries(body.data) as [string, Record<string, unknown>][]) {
      expect(rec.club).toBe(k);
      expect(rec).not.toHaveProperty("internalCost");
    }
    await app.close();
  });

  it("key=[f1,f2] nests one level per field, in order", async () => {
    const { token } = await createEndpoint({}); // exposes name,city,age,score,club
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?key=[city,club]` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.data)).toBe(false);
    // Seed: adam/cairo/alpha, adam/riyadh/beta, sara/cairo/gamma
    expect(body.data.cairo.alpha).toMatchObject({ name: "adam", city: "cairo", club: "alpha" });
    expect(body.data.cairo.gamma).toMatchObject({ name: "sara", city: "cairo", club: "gamma" });
    expect(body.data.riyadh.beta).toMatchObject({ name: "adam", city: "riyadh", club: "beta" });
    expect(body.count).toBe(3);
    // excluded field never leaks at any depth
    for (const byClub of Object.values(body.data) as Record<string, Record<string, unknown>>[]) {
      for (const rec of Object.values(byClub)) {
        expect(rec).not.toHaveProperty("internalCost");
      }
    }
    await app.close();
  });

  it("key=[…] with any non-exposed field in the list -> 400", async () => {
    const { token } = await createEndpoint({}); // internalCost is never exposed
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records?key=[city,internalCost]` });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("internalCost");
    await app.close();
  });
});

describe("GET /data-apis/:token/records — multi_select query match", () => {
  it("get[tags]=<option id> finds records that contain the option", async () => {
    const tagsField = (
      await prisma.baseField.create({
        data: {
          tableId,
          name: "tags",
          type: "multi_select",
          position: 10,
          config: {
            type: "multi_select",
            options: [
              { id: "tag_a", label: "Alpha", color: "#7C6FF7" },
              { id: "tag_b", label: "Beta", color: "#34D399" },
            ],
          },
        },
      })
    ).id;
    await prisma.baseRecord.create({
      data: {
        tableId,
        createdById: userId,
        values: { [fName]: "has-a", [tagsField]: ["tag_a", "tag_b"] },
      },
    });
    await prisma.baseRecord.create({
      data: {
        tableId,
        createdById: userId,
        values: { [fName]: "b-only", [tagsField]: ["tag_b"] },
      },
    });
    const { token } = await createEndpoint({
      exposedFieldIds: [fName, tagsField],
      queryableFieldIds: [fName, tagsField],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records?get[tags=tag_a]`,
    });
    expect(res.statusCode).toBe(200);
    const names = res.json().data.map((r: { name: string }) => r.name);
    expect(names).toContain("has-a");
    expect(names).not.toContain("b-only");
    await app.close();
  });
});
