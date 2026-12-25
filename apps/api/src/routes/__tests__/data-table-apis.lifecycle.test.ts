import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { generateToken, generateApiKey, hashKey } from "../../services/data-table-api/keygen.js";

/**
 * Feature 069, US4 — endpoint lifecycle, credentials, and governance. The
 * trust + safety layer: only the endpoint owner (createdById) or a workspace
 * admin (OWNER/ADMIN role) may edit/disable/delete an endpoint or manage its
 * keys (VR-6). A plain table-accessor who is neither gets 403.
 */

let owner: string, admin: string, member: string, outsider: string, wsId: string, tableId: string;
let fieldA: string;
let actingUserId = "";

async function buildManageApp() {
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

async function buildPublicApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(dataTableApiPublicRoute);
  await app.ready();
  return app;
}

async function createEndpoint(opts: {
  accessMode?: "public" | "authenticated";
  publicAcknowledgedAt?: Date | null;
  createdById?: string;
}): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const row = await prisma.dataTableApi.create({
    data: {
      workspaceId: wsId,
      tableId,
      name: "Test endpoint",
      token,
      accessMode: opts.accessMode ?? "authenticated",
      exposedFieldIds: [fieldA],
      queryableFieldIds: [],
      status: "active",
      publicAcknowledgedAt:
        opts.publicAcknowledgedAt === undefined ? null : opts.publicAcknowledgedAt,
      createdById: opts.createdById ?? owner,
    },
  });
  return { id: row.id, token: row.token };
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
  // Minor-3 (review): a user with NO membership in this workspace at all —
  // used to assert the existence-oracle fix (404, not 403) on the
  // management mutations, distinct from `member`, who IS a table-accessor
  // and must still get 403.
  outsider = (
    await prisma.user.create({
      data: { clerkId: "user_outsider", email: "outsider@example.com", name: "Outsider" },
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
  fieldA = fA.id;
});

describe("PATCH /data-table-apis/:id", () => {
  it("allows the owner to edit status/config — 200", async () => {
    const { id } = await createEndpoint({});
    actingUserId = owner;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { name: "Renamed by owner" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.name).toBe("Renamed by owner");
    await app.close();
  });

  it("allows a workspace admin (non-owner) to edit — 200", async () => {
    const { id } = await createEndpoint({});
    actingUserId = admin;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { name: "Renamed by admin" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.name).toBe("Renamed by admin");
    await app.close();
  });

  it("answers 404 to the owner once they have left the workspace or are a guest, for whom the table is closed", async () => {
    const { id } = await createEndpoint({});
    actingUserId = owner;
    const app = await buildManageApp();
    const rename = async () => (await app.inject({ method: "PATCH", url: `/data-table-apis/${id}`, payload: { name: "New" } })).statusCode;
    const membership = { where: { workspaceId_userId: { workspaceId: wsId, userId: owner } } };
    await prisma.workspaceMember.update({ ...membership, data: { isActive: false } });
    expect(await rename()).toBe(404);
    await prisma.workspaceMember.update({ ...membership, data: { role: "GUEST", isActive: true } });
    expect(await rename()).toBe(404);
    await app.close();
  });

  it("refuses a non-owner non-admin table-accessor — 403 (VR-6)", async () => {
    const { id } = await createEndpoint({});
    actingUserId = member;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { name: "Should not apply" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().success).toBe(false);
    await app.close();

    const row = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(row.name).toBe("Test endpoint");
  });

  it("refuses a caller with no table access at all — 404, not 403 (Minor-3: existence oracle)", async () => {
    const { id } = await createEndpoint({});
    actingUserId = outsider;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { name: "Should not apply" },
    });
    expect(res.statusCode).toBe(404);
    await app.close();

    const row = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(row.name).toBe("Test endpoint");
  });

  it("switching accessMode to public without publicAcknowledged:true stays unreachable (FR-014)", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = owner;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { accessMode: "public" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json().data;
    expect(body.accessMode).toBe("public");
    expect(body.publicAcknowledged).toBe(false);
    await app.close();

    const row = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(row.publicAcknowledgedAt).toBeNull();
  });

  it("switching accessMode to public WITH publicAcknowledged:true becomes reachable", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = owner;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/data-table-apis/${id}`,
      payload: { accessMode: "public", publicAcknowledged: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.publicAcknowledged).toBe(true);
    await app.close();
  });
});

describe("DELETE /data-table-apis/:id", () => {
  it("soft-deletes the endpoint, and the exposed read route 404s afterward (SC-007)", async () => {
    const { id, token } = await createEndpoint({
      accessMode: "public",
      publicAcknowledgedAt: new Date(),
    });

    // Sanity: reachable before delete.
    const publicApp = await buildPublicApp();
    const before = await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(before.statusCode).toBe(200);

    actingUserId = owner;
    const manageApp = await buildManageApp();
    const del = await manageApp.inject({ method: "DELETE", url: `/data-table-apis/${id}` });
    expect(del.statusCode).toBe(200);
    expect(del.json().data.deletedAt).toBeTruthy();
    await manageApp.close();

    const after = await publicApp.inject({ method: "GET", url: `/data-apis/${token}/records` });
    expect(after.statusCode).toBe(404);
    await publicApp.close();
  });

  it("refuses a non-owner non-admin — 403, and the endpoint is not deleted", async () => {
    const { id } = await createEndpoint({});
    actingUserId = member;
    const app = await buildManageApp();
    const res = await app.inject({ method: "DELETE", url: `/data-table-apis/${id}` });
    expect(res.statusCode).toBe(403);
    await app.close();

    const row = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(row.deletedAt).toBeNull();
  });

  it("refuses a caller with no table access at all — 404, not 403 (Minor-3)", async () => {
    const { id } = await createEndpoint({});
    actingUserId = outsider;
    const app = await buildManageApp();
    const res = await app.inject({ method: "DELETE", url: `/data-table-apis/${id}` });
    expect(res.statusCode).toBe(404);
    await app.close();

    const row = await prisma.dataTableApi.findUniqueOrThrow({ where: { id } });
    expect(row.deletedAt).toBeNull();
  });
});

describe("POST /data-table-apis/:id/keys", () => {
  it("issues a key, then issuing a second one returns a new plaintext once — BOTH stay active (070 additive model)", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = owner;
    const app = await buildManageApp();

    const issue = await app.inject({ method: "POST", url: `/data-table-apis/${id}/keys` });
    expect(issue.statusCode).toBe(201);
    const firstSecret = issue.json().data.secret as string;
    expect(firstSecret).toBeTruthy();
    await app.close();

    // The first key works against the exposed read route.
    const publicApp = await buildPublicApp();
    const okFirst = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${firstSecret}` },
    });
    expect(okFirst.statusCode).toBe(200);

    // Issue a second, additional key — does NOT revoke the first (070).
    const app2 = await buildManageApp();
    const issueSecond = await app2.inject({ method: "POST", url: `/data-table-apis/${id}/keys` });
    expect(issueSecond.statusCode).toBe(201);
    const secondSecret = issueSecond.json().data.secret as string;
    expect(secondSecret).not.toBe(firstSecret);
    await app2.close();

    // OLD key STILL valid — additive model, not rotation.
    const stillOk = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${firstSecret}` },
    });
    expect(stillOk.statusCode).toBe(200);

    // NEW key also works.
    const okNew = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secondSecret}` },
    });
    expect(okNew.statusCode).toBe(200);
    await publicApp.close();

    // Two simultaneously active keys.
    const activeCount = await prisma.dataTableApiKey.count({ where: { apiId: id, revokedAt: null } });
    expect(activeCount).toBe(2);
  });

  it("accepts an optional name and echoes it back", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = owner;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "POST",
      url: `/data-table-apis/${id}/keys`,
      payload: { name: "zapier" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.name).toBe("zapier");
    await app.close();
  });

  it("refuses a non-owner non-admin — 403", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = member;
    const app = await buildManageApp();
    const res = await app.inject({ method: "POST", url: `/data-table-apis/${id}/keys` });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("refuses a caller with no table access at all — 404, not 403 (Minor-3)", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = outsider;
    const app = await buildManageApp();
    const res = await app.inject({ method: "POST", url: `/data-table-apis/${id}/keys` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe("GET /data-table-apis/:id/keys", () => {
  it("lists active keys as metadata only — names, prefixes, no secret/hash; revoked keys are excluded", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = owner;
    const app = await buildManageApp();

    const issue1 = await app.inject({
      method: "POST",
      url: `/data-table-apis/${id}/keys`,
      payload: { name: "zapier" },
    });
    expect(issue1.statusCode).toBe(201);
    const key1 = issue1.json().data as { keyId: string; secret: string };

    const issue2 = await app.inject({
      method: "POST",
      url: `/data-table-apis/${id}/keys`,
      payload: { name: "prod-integration" },
    });
    expect(issue2.statusCode).toBe(201);
    const key2 = issue2.json().data as { keyId: string; secret: string };

    const list = await app.inject({ method: "GET", url: `/data-table-apis/${id}/keys` });
    expect(list.statusCode).toBe(200);
    const summaries = list.json().data as Array<Record<string, unknown>>;
    expect(summaries).toHaveLength(2);
    for (const summary of summaries) {
      expect(summary).not.toHaveProperty("keyHash");
      expect(summary).not.toHaveProperty("secret");
      expect(typeof summary.keyPrefix).toBe("string");
      expect(["zapier", "prod-integration"]).toContain(summary.name);
    }

    // Both keys authenticate a read.
    const publicApp = await buildPublicApp();
    const read1 = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${key1.secret}` },
    });
    expect(read1.statusCode).toBe(200);
    const read2 = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${key2.secret}` },
    });
    expect(read2.statusCode).toBe(200);

    // Revoke key1 — it 401s, key2 still 200s, and the list now shows one.
    const revoke = await app.inject({
      method: "DELETE",
      url: `/data-table-apis/${id}/keys/${key1.keyId}`,
    });
    expect(revoke.statusCode).toBe(200);

    const read1After = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${key1.secret}` },
    });
    expect(read1After.statusCode).toBe(401);

    const read2After = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${key2.secret}` },
    });
    expect(read2After.statusCode).toBe(200);
    await publicApp.close();

    const listAfter = await app.inject({ method: "GET", url: `/data-table-apis/${id}/keys` });
    expect(listAfter.statusCode).toBe(200);
    const summariesAfter = listAfter.json().data as Array<Record<string, unknown>>;
    expect(summariesAfter).toHaveLength(1);
    expect(summariesAfter[0]!.name).toBe("prod-integration");

    await app.close();
  });

  it("refuses a non-owner non-admin — 403", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = member;
    const app = await buildManageApp();
    const res = await app.inject({ method: "GET", url: `/data-table-apis/${id}/keys` });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("refuses a caller with no table access at all — 404, not 403 (Minor-3)", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    actingUserId = outsider;
    const app = await buildManageApp();
    const res = await app.inject({ method: "GET", url: `/data-table-apis/${id}/keys` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe("DELETE /data-table-apis/:id/keys/:keyId", () => {
  it("revokes the key — subsequent use fails immediately", async () => {
    const { id, token } = await createEndpoint({ accessMode: "authenticated" });
    const secret = "dtk_test-secret-value";
    const key = await prisma.dataTableApiKey.create({
      data: {
        apiId: id,
        keyHash: hashKey(secret),
        keyPrefix: secret.slice(0, 10),
        createdById: owner,
      },
    });

    actingUserId = owner;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "DELETE",
      url: `/data-table-apis/${id}/keys/${key.id}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.revokedAt).toBeTruthy();
    await app.close();

    const publicApp = await buildPublicApp();
    const attempt = await publicApp.inject({
      method: "GET",
      url: `/data-apis/${token}/records`,
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(attempt.statusCode).toBe(401);
    await publicApp.close();
  });

  it("refuses a non-owner non-admin — 403", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    const { secret } = generateApiKey();
    const key = await prisma.dataTableApiKey.create({
      data: { apiId: id, keyHash: hashKey(secret), keyPrefix: secret.slice(0, 10), createdById: owner },
    });

    actingUserId = member;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "DELETE",
      url: `/data-table-apis/${id}/keys/${key.id}`,
    });
    expect(res.statusCode).toBe(403);
    await app.close();

    const row = await prisma.dataTableApiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(row.revokedAt).toBeNull();
  });

  it("refuses a caller with no table access at all — 404, not 403 (Minor-3)", async () => {
    const { id } = await createEndpoint({ accessMode: "authenticated" });
    const { secret } = generateApiKey();
    const key = await prisma.dataTableApiKey.create({
      data: { apiId: id, keyHash: hashKey(secret), keyPrefix: secret.slice(0, 10), createdById: owner },
    });

    actingUserId = outsider;
    const app = await buildManageApp();
    const res = await app.inject({
      method: "DELETE",
      url: `/data-table-apis/${id}/keys/${key.id}`,
    });
    expect(res.statusCode).toBe(404);
    await app.close();

    const row = await prisma.dataTableApiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(row.revokedAt).toBeNull();
  });
});

describe("GET /workspaces/:workspaceId/data-table-apis", () => {
  it("admin-only: 200 for a workspace admin, listing every endpoint in the workspace", async () => {
    await createEndpoint({ createdById: owner });
    await createEndpoint({ createdById: admin });

    actingUserId = admin;
    const app = await buildManageApp();
    const res = await app.inject({ method: "GET", url: `/workspaces/${wsId}/data-table-apis` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.length).toBe(2);
    await app.close();
  });

  it("refuses a non-admin member — 403", async () => {
    await createEndpoint({ createdById: owner });

    actingUserId = member;
    const app = await buildManageApp();
    const res = await app.inject({ method: "GET", url: `/workspaces/${wsId}/data-table-apis` });
    expect(res.statusCode).toBe(403);
    await app.close();
  });
});
