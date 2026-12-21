import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import baseRecordsRoute from "../base-records.route.js";

/**
 * Cross-workspace access control on base records.
 *
 * These routes authenticated the caller and then acted on whatever id was in
 * the URL. getRecord/listRecords/patchRecord/deleteRecord take no userId, so
 * the service layer could not compensate: any signed-in user could read, edit
 * or delete any record in any workspace if they knew its id. Base records back
 * both data tables and spaces.
 *
 * The discriminating test is the OUTSIDER one. A test that only checks "the
 * member can read it" passes just as happily against the unguarded code, so it
 * would prove nothing about the fix.
 */

let insider: string, outsider: string, wsId: string, tableId: string, recordId: string;
let actingUserId = "";

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  // Stand-in for the auth plugin: authenticates whoever the test names, which
  // is precisely the situation the guard has to handle — a real, logged-in
  // user who simply does not belong to this workspace.
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await app.register(baseRecordsRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.baseRecord.deleteMany({});
  await prisma.baseField.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  insider = (await prisma.user.create({
    data: { clerkId: "user_in", email: "insider@example.com", name: "Insider" },
  })).id;
  outsider = (await prisma.user.create({
    data: { clerkId: "user_out", email: "outsider@example.com", name: "Outsider" },
  })).id;

  const company = await prisma.company.create({
    data: { name: "Acme", slug: `acme-${Date.now()}` },
  });
  const ws = await prisma.workspace.create({
    data: { name: "Private", slug: `private-${Date.now()}`, companyId: company.id },
  });
  wsId = ws.id;

  // Only the insider belongs. The outsider is a legitimate account elsewhere.
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: insider, role: "OWNER", isActive: true },
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Secrets", createdById: insider },
  });
  tableId = table.id;
  const record = await prisma.baseRecord.create({
    data: { tableId, values: {}, createdById: insider },
  });
  recordId = record.id;
});

describe("base records — cross-workspace access", () => {
  it("lets a workspace member read a record", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/base-records/${recordId}` });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("refuses a non-member reading a record by id", async () => {
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/base-records/${recordId}` });
    expect(res.statusCode).not.toBe(200);
    await app.close();
  });

  it("refuses a non-member listing a table's records", async () => {
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/base-tables/${tableId}/records` });
    expect(res.statusCode).not.toBe(200);
    await app.close();
  });

  it("refuses a non-member listing via the query form", async () => {
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: `/base-records?sourceKind=custom&sourceId=${tableId}`,
    });
    expect(res.statusCode).not.toBe(200);
    await app.close();
  });

  it("refuses a non-member DELETING a record", async () => {
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: `/base-records/${recordId}` });
    expect(res.statusCode).not.toBe(200);
    await app.close();

    // The row must still be there — a refused request must not have side effects.
    const still = await prisma.baseRecord.findUnique({ where: { id: recordId } });
    expect(still?.deletedAt ?? null).toBeNull();
  });

  it("lets a workspace member bulk-create records (sourceId body — CSV import path)", async () => {
    actingUserId = insider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/base-records/bulk",
      // Exactly the shape the web importer sends: the table id is `sourceId`,
      // NOT `tableId`. The membership guard must resolve the workspace from it.
      payload: {
        sourceKind: "custom",
        sourceId: tableId,
        operations: [{ op: "create", values: {} }],
      },
    });
    expect(res.statusCode).toBe(200);
    // The record actually landed — proves the guard let the write through, not
    // merely that it returned 200.
    const count = await prisma.baseRecord.count({ where: { tableId } });
    expect(count).toBe(2); // the beforeEach seed + the one just created
    await app.close();
  });

  it("refuses a non-member bulk-writing to a table and creates nothing", async () => {
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/base-records/bulk",
      payload: {
        sourceKind: "custom",
        sourceId: tableId,
        operations: [{ op: "create", values: {} }],
      },
    });
    expect(res.statusCode).not.toBe(200);
    const count = await prisma.baseRecord.count({ where: { tableId } });
    expect(count).toBe(1); // only the beforeEach seed — the outsider's op never ran
    await app.close();
  });

  it("does not reveal whether an id exists in another workspace", async () => {
    actingUserId = outsider;
    const app = await buildApp();
    const real = await app.inject({ method: "GET", url: `/base-records/${recordId}` });
    const fake = await app.inject({ method: "GET", url: "/base-records/does-not-exist-at-all" });
    // Same status either way, so the endpoint cannot be used to probe for ids.
    expect(real.statusCode).toBe(fake.statusCode);
    await app.close();
  });
});
