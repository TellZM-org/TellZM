import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApisRoute from "../data-table-apis.route.js";

/**
 * Feature 069, US3 — "discover endpoints on a shared table".
 *
 * Everyone who can access a table sees ALL endpoints exposing it, including
 * ones other members created (FR-008). A non-accessor gets 403 and never
 * learns the table has endpoints (FR-009, SC-004).
 *
 * Mirrors the US1 create-test harness: a stand-in auth hook that
 * authenticates whoever the test names.
 */

let memberA: string, memberB: string, outsider: string, wsId: string, tableId: string;
let fieldA: string;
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

async function createApiAs(userId: string, name: string): Promise<string> {
  actingUserId = userId;
  const app = await buildApp();
  const res = await app.inject({
    method: "POST",
    url: `/base-tables/${tableId}/apis`,
    payload: {
      name,
      accessMode: "authenticated",
      exposedFieldIds: [fieldA],
      queryableFieldIds: [],
    },
  });
  await app.close();
  return res.json().data.id as string;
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

  memberA = (
    await prisma.user.create({
      data: { clerkId: "user_a", email: "membera@example.com", name: "Member A" },
    })
  ).id;
  memberB = (
    await prisma.user.create({
      data: { clerkId: "user_b", email: "memberb@example.com", name: "Member B" },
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
    data: { workspaceId: wsId, userId: memberA, role: "OWNER", isActive: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: memberB, role: "MEMBER", isActive: true },
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Contacts", createdById: memberA },
  });
  tableId = table.id;

  const fA = await prisma.baseField.create({
    data: { tableId, name: "Name", type: "text", position: 0, config: {} },
  });
  fieldA = fA.id;
});

describe("GET /base-tables/:tableId/apis", () => {
  it("lists endpoints created by BOTH members to any table-accessor, with correct attribution", async () => {
    const idA = await createApiAs(memberA, "A's endpoint");
    const idB = await createApiAs(memberB, "B's endpoint");

    // memberB created none-of-A's-and-only-one-of-their-own, but as a
    // table-accessor they see both (FR-008).
    actingUserId = memberB;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/base-tables/${tableId}/apis` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    const ids = body.data.map((row: { id: string }) => row.id).sort();
    expect(ids).toEqual([idA, idB].sort());

    const rowA = body.data.find((row: { id: string }) => row.id === idA);
    const rowB = body.data.find((row: { id: string }) => row.id === idB);
    expect(rowA.createdBy.id).toBe(memberA);
    expect(rowB.createdBy.id).toBe(memberB);
    await app.close();
  });

  it("member with access but who created nothing still sees all endpoints", async () => {
    const idA = await createApiAs(memberA, "A's endpoint");

    actingUserId = memberB;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/base-tables/${tableId}/apis` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.map((row: { id: string }) => row.id)).toEqual([idA]);
    await app.close();
  });

  it("refuses a non-accessor with 403 — never reveals the table's endpoints", async () => {
    await createApiAs(memberA, "A's endpoint");

    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/base-tables/${tableId}/apis` });
    expect(res.statusCode).toBe(403);
    const body = res.json();
    expect(body.success).toBe(false);
    await app.close();

    const count = await prisma.dataTableApi.count({ where: { tableId } });
    expect(count).toBe(1); // sanity: endpoint really exists, just refused
  });

  it("excludes soft-deleted endpoints", async () => {
    const idA = await createApiAs(memberA, "A's endpoint");
    const idB = await createApiAs(memberB, "B's endpoint");
    await prisma.dataTableApi.update({
      where: { id: idB },
      data: { deletedAt: new Date() },
    });

    actingUserId = memberA;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/base-tables/${tableId}/apis` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.map((row: { id: string }) => row.id)).toEqual([idA]);
    await app.close();
  });
});
