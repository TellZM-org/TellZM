import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { generateToken, generateApiKey, hashKey } from "../../services/data-table-api/keygen.js";
import { strongEtagForJsonBody } from "../../services/data-table-api/data-table-api-edge-cache.js";

let wsId: string, tableId: string, userId: string, fName: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function createEndpoint(opts: {
  accessMode?: "public" | "authenticated";
  edgeCacheSeconds?: number | null;
  writeOperations?: string[];
  anonymousWriteAcknowledgedAt?: Date | null;
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const writeOps = opts.writeOperations ?? [];
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "edge cache ep",
      token,
      accessMode: opts.accessMode ?? "public",
      exposedFieldIds: [fName],
      queryableFieldIds: [fName],
      status: "active",
      publicAcknowledgedAt: opts.accessMode === "authenticated" ? null : new Date(),
      edgeCacheSeconds: opts.edgeCacheSeconds === undefined ? null : opts.edgeCacheSeconds,
      writeOperations: writeOps,
      writableFieldIds: writeOps.length > 0 ? [fName] : [],
      anonymousWriteAcknowledgedAt:
        opts.anonymousWriteAcknowledgedAt === undefined
          ? writeOps.length > 0
            ? new Date()
            : null
          : opts.anonymousWriteAcknowledgedAt,
      createdById: userId,
    },
  });
  return { id: row.id, token: row.token };
}

async function createKey(apiId: string): Promise<string> {
  const { secret, prefix } = generateApiKey();
  await prisma.dataTableApiKey.create({
    data: { apiId, keyHash: hashKey(secret), keyPrefix: prefix, createdById: userId },
  });
  return secret;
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

  userId = (await prisma.user.create({ data: { clerkId: "u1", email: "u1@ex.com", name: "U1" } })).id;
  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}-${Math.random()}`, companyId: company.id },
  });
  wsId = ws.id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId, role: "OWNER", isActive: true } });
  const table = await prisma.baseTable.create({ data: { workspaceId: wsId, name: "T", createdById: userId } });
  tableId = table.id;
  fName = (await prisma.baseField.create({ data: { tableId, name: "name", type: "text", position: 0, config: {} } })).id;
  await prisma.baseRecord.create({ data: { tableId, createdById: userId, values: { [fName]: "one" } } });
});

describe("data-table API edge (CDN) cache headers", () => {
  it("public endpoint with edgeCacheSeconds=120 returns public Cache-Control and ETag", async () => {
    const { token } = await createEndpoint({ edgeCacheSeconds: 120 });
    const app = await buildApp();

    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=120, s-maxage=120");
    expect(res.headers["etag"]).toBeDefined();
    expect(res.headers["vary"]).toBe("Accept-Encoding");
    const body = res.json();
    expect(res.headers["etag"]).toBe(strongEtagForJsonBody(body));

    await app.close();
  });

  it("If-None-Match matching ETag returns 304 with empty body", async () => {
    const { token } = await createEndpoint({ edgeCacheSeconds: 120 });
    const app = await buildApp();

    const first = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    const etag = first.headers["etag"] as string;

    const second = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { "if-none-match": etag },
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
    expect(second.headers["cache-control"]).toBe("public, max-age=120, s-maxage=120");
    expect(second.headers["etag"]).toBe(etag);

    await app.close();
  });

  it("authenticated endpoint with edgeCacheSeconds set stays no-store", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated", edgeCacheSeconds: 120 });
    const secret = await createKey(id);
    const app = await buildApp();

    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["etag"]).toBeUndefined();

    await app.close();
  });

  it("edgeCacheSeconds unset or 0 uses no-store", async () => {
    const app = await buildApp();
    const { token: off } = await createEndpoint({ edgeCacheSeconds: 0 });
    const { token: unset } = await createEndpoint({ edgeCacheSeconds: null });

    const r0 = await app.inject({ method: "GET", url: `/data-apis/${off}/records` });
    expect(r0.headers["cache-control"]).toBe("no-store");

    const r1 = await app.inject({ method: "GET", url: `/data-apis/${unset}/records` });
    expect(r1.headers["cache-control"]).toBe("no-store");

    await app.close();
  });

  it("write and delete responses stay no-store even when edge cache is enabled", async () => {
    const { token } = await createEndpoint({
      edgeCacheSeconds: 120,
      writeOperations: ["create", "delete"],
    });
    const app = await buildApp();

    const createRes = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "new" },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.headers["cache-control"]).toBe("no-store");

    const recordId = createRes.json().data.id as string;
    const delRes = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${recordId}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.headers["cache-control"]).toBe("no-store");

    await app.close();
  });
});
