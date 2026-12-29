// Feature 074 US3 — public formula run API: cache, exposure, rate limit, auth.
import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import formulaRunPublicRoute from "../formula-run-public.route.js";
import formulasRoute from "../formulas.route.js";
import { generateToken } from "../../services/data-table-api/keygen.js";
import { createFormulaApiKeyForTests } from "../../services/formula/formula-api-key.service.js";
import { createRecord } from "../../services/base/base-record.service.js";
import { touchTableVersion } from "../../services/base/table-version.js";
import { loadFormulaForRun, runPublishedFormula } from "../../services/formula/formula-run.service.js";
import { purgeFormulaCache } from "../../services/formula/formula.service.js";
import type { FastifyRequest } from "fastify";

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

let editorId = "";
let outsiderId = "";
let wsId = "";
let tableId = "";
let fieldId = "";

async function assignRole(
  memberUserId: string,
  capabilities: Record<string, unknown>,
): Promise<void> {
  const role = await prisma.workspaceRole.create({
    data: {
      workspaceId: wsId,
      name: `role-${memberUserId.slice(0, 6)}-${Date.now()}`,
      capabilities: capabilities as Prisma.InputJsonValue,
    },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: wsId, userId: memberUserId } },
    data: { roleId: role.id },
  });
}

async function buildPublicApp(redis: ReturnType<typeof fakeRedis>) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis as never);
  await app.register(formulaRunPublicRoute);
  await app.ready();
  return app;
}

async function buildMgmtApp(actingUserId: string) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = actingUserId
      ? await prisma.user.findUnique({ where: { id: actingUserId } })
      : null;
  });
  await app.register(formulasRoute);
  await app.ready();
  return app;
}

type FormulaOpts = {
  template?: string;
  declaredInputs?: unknown;
  readsPlatformData?: boolean;
  dataDependencies?: unknown;
  accessMode?: string;
  publicAcknowledgedAt?: Date | null;
  cacheTtlSeconds?: number;
  currentVersion?: number;
};

async function createPublishedFormula(opts: FormulaOpts = {}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const template =
    opts.template ??
    `Hello {{ name }}`;
  const row = await prisma.formula.create({
    data: {
      workspaceId: wsId,
      name: "Run test",
      slug: `run-${Date.now()}`,
      template,
      declaredInputs: opts.declaredInputs ?? [{ key: "name", type: "string", required: true }],
      readsPlatformData: opts.readsPlatformData ?? false,
      dataDependencies: opts.dataDependencies ?? undefined,
      currentVersion: opts.currentVersion ?? 1,
      status: "published",
      accessMode: opts.accessMode ?? "public",
      token,
      publicAcknowledgedAt:
        opts.publicAcknowledgedAt === undefined
          ? opts.accessMode === "authenticated"
            ? null
            : new Date()
          : opts.publicAcknowledgedAt,
      cacheTtlSeconds: opts.cacheTtlSeconds ?? 600,
      ownerId: editorId,
      createdById: editorId,
    },
  });
  return { id: row.id, token: row.token };
}

