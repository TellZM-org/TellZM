import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import { generateToken } from "../../services/data-table-api/keygen.js";

/**
 * Feature 071, US4 (T019) — discover / govern / audit writes.
 *
 * Governance parity is verified via existing `resolveEndpoint` /
 * `resolveWriteEndpoint` gates (no new governance code). Write logging and
 * usage extension are what this story adds.
 */

let wsId: string, tableId: string, userId: string, memberUserId: string;
let fName: string, fCity: string;

async function buildPublicApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

let actingUserId: string | null = null;

async function buildManageApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
  });
  await app.register(dataTableApisRoute);
  await app.ready();
  return app;
}

async function createEndpoint(opts: {
  writeOperations?: string[];
  writableFieldIds?: string[];
  status?: "active" | "disabled";
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Write govern endpoint",
      token,
      accessMode: "public",
      exposedFieldIds: [fName, fCity],
      queryableFieldIds: [fName],
      status: opts.status ?? "active",
      publicAcknowledgedAt: new Date(),
      writeOperations: opts.writeOperations ?? ["create", "update", "delete"],
      writableFieldIds: opts.writableFieldIds ?? [fName, fCity],
      requiredWritableFieldIds: [fName],
      anonymousWriteAcknowledgedAt: new Date(),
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
  memberUserId = (
    await prisma.user.create({ data: { clerkId: "u3", email: "u3@example.com", name: "U3" } })
  ).id;
  const company = await prisma.company.create({ data: { name: "Acme", slug: `acme-${Date.now()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}-${Math.random()}`, companyId: company.id },
  });
  wsId = ws.id;
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId, role: "OWNER", isActive: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: memberUserId, role: "MEMBER", isActive: true },
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "People", createdById: userId },
  });
  tableId = table.id;
  fName = (
    await prisma.baseField.create({
      data: { tableId, name: "name", type: "text", position: 0, config: {} },
    })
  ).id;
  fCity = (
    await prisma.baseField.create({
      data: { tableId, name: "city", type: "text", position: 1, config: {} },
    })
  ).id;
});

describe("write governance parity (T019)", () => {
  it("disabling the endpoint refuses the next write with 404", async () => {
    const { id, token } = await createEndpoint({});
    const app = await buildPublicApp();

    const ok = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah" },
    });
    expect(ok.statusCode).toBe(201);

    await prisma.dataTableApi.update({ where: { id }, data: { status: "disabled" } });

    const refused = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "blocked", city: "riyadh" },
    });
    expect(refused.statusCode).toBe(404);
    await app.close();
  });

  it("removing an operation from writeOperations refuses that write with 404", async () => {
    const { id, token } = await createEndpoint({ writeOperations: ["create", "update", "delete"] });
    const app = await buildPublicApp();

    const created = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah" },
    });
    expect(created.statusCode).toBe(201);
    const recordId = (created.json() as { data: { id: string } }).data.id;

    await prisma.dataTableApi.update({
      where: { id },
      data: { writeOperations: ["create"] },
    });

    const updateRefused = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${recordId}`,
      payload: { city: "dammam" },
    });
    expect(updateRefused.statusCode).toBe(404);

    const deleteRefused = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${recordId}`,
    });
    expect(deleteRefused.statusCode).toBe(404);
    await app.close();
  });

  it("soft-deleted backing table refuses writes with 404", async () => {
    const { token } = await createEndpoint({});
    const app = await buildPublicApp();

    const ok = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah" },
    });
    expect(ok.statusCode).toBe(201);

    await prisma.baseTable.update({ where: { id: tableId }, data: { deletedAt: new Date() } });

    const refused = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "blocked", city: "riyadh" },
    });
    expect(refused.statusCode).toBe(404);
    await app.close();
  });

  it("creator who lost table access refuses writes with 404", async () => {
    const { token } = await createEndpoint({});
    const app = await buildPublicApp();

    const ok = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah" },
    });
    expect(ok.statusCode).toBe(201);

    // Drive resolveEndpoint's canAccessTable gate: creator membership inactive.
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: wsId, userId } },
      data: { isActive: false },
    });

    const refused = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "blocked", city: "riyadh" },
    });
    expect(refused.statusCode).toBe(404);
    await app.close();
  });
});

