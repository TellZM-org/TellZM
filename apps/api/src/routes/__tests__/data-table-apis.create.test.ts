import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApisRoute from "../data-table-apis.route.js";

/**
 * Feature 069, US1 — "expose a table I have access to".
 *
 * Mirrors base-records.authz.route.test.ts's harness: a stand-in auth hook
 * that authenticates whoever the test names, so the discriminating case is a
 * real, logged-in workspace outsider — not an unauthenticated request.
 */

let insider: string, outsider: string, wsId: string, tableId: string;
let fieldA: string, fieldB: string, fieldC: string;
let actingUserId = "";

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await app.register(dataTableApisRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.dataTableApiAccessLog.deleteMany({});
  await prisma.dataTableApiKey.deleteMany({});
  await prisma.dataTableApi.deleteMany({});
  await prisma.baseField.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  insider = (
    await prisma.user.create({
      data: { clerkId: "user_in", email: "insider@example.com", name: "Insider" },
    })
  ).id;
  outsider = (
    await prisma.user.create({
      data: { clerkId: "user_out", email: "outsider@example.com", name: "Outsider" },
    })
  ).id;

  const company = await prisma.company.create({
    data: { name: "Acme", slug: `acme-${Date.now()}` },
  });
  const ws = await prisma.workspace.create({
    data: { name: "Private", slug: `private-${Date.now()}`, companyId: company.id },
  });
  wsId = ws.id;

  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: insider, role: "OWNER", isActive: true },
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Contacts", createdById: insider },
  });
  tableId = table.id;

  const fA = await prisma.baseField.create({
    data: { tableId, name: "Name", type: "text", position: 0, config: {} },
  });
  const fB = await prisma.baseField.create({
    data: { tableId, name: "Email", type: "text", position: 1, config: {} },
  });
  const fC = await prisma.baseField.create({
    data: { tableId, name: "Secret", type: "text", position: 2, config: {} },
  });
  fieldA = fA.id;
  fieldB = fB.id;
  fieldC = fC.id;
});

describe("POST /base-tables/:tableId/apis", () => {
  it("member WITH access creates a published endpoint attributed to them", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Contacts feed",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA, fieldB],
        queryableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.status).toBe("active");
    expect(body.data.token).toEqual(expect.any(String));
    expect(body.data.token.length).toBeGreaterThan(10);
    expect(body.data.createdBy.id).toBe(insider);
    expect(body.data.tableId).toBe(tableId);
    expect(body.data.endpointUrl).toContain(body.data.token);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id: body.data.id } });
    expect(row?.createdById).toBe(insider);
  });

  it("member WITHOUT access is refused with 403 — table is never exposed", async () => {
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Should not exist",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
      },
    });
    expect(res.statusCode).toBe(403);
    await app.close();

    const count = await prisma.dataTableApi.count({ where: { tableId } });
    expect(count).toBe(0);
  });

  it("400s when exposedFieldIds is empty", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Empty allowlist",
        accessMode: "authenticated",
        exposedFieldIds: [],
        queryableFieldIds: [],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s when exposedFieldIds contains a field id not on the table", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Foreign field",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA, "not-a-real-field-id"],
        queryableFieldIds: [],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s when queryableFieldIds is not a subset of exposedFieldIds", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Bad subset",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [fieldB],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("public without publicAcknowledged: created but not reachable (publicAcknowledgedAt null)", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Public feed",
        accessMode: "public",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.data.publicAcknowledged).toBe(false);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id: body.data.id } });
    expect(row?.publicAcknowledgedAt).toBeNull();
  });

  it("public WITH publicAcknowledged:true is reachable (publicAcknowledgedAt set)", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Public feed ack",
        accessMode: "public",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        publicAcknowledged: true,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.data.publicAcknowledged).toBe(true);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id: body.data.id } });
    expect(row?.publicAcknowledgedAt).not.toBeNull();
  });
});

describe("GET /data-table-apis/:id", () => {
  async function createApi(): Promise<string> {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Fetchable",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA, fieldC],
        queryableFieldIds: [fieldA],
      },
    });
    await app.close();
    return res.json().data.id as string;
  }

  it("returns the config to a table-accessor", async () => {
    const id = await createApi();
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-table-apis/${id}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.id).toBe(id);
    expect(body.data.exposedFieldIds).toEqual([fieldA, fieldC]);
    await app.close();
  });

  it("refuses a non-accessor with 403/404", async () => {
    const id = await createApi();
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/data-table-apis/${id}` });
    expect([403, 404]).toContain(res.statusCode);
    await app.close();
  });
});
