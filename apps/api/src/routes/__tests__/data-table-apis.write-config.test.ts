import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import { generateToken } from "../../services/data-table-api/keygen.js";

/**
 * Feature 071, US2 — write-config management (management-api.md).
 *
 * Create/PATCH persist and validate writeOperations / writableFieldIds /
 * requiredWritableFieldIds / anonymousWriteAcknowledged (VR-1, VR-7).
 * Mirrors data-table-apis.create.test.ts + lifecycle permission harness.
 */

let owner: string, admin: string, member: string, outsider: string;
let wsId: string, tableId: string;
let fieldA: string, fieldB: string, fieldC: string;
/** Reference-type fields — must not be allowlisted as writable (071 P1 hardening). */
let fieldRelation: string, fieldAttachment: string, fieldUser: string;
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

async function seedEndpoint(opts?: {
  createdById?: string;
  accessMode?: "public" | "authenticated";
}): Promise<string> {
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Seed endpoint",
      token: generateToken(),
      accessMode: opts?.accessMode ?? "authenticated",
      exposedFieldIds: [fieldA],
      queryableFieldIds: [],
      status: "active",
      createdById: opts?.createdById ?? owner,
    },
  });
  return row.id;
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

  owner = (
    await prisma.user.create({
      data: { clerkId: "user_owner", email: "owner@example.com", name: "Owner" },
    })
  ).id;
  admin = (
    await prisma.user.create({
      data: { clerkId: "user_admin", email: "admin@example.com", name: "Admin" },
    })
  ).id;
  member = (
    await prisma.user.create({
      data: { clerkId: "user_member", email: "member@example.com", name: "Member" },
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
    data: { workspaceId: wsId, userId: owner, role: "MEMBER", isActive: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: admin, role: "ADMIN", isActive: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: member, role: "MEMBER", isActive: true },
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Contacts", createdById: owner },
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
  const fRel = await prisma.baseField.create({
    data: {
      tableId,
      name: "Related",
      type: "relation",
      position: 3,
      config: { type: "relation", targetTableId: tableId },
    },
  });
  const fAtt = await prisma.baseField.create({
    data: {
      tableId,
      name: "Files",
      type: "attachment",
      position: 4,
      config: { type: "attachment" },
    },
  });
  const fUser = await prisma.baseField.create({
    data: { tableId, name: "Owner", type: "user", position: 5, config: { type: "user" } },
  });
  fieldA = fA.id;
  fieldB = fB.id;
  fieldC = fC.id;
  fieldRelation = fRel.id;
  fieldAttachment = fAtt.id;
  fieldUser = fUser.id;
});

describe("POST /base-tables/:tableId/apis — write config (071 US2)", () => {
  it("persists writeOperations, writableFieldIds, and requiredWritableFieldIds", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Write feed",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        writeOperations: ["create", "update"],
        writableFieldIds: [fieldA, fieldB],
        requiredWritableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.data.writeOperations).toEqual(["create", "update"]);
    expect(body.data.writableFieldIds).toEqual([fieldA, fieldB]);
    expect(body.data.requiredWritableFieldIds).toEqual([fieldA]);
    expect(body.data.anonymousWriteAcknowledged).toBe(false);
    expect(body.data.writeCount).toBe(0);
    expect(body.data.lastWriteAt).toBeNull();
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id: body.data.id } });
    expect(row?.writeOperations).toEqual(["create", "update"]);
    expect(row?.writableFieldIds).toEqual([fieldA, fieldB]);
    expect(row?.requiredWritableFieldIds).toEqual([fieldA]);
    expect(row?.anonymousWriteAcknowledgedAt).toBeNull();
  });

  it("400s when writableFieldIds contains a field id not on the table (VR-1)", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Foreign writable",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        writeOperations: ["create"],
        writableFieldIds: [fieldA, "not-a-real-field-id"],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s when an allowlist references a soft-deleted field (config hygiene)", async () => {
    actingUserId = owner;
    // Soft-delete a live field, then try to expose it — a deleted field id is
    // no longer a valid config target.
    await prisma.baseField.update({ where: { id: fieldC }, data: { deletedAt: new Date() } });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Deleted field exposed",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA, fieldC],
        queryableFieldIds: [],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s when requiredWritableFieldIds is not a subset of writableFieldIds (VR-1)", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Bad required subset",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
        requiredWritableFieldIds: [fieldB],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s when writeOperations contains a value outside {create,update,delete}", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Bad op",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        writeOperations: ["create", "upsert"],
        writableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("public with writeOperations but WITHOUT anonymousWriteAcknowledged ⇒ ack stays null", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Public writes no ack",
        accessMode: "public",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        publicAcknowledged: true,
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.data.anonymousWriteAcknowledged).toBe(false);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id: body.data.id } });
    expect(row?.anonymousWriteAcknowledgedAt).toBeNull();
    expect(row?.writeOperations).toEqual(["create"]);
  });

  it("public WITH anonymousWriteAcknowledged:true ⇒ anonymousWriteAcknowledgedAt set", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Public writes with ack",
        accessMode: "public",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        publicAcknowledged: true,
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
        anonymousWriteAcknowledged: true,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.data.anonymousWriteAcknowledged).toBe(true);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id: body.data.id } });
    expect(row?.anonymousWriteAcknowledgedAt).not.toBeNull();
  });

  it.each([
    { label: "relation", getId: () => fieldRelation, type: "relation", name: "Related" },
    { label: "attachment", getId: () => fieldAttachment, type: "attachment", name: "Files" },
    { label: "user", getId: () => fieldUser, type: "user", name: "Owner" },
  ] as const)(
    "400s when writableFieldIds includes a $label field (reference-type block)",
    async ({ getId, type, name }) => {
      actingUserId = owner;
      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: `/base-tables/${tableId}/apis`,
        payload: {
          name: `Writable ${type}`,
          accessMode: "authenticated",
          exposedFieldIds: [fieldA, getId()],
          queryableFieldIds: [],
          writeOperations: ["create"],
          writableFieldIds: [fieldA, getId()],
        },
      });
      expect(res.statusCode).toBe(400);
      const body = res.json() as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe("VALIDATION_ERROR");
      expect(body.error?.message).toContain(`field '${name}' (type: ${type})`);
      expect(body.error?.message).toMatch(/cannot be made writable via the API/i);
      await app.close();
    },
  );

  it("still allows scalar writableFieldIds on create", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Scalar writable ok",
        accessMode: "authenticated",
        // Relation may be exposed for reads — block is writable-only.
        exposedFieldIds: [fieldA, fieldRelation],
        queryableFieldIds: [],
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.writableFieldIds).toEqual([fieldA]);
    await app.close();
  });
});