describe("write logging on accepted writes (T019/T020)", () => {
  it("N accepted writes bump writeCount, set lastWriteAt, and log operation+recordId", async () => {
    const { id, token } = await createEndpoint({});
    const app = await buildPublicApp();

    const before = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(before.writeCount).toBe(0);
    expect(before.lastWriteAt).toBeNull();

    const createRes = await app.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah" },
    });
    expect(createRes.statusCode).toBe(201);
    const recordId = (createRes.json() as { data: { id: string } }).data.id;

    const updateRes = await app.inject({
      method: "PATCH",
      url: `/data-apis/${token}/records/${recordId}`,
      payload: { city: "riyadh" },
    });
    expect(updateRes.statusCode).toBe(200);

    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/data-apis/${token}/records/${recordId}`,
    });
    expect(deleteRes.statusCode).toBe(200);

    const after = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(after.writeCount).toBe(3);
    expect(after.lastWriteAt).not.toBeNull();

    const logs = await prisma.dataTableApiAccessLog.findMany({
      where: { apiId: id },
      orderBy: { at: "asc" },
    });
    expect(logs.length).toBe(3);
    expect(logs[0]!.operation).toBe("create");
    expect(logs[0]!.recordId).toBe(recordId);
    expect(logs[0]!.outcome).toBe("ok");
    expect(logs[1]!.operation).toBe("update");
    expect(logs[1]!.recordId).toBe(recordId);
    expect(logs[1]!.outcome).toBe("ok");
    expect(logs[2]!.operation).toBe("delete");
    expect(logs[2]!.recordId).toBe(recordId);
    expect(logs[2]!.outcome).toBe("ok");

    await app.close();
  });
});

describe("GET /data-table-apis/:id/usage — write metrics (T019/T021)", () => {
  it("owner sees writeCount, lastWriteAt, and recent write log rows (with ip)", async () => {
    const { id, token } = await createEndpoint({});
    const publicApp = await buildPublicApp();
    const createRes = await publicApp.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah" },
    });
    expect(createRes.statusCode).toBe(201);
    const recordId = (createRes.json() as { data: { id: string } }).data.id;
    await publicApp.close();

    actingUserId = userId;
    const manageApp = await buildManageApp();
    const res = await manageApp.inject({
      method: "GET",
      url: `/data-table-apis/${id}/usage`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      success: boolean;
      data: {
        writeCount: number;
        lastWriteAt: string | null;
        recent: Array<{
          operation?: string | null;
          recordId?: string | null;
          outcome: string;
          ip?: string | null;
        }>;
      };
    };
    expect(body.success).toBe(true);
    expect(body.data.writeCount).toBe(1);
    expect(body.data.lastWriteAt).not.toBeNull();
    expect(Array.isArray(body.data.recent)).toBe(true);
    expect(body.data.recent.length).toBeGreaterThanOrEqual(1);
    const writeRow = body.data.recent.find((r) => r.operation === "create");
    expect(writeRow).toBeDefined();
    expect(writeRow!.recordId).toBe(recordId);
    expect(writeRow!.outcome).toBe("ok");
    expect(writeRow).toHaveProperty("ip");
    await manageApp.close();
  });

  it("table-accessor who is NOT owner/admin sees write counts but no log rows (no ip leak)", async () => {
    const { id, token } = await createEndpoint({});
    const publicApp = await buildPublicApp();
    await publicApp.inject({
      method: "POST",
      url: `/data-apis/${token}/records`,
      payload: { name: "nova", city: "jeddah" },
    });
    await publicApp.close();

    actingUserId = memberUserId;
    const manageApp = await buildManageApp();
    const res = await manageApp.inject({
      method: "GET",
      url: `/data-table-apis/${id}/usage`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      success: boolean;
      data: {
        writeCount: number;
        lastWriteAt: string | null;
        recent: unknown[];
      };
    };
    expect(body.success).toBe(true);
    expect(body.data.writeCount).toBe(1);
    expect(body.data.lastWriteAt).not.toBeNull();
    expect(Array.isArray(body.data.recent)).toBe(true);
    expect(body.data.recent.length).toBe(0);
    await manageApp.close();
  });
});
