import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { generateToken, generateApiKey, hashKey } from "../../services/data-table-api/keygen.js";

/**
 * Feature 069, US2/T015 — auth contract for "authenticated" access-mode
 * endpoints: no Bearer -> 401; a valid key -> 200; a REVOKED key -> 401 on
 * the very next call (SC-003). A "public" endpoint needs no key at all.
 */

let wsId: string, tableId: string, userId: string;
let fName: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function createEndpoint(accessMode: "public" | "authenticated"): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Auth test endpoint",
      token,
      accessMode,
      exposedFieldIds: [fName],
      queryableFieldIds: [fName],
      status: "active",
      publicAcknowledgedAt: accessMode === "public" ? new Date() : null,
      createdById: userId,
    },
  });
  return { id: row.id, token: row.token };
}

async function createKey(apiId: string, createdById = userId): Promise<{ secret: string; keyId: string }> {
  const { secret, prefix } = generateApiKey();
  const key = await prisma.dataTableApiKey.create({
    data: { apiId, keyHash: hashKey(secret), keyPrefix: prefix, createdById },
  });
  return { secret, keyId: key.id };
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

  await prisma.baseRecord.create({ data: { tableId, createdById: userId, values: { [fName]: "adam" } } });
});

describe("authenticated endpoint", () => {
  it("no Authorization header -> 401", async () => {
    const { token } = await createEndpoint("authenticated");
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("malformed Authorization header (no Bearer prefix) -> 401", async () => {
    const { token } = await createEndpoint("authenticated");
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: "not-a-bearer-token" },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("invalid key -> 401", async () => {
    const { id, token } = await createEndpoint("authenticated");
    await createKey(id);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: "Bearer wrong-secret" },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("a key ends with the membership of the person who made it -> 401", async () => {
    const { id, token } = await createEndpoint("authenticated");
    const admin = await prisma.user.create({ data: { clerkId: "u2", email: "u2@example.com" } });
    await prisma.workspaceMember.create({ data: { workspaceId: wsId, userId: admin.id, role: "ADMIN", isActive: true } });
    const { secret } = await createKey(id, admin.id);
    const app = await buildApp();
    const read = async () =>
      (await app.inject({ method: "GET", url: `/data-apis/${token}/records`, headers: { authorization: `Bearer ${secret}` } }))
        .statusCode;
    expect(await read()).toBe(200);
    await prisma.workspaceMember.updateMany({ where: { userId: admin.id }, data: { isActive: false } });
    expect(await read()).toBe(401);
    await app.close();
  });

  it("valid key -> 200", async () => {
    const { id, token } = await createEndpoint("authenticated");
    const { secret } = await createKey(id);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.length).toBe(1);
    await app.close();
  });

  it("valid key updates lastUsedAt on the key row", async () => {
    const { id, token } = await createEndpoint("authenticated");
    const { secret, keyId } = await createKey(id);
    const app = await buildApp();
    await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secret}` },
    });
    const keyRow = await prisma.dataTableApiKey.findUnique({ where: { id: keyId } });
    expect(keyRow?.lastUsedAt).not.toBeNull();
    await app.close();
  });

  it("a REVOKED key -> 401 on the very next call (SC-003)", async () => {
    const { id, token } = await createEndpoint("authenticated");
    const { secret, keyId } = await createKey(id);
    const app = await buildApp();

    const before = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(before.statusCode).toBe(200);

    await prisma.dataTableApiKey.update({ where: { id: keyId }, data: { revokedAt: new Date() } });

    const after = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(after.statusCode).toBe(401);
    await app.close();
  });

  it("single-record route also requires the Bearer key", async () => {
    const { id, token } = await createEndpoint("authenticated");
    await createKey(id);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records/some-record-id` });
    expect(res.statusCode).toBe(401);
    await app.close();
  });
});

describe("public endpoint", () => {
  it("200 with no key at all", async () => {
    const { token } = await createEndpoint("public");
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("200 even with a bogus Authorization header (never checked)", async () => {
    const { token } = await createEndpoint("public");
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: "Bearer whatever" },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});
