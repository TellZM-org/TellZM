import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import formulasRoute from "../formulas.route.js";
import { renderInSandbox } from "../../services/formula/formula-engine.service.js";

/**
 * Feature 074 US1 — POST /formulas/preview
 *
 * Mirrors data-table-apis.create.test.ts harness: stand-in auth hook loads
 * request.user from prisma so we can test authenticated vs unauthenticated.
 */

const DELIVERY_NOTE_TEMPLATE = `{%- if order.store == 'sa_en' -%}
{%- if order.delivery_type == 'HOME' -%}
Delivery will start on {{ order.shipping_date }} from 8:00 AM.
{%- elif order.delivery_type == 'PICKUP' -%}
Please collect your order on {{ order.shipping_date }} from 10:00 AM.
{%- else -%}
Delivery note for {{ order.delivery_type }} on {{ order.shipping_date }}.
{%- endif -%}
{%- elif order.store == 'sa_ar' -%}
{%- if order.delivery_type == 'HOME' -%}
سيتبدأ التوصيل في {{ order.shipping_date }} من 8:00 صباحاً.
{%- else -%}
ملاحظة التوصيل: {{ order.delivery_type }} في {{ order.shipping_date }}.
{%- endif -%}
{%- else -%}
Unknown store.
{%- endif -%}`;

let userId = "";
let actingUserId = "";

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

async function assignRole(
  workspaceId: string,
  memberUserId: string,
  capabilities: Record<string, unknown>,
): Promise<void> {
  const role = await prisma.workspaceRole.create({
    data: {
      workspaceId,
      name: `role-${memberUserId.slice(0, 6)}-${Date.now()}`,
      capabilities: capabilities as import("@prisma/client").Prisma.InputJsonValue,
    },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId: memberUserId } },
    data: { roleId: role.id },
  });
}

beforeEach(async () => {
  await prisma.formulaExecutionLog.deleteMany({});
  await prisma.formulaVersion.deleteMany({});
  await prisma.formula.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  userId = (
    await prisma.user.create({
      data: { clerkId: "formula_user", email: "formula@example.com", name: "Formula User" },
    })
  ).id;
  actingUserId = userId;
});

describe("POST /formulas/preview", () => {
  it("renders the delivery-note example (SC-001) for authenticated caller", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/formulas/preview",
      payload: {
        template: DELIVERY_NOTE_TEMPLATE,
        variables: {
          order: {
            shipping_date: "Friday 19th of September, 2025",
            delivery_type: "HOME",
            store: "sa_en",
          },
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.output).toBe(
      "Delivery will start on Friday 19th of September, 2025 from 8:00 AM.",
    );
    await app.close();
  });

  it("returns TEMPLATE_ERROR inside success envelope for syntax errors", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/formulas/preview",
      payload: {
        template: "{% if %}",
        variables: {},
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.error).toBeDefined();
    expect(body.data.error.code).toBe("TEMPLATE_ERROR");
    expect(typeof body.data.error.message).toBe("string");
    await app.close();
  });

  it("returns LIMIT_EXCEEDED inside success envelope for runaway templates", async () => {
    const app = await buildApp();
    const template =
      "{% for i in range(5000) %}{% for j in range(5000) %}x{% endfor %}{% endfor %}";

    const engineResult = await renderInSandbox(template, {}, { hardTimeoutMs: 300 });
    expect(engineResult.ok).toBe(false);
    if (!engineResult.ok) {
      expect(engineResult.code).toBe("LIMIT_EXCEEDED");
    }

    const res = await app.inject({
      method: "POST",
      url: "/formulas/preview",
      payload: { template, variables: {} },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.error?.code).toBe("LIMIT_EXCEEDED");
    await app.close();
  }, 15_000);

  it("records execution log for preview when formulaId is provided (FR-021)", async () => {
    const company = await prisma.company.create({
      data: { name: "Acme", slug: `acme-${Date.now()}` },
    });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-${Date.now()}`, companyId: company.id },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: ws.id, userId, role: "MEMBER", isActive: true },
    });
    await assignRole(ws.id, userId, {
      view_formulas: "workspace",
      create_formulas: true,
      edit_formulas: "workspace",
    });

    const formula = await prisma.formula.create({
      data: {
        workspaceId: ws.id,
        name: "Preview target",
        slug: "preview-target",
        template: "Hi {{ name }}",
        declaredInputs: [{ key: "name", type: "string", required: true }],
        readsPlatformData: false,
        currentVersion: 1,
        status: "draft",
        accessMode: "authenticated",
        token: `tok-${Date.now()}`,
        ownerId: userId,
        createdById: userId,
      },
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/formulas/preview",
      payload: {
        template: "Hi {{ name }}",
        variables: { name: "Ada" },
        formulaId: formula.id,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.output).toBe("Hi Ada");
    await app.close();

    await new Promise((r) => setTimeout(r, 500));
    const logs = await prisma.formulaExecutionLog.findMany({
      where: { formulaId: formula.id, source: "playground" },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.outcome).toBe("ok");
    expect(logs[0]?.callerId).toBe(userId);
    expect(logs[0]?.cache).toBe("n/a");
  });

  it("returns 401 when unauthenticated", async () => {
    actingUserId = "";
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/formulas/preview",
      payload: {
        template: "hello {{ name }}",
        variables: { name: "world" },
      },
    });

    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
    await app.close();
  });
});
