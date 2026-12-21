// Feature 074 T029 — formula API key issuance/management routes.
import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import formulasRoute from "../formulas.route.js";
import formulaRunPublicRoute from "../formula-run-public.route.js";
import { generateToken } from "../../services/data-table-api/keygen.js";

let editorId = "";
let viewerId = "";
let outsiderId = "";
let wsId = "";
let tableId = "";
let actingUserId = "";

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

async function buildMgmtApp() {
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

async function buildPublicApp(redis: ReturnType<typeof fakeRedis>) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis as never);
  await app.register(formulaRunPublicRoute);
  await app.ready();
  return app;
}

async function createDataReadingFormula(): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const dataDep = [{ alias: "items", tableId }];
  const template = `{# axon:data ${JSON.stringify(dataDep)} #}Count {{ items | length }}`;
  const row = await prisma.formula.create({
    data: {
      workspaceId: wsId,
      name: "Data formula",
      slug: `data-${Date.now()}`,
      template,
      declaredInputs: [],
      readsPlatformData: true,
      dataDependencies: dataDep,
      currentVersion: 1,
      status: "published",
      accessMode: "authenticated",
      token,
      ownerId: editorId,
      createdById: editorId,
    },
  });
  return { id: row.id, token };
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
      data: { clerkId: "keys_editor", email: "editor@example.com", name: "Editor" },
    })
  ).id;
  viewerId = (
    await prisma.user.create({
      data: { clerkId: "keys_viewer", email: "viewer@example.com", name: "Viewer" },
    })
  ).id;
  outsiderId = (
    await prisma.user.create({
      data: { clerkId: "keys_outsider", email: "outsider@example.com", name: "Outsider" },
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
    data: { workspaceId: wsId, userId: viewerId, role: "MEMBER", isActive: true },
  });

  await assignRole(editorId, {
    view_formulas: "workspace",
    create_formulas: true,
    edit_formulas: "workspace",
    delete_formulas: "workspace",
  });
  await assignRole(viewerId, {
    view_formulas: "workspace",
    create_formulas: false,
    edit_formulas: "none",
    delete_formulas: "none",
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Items", createdById: editorId },
  });
  tableId = table.id;
  await prisma.baseField.create({
    data: { tableId, name: "label", type: "text", position: 0, config: {} },
  });
});

describe("POST /formulas/:id/keys", () => {
  it("issues a key that verifies on the public run route; revoke → 401", async () => {
    const { id, token } = await createDataReadingFormula();
    const redis = fakeRedis();
    actingUserId = editorId;
    const mgmt = await buildMgmtApp();

    const issue = await mgmt.inject({
      method: "POST",
      url: `/formulas/${id}/keys`,
      payload: { name: "zapier" },
    });
    expect(issue.statusCode).toBe(201);
    const secret = issue.json().data.secret as string;
    expect(secret).toMatch(/^fmr_/);
    expect(issue.json().data.name).toBe("zapier");
    const keyId = issue.json().data.keyId as string;

    const publicApp = await buildPublicApp(redis);
    const ok = await publicApp.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { variables: {} },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().output).toBe("Count 0");

    const revoke = await mgmt.inject({
      method: "DELETE",
      url: `/formulas/${id}/keys/${keyId}`,
    });
    expect(revoke.statusCode).toBe(200);

    const denied = await publicApp.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { variables: {} },
    });
    expect(denied.statusCode).toBe(401);

    await publicApp.close();
    await mgmt.close();
  });

  it("refuses view-only member — 403", async () => {
    const { id } = await createDataReadingFormula();
    actingUserId = viewerId;
    const app = await buildMgmtApp();
    const res = await app.inject({ method: "POST", url: `/formulas/${id}/keys` });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("refuses outsider with no workspace access — 404", async () => {
    const { id } = await createDataReadingFormula();
    actingUserId = outsiderId;
    const app = await buildMgmtApp();
    const res = await app.inject({ method: "POST", url: `/formulas/${id}/keys` });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe("GET /formulas/:id/keys", () => {
  it("lists active keys as metadata only — no secret/hash", async () => {
    const { id } = await createDataReadingFormula();
    actingUserId = editorId;
    const app = await buildMgmtApp();

    const issue = await app.inject({
      method: "POST",
      url: `/formulas/${id}/keys`,
      payload: { name: "prod" },
    });
    expect(issue.statusCode).toBe(201);

    const list = await app.inject({ method: "GET", url: `/formulas/${id}/keys` });
    expect(list.statusCode).toBe(200);
    const summaries = list.json().data as Array<Record<string, unknown>>;
    expect(summaries).toHaveLength(1);
    for (const summary of summaries) {
      expect(summary).not.toHaveProperty("keyHash");
      expect(summary).not.toHaveProperty("secret");
      expect(summary.name).toBe("prod");
    }

    await app.close();
  });

  it("refuses view-only member — 403", async () => {
    const { id } = await createDataReadingFormula();
    actingUserId = viewerId;
    const app = await buildMgmtApp();
    const res = await app.inject({ method: "GET", url: `/formulas/${id}/keys` });
    expect(res.statusCode).toBe(403);
    await app.close();
  });
});

describe("DELETE /formulas/:id/keys/:keyId", () => {
  it("refuses view-only member — 403", async () => {
    const { id } = await createDataReadingFormula();
    actingUserId = editorId;
    const editorApp = await buildMgmtApp();
    const issue = await editorApp.inject({ method: "POST", url: `/formulas/${id}/keys` });
    const keyId = issue.json().data.keyId as string;
    await editorApp.close();

    actingUserId = viewerId;
    const app = await buildMgmtApp();
    const res = await app.inject({ method: "DELETE", url: `/formulas/${id}/keys/${keyId}` });
    expect(res.statusCode).toBe(403);

    const row = await prisma.formulaApiKey.findUniqueOrThrow({ where: { id: keyId } });
    expect(row.revokedAt).toBeNull();
    await app.close();
  });
});
