/**
 * Review round (spec 078) — every handler that can return a plan refusal
 * answers 403 through sendPlanError's envelope
 * `{ success: false, error: { code, message, details } }`, never the generic
 * 400 mapping (webhook-subscriptions.route.ts is the reference shape).
 *
 * The gated services are replaced by a single refusal so ONLY the route
 * mapping is under test; the gates themselves are proven in
 * capability-entry-points.test.ts and the *-plan-gate.test.ts files.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import type { Prisma } from "@prisma/client";

const REFUSAL = {
  error: "PLAN_CAPABILITY_REQUIRED",
  message: "Your Free plan does not include this capability. Upgrade to access it.",
  details: { capability: "capability", planKey: "FREE", upgradeUrl: "/companies/acme/settings/billing" },
};

vi.mock("../../services/integration.service.js", async (original) => ({
  ...(await original<typeof import("../../services/integration.service.js")>()),
  createWebhookEndpoint: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/page/page-domain.service.js", async (original) => ({
  ...(await original<typeof import("../../services/page/page-domain.service.js")>()),
  addDomain: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/page/page-portal.service.js", async (original) => ({
  ...(await original<typeof import("../../services/page/page-portal.service.js")>()),
  createPortal: vi.fn(async () => REFUSAL),
  inviteGuest: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/page/page-automation.service.js", async (original) => ({
  ...(await original<typeof import("../../services/page/page-automation.service.js")>()),
  createAutomation: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/page/page-schedule.service.js", async (original) => ({
  ...(await original<typeof import("../../services/page/page-schedule.service.js")>()),
  createSchedule: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/data-table-api/data-table-api.service.js", async (original) => ({
  ...(await original<typeof import("../../services/data-table-api/data-table-api.service.js")>()),
  createDataTableApi: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/data-table-api/data-table-api-key.service.js", async (original) => ({
  ...(await original<typeof import("../../services/data-table-api/data-table-api-key.service.js")>()),
  issueKey: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/formula/formula.service.js", async (original) => ({
  ...(await original<typeof import("../../services/formula/formula.service.js")>()),
  publishFormula: vi.fn(async () => REFUSAL),
  updateFormula: vi.fn(async () => REFUSAL),
  acknowledgePublicFormula: vi.fn(async () => REFUSAL),
  runFormula: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/formula/formula-api-key.service.js", async (original) => ({
  ...(await original<typeof import("../../services/formula/formula-api-key.service.js")>()),
  issueKey: vi.fn(async () => REFUSAL),
}));
vi.mock("../../services/policy/auth-policy.service.js", async (original) => ({
  ...(await original<typeof import("../../services/policy/auth-policy.service.js")>()),
  upsertPolicy: vi.fn(async () => REFUSAL),
}));

import { prisma } from "../../__tests__/setup.js";
import integrationsRoute from "../integrations.route.js";
import publishingRoute from "../publishing.route.js";
import portalRoute from "../portal.route.js";
import pageAutomationsRoute from "../page-automations.route.js";
import pageSchedulesRoute from "../page-schedules.route.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import formulasRoute from "../formulas.route.js";
import authPolicyRoute from "../auth-policy.route.js";

let workspaceId = "";
let companyId = "";
let userId = "";
let pageId = "";
let formulaId = "";

async function seedWorld(): Promise<void> {
  const user = await prisma.user.create({
    data: { clerkId: "plan_refusal_admin", email: "plan-refusal@example.com", name: "Refusal Owner" },
  });
  userId = user.id;
  const company = await prisma.company.create({
    data: { name: "Refusal Co", slug: `refusal-co-${Date.now()}` },
  });
  companyId = company.id;
  const ws = await prisma.workspace.create({
    data: { name: "Refusal WS", slug: `refusal-ws-${Date.now()}`, companyId: company.id },
  });
  workspaceId = ws.id;
  const ownerRole = await prisma.workspaceRole.create({
    data: {
      workspaceId: ws.id,
      name: BUILT_IN_ROLE_DEFAULTS.OWNER.name,
      description: BUILT_IN_ROLE_DEFAULTS.OWNER.description,
      isBuiltIn: true,
      capabilities: BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities as Prisma.InputJsonValue,
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: ws.id, userId: user.id, role: "OWNER", roleId: ownerRole.id, isActive: true },
  });
  const page = await prisma.page.create({
    data: { workspaceId: ws.id, ownerId: user.id, title: "Refusal page" },
  });
  pageId = page.id;
  const formula = await prisma.formula.create({
    data: {
      workspaceId: ws.id,
      name: "Refusal formula",
      slug: `refusal-${Date.now()}`,
      template: "Hello",
      currentVersion: 1,
      status: "draft",
      accessMode: "authenticated",
      token: `tok-${Date.now()}`,
      ownerId: user.id,
      createdById: user.id,
    },
  });
  formulaId = formula.id;
}

beforeEach(async () => {
  await prisma.webhookEndpoint.deleteMany({});
  await prisma.formulaApiKey.deleteMany({});
  await prisma.formulaVersion.deleteMany({});
  await prisma.formula.deleteMany({});
  await prisma.page.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.companyAuthPolicy.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  await seedWorld();
});

function expectPlanEnvelope(status: number, body: { success?: boolean; error?: { code?: string; message?: string; details?: unknown } }): void {
  expect(status).toBe(403);
  expect(body.success).toBe(false);
  expect(body.error?.code).toBe("PLAN_CAPABILITY_REQUIRED");
  expect(body.error?.message).toBe(REFUSAL.message);
  expect(body.error?.details).toEqual(REFUSAL.details);
}

type App = FastifyInstance;
async function withRoutePlugin(register: (app: App) => Promise<void>, fn: (app: App) => Promise<void>): Promise<void> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request) => {
    request.user = await prisma.user.findUnique({ where: { id: userId } });
  });
  app.decorate("requirePermission", () => async () => {});
  await register(app);
  await app.ready();
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

describe("plan refusals answer 403 with the standard envelope", () => {
  it("POST /workspaces/:workspaceId/webhook-endpoints (outbound create)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(integrationsRoute); },
      async (app) => {
        const res = await app.inject({
          method: "POST",
          url: `/workspaces/${workspaceId}/webhook-endpoints`,
          payload: { name: "Outbound", events: ["task.created"], url: "https://hooks.example.test/x", isInbound: false },
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /workspaces/:workspaceId/domains (customDomains gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(publishingRoute); },
      async (app) => {
        const res = await app.inject({
          method: "POST",
          url: `/workspaces/${workspaceId}/domains`,
          payload: { domain: "docs.example.test" },
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /workspaces/:workspaceId/portals (guestPortals gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(portalRoute); },
      async (app) => {
        const res = await app.inject({
          method: "POST",
          url: `/workspaces/${workspaceId}/portals`,
          payload: { name: "Portal", rootPageId: pageId },
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /pages/:pageId/automations (pageAutomations gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(pageAutomationsRoute); },
      async (app) => {
        const res = await app.inject({
          method: "POST",
          url: `/pages/${pageId}/automations`,
          payload: { name: "Automation", trigger: {}, actions: [] },
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /workspaces/:workspaceId/page-schedules (pageAutomations gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(pageSchedulesRoute); },
      async (app) => {
        const res = await app.inject({
          method: "POST",
          url: `/workspaces/${workspaceId}/page-schedules`,
          payload: { templateId: pageId, name: "Weekly", cronExpression: "0 0 * * *", timezone: "UTC", variableExpressions: {} },
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /base-tables/:tableId/apis (dataApis gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(dataTableApisRoute); },
      async (app) => {
        const res = await app.inject({
          method: "POST",
          url: `/base-tables/table-1/apis`,
          payload: { name: "API", accessMode: "authenticated", exposedFieldIds: ["f1"], queryableFieldIds: [] },
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /data-table-apis/:id/keys (dataApis gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(dataTableApisRoute); },
      async (app) => {
        const res = await app.inject({
          method: "POST",
          url: `/data-table-apis/api-1/keys`,
          payload: {},
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /formulas/:id/publish (dataApis gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(formulasRoute); },
      async (app) => {
        const res = await app.inject({ method: "POST", url: `/formulas/${formulaId}/publish` });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("PATCH /formulas/:id moving the status to published (dataApis gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(formulasRoute); },
      async (app) => {
        const res = await app.inject({
          method: "PATCH",
          url: `/formulas/${formulaId}`,
          payload: { status: "published" },
        });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /formulas/:id/acknowledge-public (dataApis gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(formulasRoute); },
      async (app) => {
        const res = await app.inject({ method: "POST", url: `/formulas/${formulaId}/acknowledge-public` });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("POST /formulas/:id/keys (dataApis gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(formulasRoute); },
      async (app) => {
        const res = await app.inject({ method: "POST", url: `/formulas/${formulaId}/keys`, payload: {} });
        expectPlanEnvelope(res.statusCode, res.json());
      },
    );
  });

  it("PUT /companies/:companyId/auth/policy ssoMode=warn (sso gate)", async () => {
    await withRoutePlugin(
      async (app) => { await app.register(authPolicyRoute); },
      async (app) => {
        const res = await app.inject({
          method: "PUT",
          url: `/companies/${companyId}/auth/policy`,
          payload: { ssoMode: "warn" },
        });
        expectPlanEnvelope(res.statusCode, res.json());
        const row = await prisma.companyAuthPolicy.findUnique({ where: { companyId } });
        expect(row).toBeNull();
      },
    );
  });
});
