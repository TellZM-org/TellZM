import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { generateToken, generateApiKey, hashKey } from "../../services/data-table-api/keygen.js";

/**
 * Feature 071 P1 — counter-safe denial logging on the public write surface.
 *
 * Denied writes must leave an AccessLog row (auth → denied; out-of-scope →
 * not_found) without bumping writeCount/lastWriteAt. Bogus tokens must not
 * flood the log (no apiId ⇒ no row).
 */

let wsId: string, tableId: string, userId: string;
let fStatus: string;
let inScopeId: string, outOfScopeId: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function createEndpoint(opts: {
  accessMode?: "public" | "authenticated";
  writeOperations?: string[];
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Deny-log endpoint",
      token,
      accessMode: opts.accessMode ?? "authenticated",
      exposedFieldIds: [fStatus],
      queryableFieldIds: [fStatus],
      rowFilter: { op: "and", children: [{ fieldId: fStatus, op: "equals", value: "open" }] },
      status: "active",
      publicAcknowledgedAt: opts.accessMode === "public" ? new Date() : null,
      writeOperations: opts.writeOperations ?? ["create", "update", "delete"],
      writableFieldIds: [fStatus],
      requiredWritableFieldIds: [],
      anonymousWriteAcknowledgedAt: opts.accessMode === "public" ? new Date() : null,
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
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId, role: "OWNER", isActive: true },
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Tickets", createdById: userId },
  });
  tableId = table.id;

  fStatus = (
    await prisma.baseField.create({
      data: { tableId, name: "status", type: "text", position: 0, config: {} },
    })
  ).id;

  inScopeId = (
    await prisma.baseRecord.create({
      data: { tableId, values: { [fStatus]: "open" }, createdById: userId },
    })
  ).id;
  outOfScopeId = (
    await prisma.baseRecord.create({
      data: { tableId, values: { [fStatus]: "closed" }, createdById: userId },
    })
  ).id;
});

