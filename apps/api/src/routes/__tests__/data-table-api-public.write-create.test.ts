import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { generateToken, generateApiKey, hashKey } from "../../services/data-table-api/keygen.js";
import type { QuotaRedis } from "../../services/data-table-api/daily-write-quota.js";

/**
 * Feature 071, US1 — exposed create (write-api.md contract tests 1–4).
 *
 * Security-critical: a NON-writable field (`internalCost`) must never be
 * accepted or persisted. Write auth / operation gating must refuse without
 * leaking endpoint state.
 */

let wsId: string, tableId: string, userId: string;
let fName: string, fCity: string, fAge: string, fSecret: string;

function makeFakeRedis(): Redis {
  const keys = new Map<string, number>();
  const fake: QuotaRedis = {
    async incr(key: string) {
      const next = (keys.get(key) ?? 0) + 1;
      keys.set(key, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async decr(key: string) {
      const next = (keys.get(key) ?? 0) - 1;
      keys.set(key, next);
      return next;
    },
  };
  // Test double — only the QuotaRedis methods are exercised.
  return fake as Redis;
}

async function buildApp(redis: Redis = makeFakeRedis()) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function createEndpoint(opts: {
  accessMode?: "public" | "authenticated";
  writeOperations?: string[];
  writableFieldIds?: string[];
  requiredWritableFieldIds?: string[];
  anonymousWriteAcknowledgedAt?: Date | null;
  publicAcknowledgedAt?: Date | null;
  dailyWriteQuota?: number | null;
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Write create endpoint",
      token,
      accessMode: opts.accessMode ?? "public",
      exposedFieldIds: [fName, fCity, fAge],
      queryableFieldIds: [fName],
      status: "active",
      publicAcknowledgedAt:
        opts.publicAcknowledgedAt === undefined
          ? opts.accessMode === "authenticated"
            ? null
            : new Date()
          : opts.publicAcknowledgedAt,
      writeOperations: opts.writeOperations ?? ["create"],
      writableFieldIds: opts.writableFieldIds ?? [fName, fCity, fAge],
      requiredWritableFieldIds: opts.requiredWritableFieldIds ?? [fName],
      anonymousWriteAcknowledgedAt:
        opts.anonymousWriteAcknowledgedAt === undefined
          ? opts.accessMode === "authenticated"
            ? null
            : new Date()
          : opts.anonymousWriteAcknowledgedAt,
      dailyWriteQuota: opts.dailyWriteQuota ?? null,
      createdById: userId,
    },
  });
  return { id: row.id, token: row.token };
}

async function createKey(apiId: string): Promise<{ secret: string }> {
  const { secret, prefix } = generateApiKey();
  await prisma.dataTableApiKey.create({
    data: { apiId, keyHash: hashKey(secret), keyPrefix: prefix, createdById: userId },
  });
  return { secret };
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

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "People", createdById: userId },
  });
  tableId = table.id;

  fName = (await prisma.baseField.create({ data: { tableId, name: "name", type: "text", position: 0, config: {} } })).id;
  fCity = (await prisma.baseField.create({ data: { tableId, name: "city", type: "text", position: 1, config: {} } })).id;
  fAge = (await prisma.baseField.create({ data: { tableId, name: "age", type: "number", position: 2, config: {} } })).id;
  fSecret = (
    await prisma.baseField.create({
      data: { tableId, name: "internalCost", type: "number", position: 3, config: {} },
    })
  ).id;
});

describe("POST /data-apis/:token/records — field-scope on create", () => {
  it("valid create → 201 {data:{id}} and only writable fields are persisted", async () => {
    const { token } = await createEndpoint({
      writableFieldIds: [fName, fCity, fAge],
    });
    const app = await buildApp();
    const before = await prisma.baseRecord.count({ where: { tableId } });

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah", age: 28 },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json() as { data: { id: string } };
    expect(typeof body.data.id).toBe("string");
    expect(body.data.id.length).toBeGreaterThan(0);

    const row = await prisma.baseRecord.findUnique({ where: { id: body.data.id } });
    expect(row).not.toBeNull();
    const values = (row?.values ?? {}) as Record<string, unknown>;
    expect(values[fName]).toBe("nova");
    expect(values[fCity]).toBe("jeddah");
    expect(values[fAge]).toBe(28);
    expect(values).not.toHaveProperty(fSecret);
    expect(await prisma.baseRecord.count({ where: { tableId } })).toBe(before + 1);
    await app.close();
  });

  it("a choice sent by its name is stored as the choice, on create and on change", async () => {
    const choices = [{ id: "opt_tree", label: "Tree" }, { id: "opt_herb", label: "Herb" }];
    const [fKind, fUses] = await Promise.all(
      (["select", "multi_select"] as const).map(async (type, i) => (await prisma.baseField.create({
        data: { tableId, name: type, type, position: 4 + i, config: { type, options: choices } },
      })).id),
    ) as [string, string];
    const { token } = await createEndpoint({ writableFieldIds: [fName, fKind, fUses], writeOperations: ["create", "update"] });
    const app = await buildApp();
    const made = await app.inject({
      method: "POST", url: `/data-apis/${token}/records`,
      payload: { name: "Birch", select: "Tree", multi_select: ["Herb", "opt_tree"] },
    });
    expect(made.statusCode).toBe(201);
    const id = made.json().data.id as string;
    const values = async () => (await prisma.baseRecord.findUniqueOrThrow({ where: { id } })).values;
    expect(await values()).toEqual({ [fName]: "Birch", [fKind]: "opt_tree", [fUses]: ["opt_herb", "opt_tree"] });
    const changed = await app.inject({ method: "PATCH", url: `/data-apis/${token}/records/${id}`, payload: { select: "Herb" } });
    expect(changed.statusCode).toBe(200);
    expect(await values()).toMatchObject({ [fKind]: "opt_herb" });
    await app.close();
  });

  it("non-writable field (internalCost) → 400, no row created", async () => {
    const { token } = await createEndpoint({
      writableFieldIds: [fName, fCity, fAge],
    });
    const app = await buildApp();
    const before = await prisma.baseRecord.count({ where: { tableId } });

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah", age: 28, internalCost: 9999 },
    });

    expect(res.statusCode).toBe(400);
    expect(await prisma.baseRecord.count({ where: { tableId } })).toBe(before);
    await app.close();
  });
});