describe("PATCH /data-table-apis/:id — write config (071 US2)", () => {
  it("persists write config on update", async () => {
    const id = await seedEndpoint();
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        writeOperations: ["create", "delete"],
        writableFieldIds: [fieldA, fieldC],
        requiredWritableFieldIds: [fieldC],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.writeOperations).toEqual(["create", "delete"]);
    expect(body.data.writableFieldIds).toEqual([fieldA, fieldC]);
    expect(body.data.requiredWritableFieldIds).toEqual([fieldC]);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id } });
    expect(row?.writeOperations).toEqual(["create", "delete"]);
    expect(row?.writableFieldIds).toEqual([fieldA, fieldC]);
    expect(row?.requiredWritableFieldIds).toEqual([fieldC]);
  });

  it("400s when patched requiredWritableFieldIds is not ⊆ effective writableFieldIds", async () => {
    const id = await seedEndpoint();
    await prisma.dataTableApi.update({
      where: { id },
      data: { writableFieldIds: [fieldA], writeOperations: ["create"] },
    });
    actingUserId = owner;
    const app = await buildApp();
    // Partial patch: only required — must validate against stored writable set.
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { requiredWritableFieldIds: [fieldB] },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s when patched writableFieldIds contains a foreign field id", async () => {
    const id = await seedEndpoint();
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        writeOperations: ["create"],
        writableFieldIds: [fieldA, "foreign-field"],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("public patch with writeOperations but WITHOUT anonymousWriteAcknowledged ⇒ ack null", async () => {
    const id = await seedEndpoint({ accessMode: "public" });
    await prisma.dataTableApi.update({
      where: { id },
      data: { publicAcknowledgedAt: new Date() },
    });
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        accessMode: "public",
        publicAcknowledged: true,
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.anonymousWriteAcknowledged).toBe(false);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id } });
    expect(row?.anonymousWriteAcknowledgedAt).toBeNull();
  });

  it("public patch WITH anonymousWriteAcknowledged:true ⇒ ack timestamp set", async () => {
    const id = await seedEndpoint({ accessMode: "public" });
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        accessMode: "public",
        publicAcknowledged: true,
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
        anonymousWriteAcknowledged: true,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.anonymousWriteAcknowledged).toBe(true);
    await app.close();

    const row = await prisma.dataTableApi.findUnique({ where: { id } });
    expect(row?.anonymousWriteAcknowledgedAt).not.toBeNull();
  });

  it("refuses a non-owner non-admin table-accessor editing write config — 403 (VR-7)", async () => {
    const id = await seedEndpoint({ createdById: owner });
    actingUserId = member;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("refuses a caller with no table access at all — 404, not 403", async () => {
    const id = await seedEndpoint({ createdById: owner });
    actingUserId = outsider;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
      },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("allows a workspace admin (non-owner) to edit write config — 200", async () => {
    const id = await seedEndpoint({ createdById: owner });
    actingUserId = admin;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        writeOperations: ["update"],
        writableFieldIds: [fieldB],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.writeOperations).toEqual(["update"]);
    expect(res.json().data.writableFieldIds).toEqual([fieldB]);
    await app.close();
  });

  it.each([
    { label: "relation", getId: () => fieldRelation, type: "relation", name: "Related" },
    { label: "attachment", getId: () => fieldAttachment, type: "attachment", name: "Files" },
    { label: "user", getId: () => fieldUser, type: "user", name: "Owner" },
  ] as const)(
    "400s when patched writableFieldIds includes a $label field",
    async ({ getId, type, name }) => {
      const id = await seedEndpoint();
      actingUserId = owner;
      const app = await buildApp();
      const res = await app.inject({
        method: "PATCH",
        url: `/data-table-apis/${id}`,
        payload: {
          writeOperations: ["create"],
          writableFieldIds: [fieldA, getId()],
        },
      });
      expect(res.statusCode).toBe(400);
      const body = res.json() as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe("VALIDATION_ERROR");
      expect(body.error?.message).toContain(`field '${name}' (type: ${type})`);
      expect(body.error?.message).toMatch(/cannot be made writable via the API/i);
      await app.close();
    },
  );

  it("still allows scalar writableFieldIds on update", async () => {
    const id = await seedEndpoint();
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: {
        writeOperations: ["update"],
        writableFieldIds: [fieldA, fieldB],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.writableFieldIds).toEqual([fieldA, fieldB]);
    await app.close();
  });

  it("persists dailyWriteQuota on create and returns it in the DTO", async () => {
    actingUserId = owner;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${tableId}/apis`,
      payload: {
        name: "Quota feed",
        accessMode: "authenticated",
        exposedFieldIds: [fieldA],
        queryableFieldIds: [],
        writeOperations: ["create"],
        writableFieldIds: [fieldA],
        dailyWriteQuota: 100,
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.dailyWriteQuota).toBe(100);
    const row = await prisma.dataTableApi.findUnique({ where: { id: res.json().data.id } });
    expect(row?.dailyWriteQuota).toBe(100);
    await app.close();
  });

  it("400s when dailyWriteQuota is not a positive integer", async () => {
    actingUserId = owner;
    const app = await buildApp();
    for (const bad of [0, -1, 1.5]) {
      const res = await app.inject({
        method: "POST",
        url: `/base-tables/${tableId}/apis`,
        payload: {
          name: "Bad quota",
          accessMode: "authenticated",
          exposedFieldIds: [fieldA],
          queryableFieldIds: [],
          writeOperations: ["create"],
          writableFieldIds: [fieldA],
          dailyWriteQuota: bad,
        },
      });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
  });

  it("PATCH can set and clear dailyWriteQuota (null = unlimited)", async () => {
    const id = await seedEndpoint();
    actingUserId = owner;
    const app = await buildApp();

    const setRes = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { dailyWriteQuota: 5 },
    });
    expect(setRes.statusCode).toBe(200);
    expect(setRes.json().data.dailyWriteQuota).toBe(5);

    const clearRes = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { dailyWriteQuota: null },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().data.dailyWriteQuota).toBeNull();
    await app.close();
  });

  it("PATCH persists rateLimitPerMin and surfaces it in the DTO; null clears to default", async () => {
    const id = await seedEndpoint();
    actingUserId = owner;
    const app = await buildApp();

    const setRes = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { rateLimitPerMin: 120 },
    });
    expect(setRes.statusCode).toBe(200);
    expect(setRes.json().data.rateLimitPerMin).toBe(120);
    const row = await prisma.dataTableApi.findUnique({ where: { id } });
    expect(row?.rateLimitPerMin).toBe(120);

    const clearRes = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { rateLimitPerMin: null },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().data.rateLimitPerMin).toBeNull();
    await app.close();
  });

  it("400s when rateLimitPerMin is not a positive integer", async () => {
    const id = await seedEndpoint();
    actingUserId = owner;
    const app = await buildApp();
    for (const bad of [0, -1, 1.5]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/data-table-apis/${id}`,
        payload: { rateLimitPerMin: bad },
      });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
  });
});
