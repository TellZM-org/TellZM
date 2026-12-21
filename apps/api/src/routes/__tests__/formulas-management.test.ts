import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import formulasRoute from "../formulas.route.js";

let editorId = "";
let viewerId = "";
let wsId = "";
let actingUserId = "";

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

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    if (!actingUserId) {
      request.user = null;
      return;
    }
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await app.register(formulasRoute);
  await app.ready();
  return app;
}

async function createFormulaAsEditor(): Promise<string> {
  actingUserId = editorId;
  const app = await buildApp();
  const res = await app.inject({
    method: "POST",
    url: `/workspaces/${wsId}/formulas`,
    payload: {
      name: "Test formula",
      template: "Hello {{ name }}",
      declaredInputs: [{ key: "name", type: "string", required: true }],
    },
  });
  await app.close();
  expect(res.statusCode).toBe(201);
  return res.json().data.id as string;
}

beforeEach(async () => {
  await prisma.formulaVersion.deleteMany({});
  await prisma.formula.deleteMany({});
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
  viewerId = (
    await prisma.user.create({
      data: { clerkId: "formula_viewer", email: "viewer@example.com", name: "Viewer" },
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
    data: { workspaceId: wsId, userId: editorId, role: "MEMBER", isActive: true },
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
});

describe("Formula management routes", () => {
  it("CRUD + publish happy path for editor", async () => {
    actingUserId = editorId;
    const app = await buildApp();

    const createRes = await app.inject({
      method: "POST",
      url: `/workspaces/${wsId}/formulas`,
      payload: {
        name: "Delivery note",
        template: "Hello {{ name }}",
        declaredInputs: [{ key: "name", type: "string", required: true }],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const formulaId = createRes.json().data.id as string;

    const getRes = await app.inject({ method: "GET", url: `/formulas/${formulaId}` });
    expect(getRes.statusCode).toBe(200);

    const listRes = await app.inject({ method: "GET", url: `/workspaces/${wsId}/formulas` });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data).toHaveLength(1);

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/formulas/${formulaId}`,
      payload: { description: "A greeting" },
    });
    expect(patchRes.statusCode).toBe(200);

    const publishRes = await app.inject({
      method: "POST",
      url: `/formulas/${formulaId}/publish`,
    });
    expect(publishRes.statusCode).toBe(200);
    expect(publishRes.json().data.status).toBe("published");
    expect(publishRes.json().data.endpointUrl).toContain("/formula-apis/");

    const runRes = await app.inject({
      method: "POST",
      url: `/formulas/${formulaId}/run`,
      payload: { variables: { name: "World" } },
    });
    expect(runRes.statusCode).toBe(200);
    expect(runRes.json().data.output).toBe("Hello World");

    await new Promise((r) => setTimeout(r, 100));
    const runLogs = await prisma.formulaExecutionLog.findMany({
      where: { formulaId, source: "page" },
    });
    expect(runLogs.length).toBeGreaterThanOrEqual(1);
    expect(runLogs.some((l) => l.outcome === "ok")).toBe(true);

    const versionsRes = await app.inject({
      method: "GET",
      url: `/formulas/${formulaId}/versions`,
    });
    expect(versionsRes.statusCode).toBe(200);
    expect(versionsRes.json().data.length).toBeGreaterThanOrEqual(1);

    const deleteRes = await app.inject({ method: "DELETE", url: `/formulas/${formulaId}` });
    expect(deleteRes.statusCode).toBe(200);

    await app.close();
  });

  it("T017a — view-only member cannot patch, publish, or delete", async () => {
    const formulaId = await createFormulaAsEditor();
    actingUserId = viewerId;
    const app = await buildApp();

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/formulas/${formulaId}`,
      payload: { name: "Hacked" },
    });
    expect(patchRes.statusCode).toBe(403);

    const publishRes = await app.inject({
      method: "POST",
      url: `/formulas/${formulaId}/publish`,
    });
    expect(publishRes.statusCode).toBe(403);

    const deleteRes = await app.inject({ method: "DELETE", url: `/formulas/${formulaId}` });
    expect(deleteRes.statusCode).toBe(403);

    const row = await prisma.formula.findUniqueOrThrow({ where: { id: formulaId } });
    expect(row.name).toBe("Test formula");

    await app.close();
  });

  it("view-only member can read and run published formula", async () => {
    const formulaId = await createFormulaAsEditor();
    actingUserId = editorId;
    const editorApp = await buildApp();
    await editorApp.inject({ method: "POST", url: `/formulas/${formulaId}/publish` });
    await editorApp.close();

    actingUserId = viewerId;
    const app = await buildApp();
    const getRes = await app.inject({ method: "GET", url: `/formulas/${formulaId}` });
    expect(getRes.statusCode).toBe(200);

    const runRes = await app.inject({
      method: "POST",
      url: `/formulas/${formulaId}/run`,
      payload: { variables: { name: "Viewer" } },
    });
    expect(runRes.statusCode).toBe(200);
    expect(runRes.json().data.output).toBe("Hello Viewer");
    await app.close();
  });
});