describe("write denial logging (071 P1)", () => {
  it("401 missing Bearer on authenticated create → AccessLog outcome=denied, writeCount unchanged", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated" });
    const app = await buildApp();

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { status: "open" },
    });
    expect(res.statusCode).toBe(401);

    const api = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(api.writeCount).toBe(0);
    expect(api.lastWriteAt).toBeNull();

    await vi.waitFor(async () => {
      expect(await prisma.dataTableApiAccessLog.count({ where: { apiId: id } })).toBe(1);
    }, { timeout: 5000, interval: 50 });
    const logs = await prisma.dataTableApiAccessLog.findMany({ where: { apiId: id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.outcome).toBe("denied");
    expect(logs[0]!.operation).toBe("create");
    await app.close();
  });

  it("404 out-of-scope PATCH → AccessLog outcome=not_found, writeCount unchanged", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated" });
    const { secret } = await createKey(id);
    const app = await buildApp();

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${outOfScopeId}`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { status: "hacked" },
    });
    expect(res.statusCode).toBe(404);

    const api = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(api.writeCount).toBe(0);
    expect(api.lastWriteAt).toBeNull();

    // The route writes the denial row without waiting for it, so the row can
    // land a moment after the response. Wait for it (seen failing once in a
    // 34-file run on 2026-12-12, passing alone).
    await vi.waitFor(async () => {
      expect(await prisma.dataTableApiAccessLog.count({ where: { apiId: id } })).toBe(1);
    }, { timeout: 5000, interval: 50 });
    const logs = await prisma.dataTableApiAccessLog.findMany({ where: { apiId: id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.outcome).toBe("not_found");
    expect(logs[0]!.operation).toBe("update");
    expect(logs[0]!.recordId).toBe(outOfScopeId);
    await app.close();
  });

  it("404 out-of-scope DELETE → AccessLog outcome=not_found, writeCount unchanged", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated" });
    const { secret } = await createKey(id);
    const app = await buildApp();

    const res = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${outOfScopeId}`,
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(res.statusCode).toBe(404);

    const api = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(api.writeCount).toBe(0);

    // The denial row is written without waiting for it, as in the test above: wait for it, not race it.
    await vi.waitFor(async () => {
      expect(await prisma.dataTableApiAccessLog.count({ where: { apiId: id } })).toBe(1);
    }, { timeout: 5000, interval: 50 });
    const logs = await prisma.dataTableApiAccessLog.findMany({ where: { apiId: id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.outcome).toBe("not_found");
    expect(logs[0]!.operation).toBe("delete");
    expect(logs[0]!.recordId).toBe(outOfScopeId);
    await app.close();
  });

  it("bogus token write → no AccessLog row (no apiId to attach)", async () => {
    const app = await buildApp();
    const before = await prisma.dataTableApiAccessLog.count();

    const res = await app.inject({
      method: "POST",
      url: `/data-apis/not-a-real-token/records`,
      payload: { status: "open" },
    });
    expect(res.statusCode).toBe(404);

    const after = await prisma.dataTableApiAccessLog.count();
    expect(after).toBe(before);
    await app.close();
  });

  it("successful write still bumps writeCount (denial logging must not regress ok path)", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated" });
    const { secret } = await createKey(id);
    const app = await buildApp();

    const res = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${inScopeId}`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { status: "open" },
    });
    expect(res.statusCode).toBe(200);

    const api = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(api.writeCount).toBe(1);
    expect(api.lastWriteAt).not.toBeNull();

    await vi.waitFor(async () => {
      expect(await prisma.dataTableApiAccessLog.count({ where: { apiId: id } })).toBe(1);
    }, { timeout: 5000, interval: 50 });
    const logs = await prisma.dataTableApiAccessLog.findMany({ where: { apiId: id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.outcome).toBe("ok");
    await app.close();
  });
});

describe("DELETE write rate sub-limit (071 P1)", () => {
  it("DELETE route uses its own stricter rate-limit bucket (keyed …:delete)", async () => {
    const app = Fastify();
    app.decorate("prisma", prisma);
    type RateLimitCfg = {
      keyGenerator?: (request: { params?: { token?: string }; ip: string }) => string;
      max?: unknown;
      timeWindow?: string;
    };
    const routes: Array<{
      method: string | string[];
      url: string;
      config?: { rateLimit?: RateLimitCfg };
    }> = [];
    app.addHook("onRoute", (opts) => {
      routes.push({
        method: opts.method,
        url: opts.url,
        config: opts.config as { rateLimit?: RateLimitCfg } | undefined,
      });
    });
    await app.register(dataTableApiPublicRoute);
    await app.ready();

    const isMethod = (r: (typeof routes)[number], m: string) =>
      Array.isArray(r.method) ? r.method.includes(m) : r.method === m;

    const deleteRoute = routes.find(
      (r) => r.url === "/data-apis/:token/records/:recordId" && isMethod(r, "DELETE"),
    );
    const patchRoute = routes.find(
      (r) => r.url === "/data-apis/:token/records/:recordId" && isMethod(r, "PATCH"),
    );
    const postRoute = routes.find(
      (r) => r.url === "/data-apis/:token/records" && isMethod(r, "POST"),
    );

    expect(deleteRoute?.config?.rateLimit).toBeTruthy();
    expect(patchRoute?.config?.rateLimit).toBeTruthy();
    expect(postRoute?.config?.rateLimit).toBeTruthy();

    const fakeReq = { params: { token: "tok" }, ip: "1.2.3.4" };
    const deleteKey = deleteRoute!.config!.rateLimit!.keyGenerator!(fakeReq);
    const patchKey = patchRoute!.config!.rateLimit!.keyGenerator!(fakeReq);
    const postKey = postRoute!.config!.rateLimit!.keyGenerator!(fakeReq);

    expect(deleteKey).toBe("1.2.3.4:tok:delete");
    expect(patchKey).toBe("1.2.3.4:tok:write");
    expect(postKey).toBe("1.2.3.4:tok:write");
    expect(deleteKey).not.toBe(patchKey);

    // Stricter ceilings than the general write bucket (public 20 / auth 120).
    const deleteMax = deleteRoute!.config!.rateLimit!.max;
    expect(typeof deleteMax).toBe("function");
    const publicMax = await (deleteMax as (r: typeof fakeReq) => Promise<number>)(fakeReq);
    // Without a matching token row, fail-closed to the public delete ceiling.
    expect(publicMax).toBeLessThanOrEqual(5);
    expect(publicMax).toBeGreaterThan(0);

    await app.close();
  });
});