describe("POST /data-apis/:token/records — required + type", () => {
  it("missing required field → 400, no row", async () => {
    const { token } = await createEndpoint({
      requiredWritableFieldIds: [fName],
      writableFieldIds: [fName, fCity, fAge],
    });
    const app = await buildApp();
    const before = await prisma.baseRecord.count({ where: { tableId } });

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { city: "jeddah", age: 28 },
    });

    expect(res.statusCode).toBe(400);
    expect(await prisma.baseRecord.count({ where: { tableId } })).toBe(before);
    await app.close();
  });

  it("type-invalid value → 400, no row", async () => {
    const { token } = await createEndpoint({
      writableFieldIds: [fName, fCity, fAge],
      requiredWritableFieldIds: [fName],
    });
    const app = await buildApp();
    const before = await prisma.baseRecord.count({ where: { tableId } });

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah", age: "not-a-number" },
    });

    expect(res.statusCode).toBe(400);
    expect(await prisma.baseRecord.count({ where: { tableId } })).toBe(before);
    await app.close();
  });
});

describe("POST /data-apis/:token/records — operation gating", () => {
  it("create on a create-disabled endpoint → 404", async () => {
    const { token } = await createEndpoint({
      writeOperations: ["update"],
      writableFieldIds: [fName, fCity, fAge],
    });
    const app = await buildApp();
    const before = await prisma.baseRecord.count({ where: { tableId } });

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah", age: 28 },
    });

    expect(res.statusCode).toBe(404);
    expect(await prisma.baseRecord.count({ where: { tableId } })).toBe(before);
    await app.close();
  });
});

describe("POST /data-apis/:token/records — write auth", () => {
  it("authenticated endpoint, no Bearer → 401", async () => {
    const { token } = await createEndpoint({
      accessMode: "authenticated",
      writeOperations: ["create"],
      writableFieldIds: [fName, fCity, fAge],
    });
    const app = await buildApp();

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah", age: 28 },
    });

    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("authenticated endpoint, valid key → 201", async () => {
    const { id, token } = await createEndpoint({
      accessMode: "authenticated",
      writeOperations: ["create"],
      writableFieldIds: [fName, fCity, fAge],
    });
    const { secret } = await createKey(id);
    const app = await buildApp();

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { name: "nova", city: "jeddah", age: 28 },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json() as { data: { id: string } };
    expect(typeof body.data.id).toBe("string");
    await app.close();
  });

  it("public endpoint without anonymousWriteAcknowledgedAt → write refused (401)", async () => {
    const { token } = await createEndpoint({
      accessMode: "public",
      writeOperations: ["create"],
      writableFieldIds: [fName, fCity, fAge],
      anonymousWriteAcknowledgedAt: null,
      publicAcknowledgedAt: new Date(),
    });
    const app = await buildApp();
    const before = await prisma.baseRecord.count({ where: { tableId } });

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah", age: 28 },
    });

    expect(res.statusCode).toBe(401);
    expect(await prisma.baseRecord.count({ where: { tableId } })).toBe(before);
    await app.close();
  });
});

describe("POST /data-apis/:token/records — daily write quota", () => {
  it("Nth create under dailyWriteQuota:N still 201; (N+1)th → 429 QUOTA_EXCEEDED", async () => {
    const { token } = await createEndpoint({
      dailyWriteQuota: 2,
      writableFieldIds: [fName, fCity, fAge],
    });
    const app = await buildApp();

    const first = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "a", city: "x", age: 1 },
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "b", city: "y", age: 2 },
    });
    expect(second.statusCode).toBe(201);

    const before = await prisma.baseRecord.count({ where: { tableId } });
    const third = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "c", city: "z", age: 3 },
    });
    expect(third.statusCode).toBe(429);
    const body = third.json() as { error?: { code?: string } };
    expect(body.error?.code).toBe("QUOTA_EXCEEDED");
    expect(await prisma.baseRecord.count({ where: { tableId } })).toBe(before);
    await app.close();
  });
});