beforeEach(async () => {
  await prisma.formulaExecutionLog.deleteMany({});
  await prisma.formulaApiKey.deleteMany({});
  await prisma.formulaVersion.deleteMany({});
  await prisma.formula.deleteMany({});
  await prisma.baseRecord.deleteMany({});
  await prisma.baseField.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  editorId = (
    await prisma.user.create({
      data: { clerkId: "formula_editor", email: "editor@example.com", name: "Editor" },
    })
  ).id;
  outsiderId = (
    await prisma.user.create({
      data: { clerkId: "formula_outsider", email: "outsider@example.com", name: "Outsider" },
    })
  ).id;

  const company = await prisma.company.create({
    data: { name: "Acme", slug: `acme-${Date.now()}` },
  });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}`, companyId: company.id },
  });
  wsId = ws.id;

  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: editorId, role: "OWNER", isActive: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: outsiderId, role: "MEMBER", isActive: true },
  });

  await assignRole(editorId, {
    view_formulas: "workspace",
    create_formulas: true,
    edit_formulas: "workspace",
    delete_formulas: "workspace",
  });
  await assignRole(outsiderId, {
    view_formulas: "workspace",
    create_formulas: false,
    edit_formulas: "none",
    delete_formulas: "none",
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Items", createdById: editorId },
  });
  tableId = table.id;
  fieldId = (
    await prisma.baseField.create({
      data: { tableId, name: "label", type: "text", position: 0, config: {} },
    })
  ).id;
  await createRecord(prisma, {
    tableId,
    values: { [fieldId]: "alpha" },
    createdById: editorId,
  });
});

describe("POST /formula-apis/:token/run", () => {
  it("returns 400 VALIDATION_ERROR for missing required variable", async () => {
    const redis = fakeRedis();
    const { token } = await createPublishedFormula();
    const app = await buildPublicApp(redis);

    const res = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: {} },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("returns 400 VALIDATION_ERROR for wrong variable type", async () => {
    const redis = fakeRedis();
    const { token } = await createPublishedFormula();
    const app = await buildPublicApp(redis);

    const res = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: 42 } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("serves a second identical request from cache (X-Cache HIT)", async () => {
    const redis = fakeRedis();
    const { token } = await createPublishedFormula();
    const app = await buildPublicApp(redis);

    const r1 = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "World" } },
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.headers["x-cache"]).toBe("MISS");
    expect(r1.json().cached).toBe(false);

    const r2 = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "World" } },
    });
    expect(r2.headers["x-cache"]).toBe("HIT");
    expect(r2.json().cached).toBe(true);
    expect(r2.json().output).toBe("Hello World");
    await app.close();
  });

  it("invalidates cache when formula version changes", async () => {
    const redis = fakeRedis();
    const { id, token } = await createPublishedFormula({ template: "v1 {{ name }}" });
    const app = await buildPublicApp(redis);

    await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "A" } },
    });
    const hit = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "A" } },
    });
    expect(hit.headers["x-cache"]).toBe("HIT");

    await prisma.formula.update({
      where: { id },
      data: { template: "v2 {{ name }}", currentVersion: 2 },
    });

    const afterVersion = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "A" } },
    });
    expect(afterVersion.headers["x-cache"]).toBe("MISS");
    expect(afterVersion.json().output).toBe("v2 A");
    await app.close();
  });

  it("invalidates cache when a read table's data version changes", async () => {
    const redis = fakeRedis();
    const dataDep = [{ alias: "items", tableId }];
    const template = `{# axon:data ${JSON.stringify(dataDep)} #}Count {{ items | length }}`;
    const { token } = await createPublishedFormula({
      template,
      readsPlatformData: true,
      dataDependencies: dataDep,
      accessMode: "authenticated",
      declaredInputs: [],
    });
    const { secret } = await createFormulaApiKeyForTests(prisma, (
      await prisma.formula.findFirstOrThrow({ where: { token } })
    ).id, editorId);

    const app = await buildPublicApp(redis);
    const auth = { authorization: `Bearer ${secret}` };

    const r1 = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      headers: auth,
      payload: { variables: {} },
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().output).toBe("Count 1");
    expect(r1.headers["x-cache"]).toBe("MISS");

    const hit = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      headers: auth,
      payload: { variables: {} },
    });
    expect(hit.headers["x-cache"]).toBe("HIT");

    await createRecord(prisma, {
      tableId,
      values: { [fieldId]: "beta" },
      createdById: editorId,
    });

    const afterData = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      headers: auth,
      payload: { variables: {} },
    });
    expect(afterData.headers["x-cache"]).toBe("MISS");
    expect(afterData.json().output).toBe("Count 2");
    await app.close();
  });

  it("time-reading formula is TTL-bounded (cached output repeats within TTL)", async () => {
    const redis = fakeRedis();
    const { token } = await createPublishedFormula({
      template: "{{ [1,2,3,4,5,6,7,8,9] | random }}",
      declaredInputs: [],
    });
    const app = await buildPublicApp(redis);

    const r1 = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: {} },
    });
    const r2 = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: {} },
    });
    expect(r1.headers["x-cache"]).toBe("MISS");
    expect(r2.headers["x-cache"]).toBe("HIT");
    expect(r2.json().output).toBe(r1.json().output);
    await app.close();
  });

  it("manual purge forces a cache miss on the next call", async () => {
    const redis = fakeRedis();
    const { id, token } = await createPublishedFormula();
    const app = await buildPublicApp(redis);

    await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "X" } },
    });
    const hit = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "X" } },
    });
    expect(hit.headers["x-cache"]).toBe("HIT");

    await purgeFormulaCache(prisma, editorId, id);

    const afterPurge = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "X" } },
    });
    expect(afterPurge.headers["x-cache"]).toBe("MISS");
    await app.close();
  });

  it("acknowledge-public returns 409 when formula reads platform data (FR-019a)", async () => {
    const dataDep = [{ alias: "items", tableId }];
    const template = `{# axon:data ${JSON.stringify(dataDep)} #}\n{{ items | length }}`;
    const { id } = await createPublishedFormula({
      template,
      readsPlatformData: true,
      dataDependencies: dataDep,
      accessMode: "authenticated",
      declaredInputs: [],
    });

    const mgmt = await buildMgmtApp(editorId);
    const res = await mgmt.inject({
      method: "POST",
      url: `/formulas/${id}/acknowledge-public`,
    });
    expect(res.statusCode).toBe(409);
    await mgmt.close();
  });

  it("public-on-data-reading token is unreachable (404)", async () => {
    const dataDep = [{ alias: "items", tableId }];
    const template = `{# axon:data ${JSON.stringify(dataDep)} #}\nok`;
    const { token } = await createPublishedFormula({
      template,
      readsPlatformData: true,
      dataDependencies: dataDep,
      accessMode: "public",
      publicAcknowledgedAt: new Date(),
      declaredInputs: [],
    });

    const app = await buildPublicApp(fakeRedis());
    const res = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: {} },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("registers per-route rate-limit config", async () => {
    const app = Fastify();
    app.decorate("prisma", prisma);
    const routes: Array<{ url: string; config?: { rateLimit?: unknown } }> = [];
    app.addHook("onRoute", (opts) => {
      routes.push({ url: opts.url, config: opts.config as { rateLimit?: unknown } | undefined });
    });
    await app.register(formulaRunPublicRoute);
    await app.ready();

    const runRoute = routes.find((r) => r.url === "/formula-apis/:token/run");
    expect(runRoute?.config?.rateLimit).toBeTruthy();
    await app.close();
  });

  it("authenticated data-reading run fails closed for caller without table access", async () => {
    const redis = fakeRedis();
    // Table in a workspace the outsider is NOT a member of.
    const otherCompany = await prisma.company.create({
      data: { name: "Other Co", slug: `other-${Date.now()}` },
    });
    const otherWs = await prisma.workspace.create({
      data: { name: "Other WS", slug: `other-ws-${Date.now()}`, companyId: otherCompany.id },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: otherWs.id, userId: editorId, role: "OWNER", isActive: true },
    });
    const otherTable = await prisma.baseTable.create({
      data: { workspaceId: otherWs.id, name: "Secret", createdById: editorId },
    });
    const otherField = await prisma.baseField.create({
      data: { tableId: otherTable.id, name: "x", type: "text", position: 0, config: {} },
    });
    await createRecord(prisma, {
      tableId: otherTable.id,
      values: { [otherField.id]: "secret" },
      createdById: editorId,
    });

    const dataDep = [{ alias: "items", tableId: otherTable.id }];
    const template = `{# axon:data ${JSON.stringify(dataDep)} #}{{ items | length }}`;
    const { token } = await createPublishedFormula({
      template,
      readsPlatformData: true,
      dataDependencies: dataDep,
      accessMode: "authenticated",
      declaredInputs: [],
    });
    const formulaId = (await prisma.formula.findFirstOrThrow({ where: { token } })).id;
    const { secret } = await createFormulaApiKeyForTests(prisma, formulaId, outsiderId);

    const app = await buildPublicApp(redis);
    const res = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { variables: {} },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
    await app.close();
  });

  it("a stored result goes only to people who open the same tables (spec 088)", async () => {
    const redis = fakeRedis();
    const dataDependencies = [{ alias: "items", tableId }];
    const { id, token } = await createPublishedFormula({
      template: `{# axon:data ${JSON.stringify(dataDependencies)} #}{{ items | length }}`,
      readsPlatformData: true,
      dataDependencies,
      accessMode: "authenticated",
      declaredInputs: [],
    });
    const { secret } = await createFormulaApiKeyForTests(prisma, id, outsiderId);
    const app = await buildPublicApp(redis);
    const run = () =>
      app.inject({ method: "POST", url: `/formula-apis/${token}/run`, headers: { authorization: `Bearer ${secret}` }, payload: { variables: {} } });
    const shown = async (callerUserId: string) => {
      const endpoint = await loadFormulaForRun(prisma, id);
      const result = await runPublishedFormula(prisma, endpoint!, {}, { source: "page", callerUserId, redis });
      return "data" in result && result.data && "cacheStatus" in result.data ? [result.data.output, result.data.cacheStatus] : result;
    };

    expect((await run()).statusCode).toBe(200);
    expect(await shown(editorId)).toEqual(["1", "HIT"]);

    // The maker of the key is a guest now, and guests see no tables.
    await prisma.workspaceMember.updateMany({ where: { userId: outsiderId }, data: { role: "GUEST" } });
    expect((await run()).statusCode).toBe(403);
    expect(await shown(outsiderId)).toEqual(["0", "MISS"]);
    expect(await shown(editorId)).toEqual(["1", "HIT"]);
    await app.close();
  });

  it("touchTableVersion bumps BaseTable.updatedAt for cache invalidation", async () => {
    const before = await prisma.baseTable.findUniqueOrThrow({
      where: { id: tableId },
      select: { updatedAt: true },
    });
    await new Promise((r) => setTimeout(r, 5));
    await touchTableVersion(prisma, tableId);
    const after = await prisma.baseTable.findUniqueOrThrow({
      where: { id: tableId },
      select: { updatedAt: true },
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
  });

  it("records execution log on cache hit and miss", async () => {
    const redis = fakeRedis();
    const { id, token } = await createPublishedFormula();
    const app = await buildPublicApp(redis);

    await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "Log" } },
    });
    await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "Log" } },
    });

    await new Promise((r) => setTimeout(r, 100));
    const logs = await prisma.formulaExecutionLog.findMany({
      where: { formulaId: id },
      orderBy: { at: "asc" },
    });
    expect(logs).toHaveLength(2);
    expect(logs[0]?.cache).toBe("miss");
    expect(logs[1]?.cache).toBe("hit");
    await app.close();
  });
});
