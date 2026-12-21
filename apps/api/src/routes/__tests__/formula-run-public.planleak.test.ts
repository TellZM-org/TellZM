/**
 * Review round (spec 078 item 4) — the PUBLIC formula run route must not leak
 * the plan name, the capability name or the upgrade link to an anonymous (or
 * API-key) caller: the plan refusal is generic + 403. A signed-in member
 * running the formula inside the app (POST /formulas/:id/run) still receives
 * the full refusal, answered 403 through sendPlanError.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";

const REFUSAL = {
  error: "PLAN_CAPABILITY_REQUIRED",
  message: "Your Free plan does not include the dataApis capability. Upgrade to access it.",
  details: { capability: "dataApis", planKey: "FREE", upgradeUrl: "/companies/acme/settings/billing" },
};

const assertCapability = vi.hoisted(() => vi.fn());
vi.mock("../../edition/entitlements.js", async (original) => ({
  ...(await original<typeof import("../../edition/entitlements.js")>()),
  assertCapability,
}));

import { prisma } from "../../__tests__/setup.js";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import formulaRunPublicRoute from "../formula-run-public.route.js";
import formulasRoute from "../formulas.route.js";
import { generateToken } from "../../services/data-table-api/keygen.js";
import type { FastifyRequest } from "fastify";

let workspaceId = "";
let editorId = "";

async function seedWorld(): Promise<void> {
  const user = await prisma.user.create({
    data: { clerkId: "formula_leak_editor", email: "leak-editor@example.com", name: "Leak Editor" },
  });
  editorId = user.id;
  const ws = await prisma.workspace.create({
    data: {
      name: "Leak WS",
      slug: `leak-ws-${Date.now()}`,
      company: { create: { name: "Leak Co", slug: `leak-co-${Date.now()}` } },
    },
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
}

async function createPublicFormula(): Promise<{ id: string; token: string }> {
  const row = await prisma.formula.create({
    data: {
      workspaceId,
      name: "Leak formula",
      slug: `leak-${Date.now()}`,
      template: "Hello {{ name }}",
      declaredInputs: [{ key: "name", type: "string", required: true }] as Prisma.InputJsonValue,
      currentVersion: 1,
      status: "published",
      accessMode: "public",
      token: generateToken(),
      publicAcknowledgedAt: new Date(),
      cacheTtlSeconds: 0,
      ownerId: editorId,
      createdById: editorId,
    },
  });
  return { id: row.id, token: row.token };
}

async function buildPublicApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(formulaRunPublicRoute);
  await app.ready();
  return app;
}

async function buildMgmtApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: editorId } });
  });
  await app.register(formulasRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  await prisma.formulaExecutionLog.deleteMany({});
  await prisma.formulaApiKey.deleteMany({});
  await prisma.formulaVersion.deleteMany({});
  await prisma.formula.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  await seedWorld();
  assertCapability.mockReset();
  assertCapability.mockResolvedValue({ ok: false, error: REFUSAL });
});

describe("the public formula run does not leak the refusal's plan details (review item 4)", () => {
  it("an ANONYMOUS run gets 403 with a generic message: no plan name, no capability, no upgrade link", async () => {
    const { token } = await createPublicFormula();
    const app = await buildPublicApp();
    const res = await app.inject({
      method: "POST",
      url: `/formula-apis/${token}/run`,
      payload: { variables: { name: "World" } },
    });
    await app.close();

    expect(res.statusCode).toBe(403);
    const body = res.json();
    expect(body.error.code).toBe("PLAN_CAPABILITY_REQUIRED");
    expect(body.error.message).not.toContain("Free");
    expect(body.error.message).not.toContain("dataApis");
    expect(body.error.message).not.toContain("Upgrade");
    expect(body.error.message).not.toContain("upgrade");
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("upgradeUrl");
    expect(raw).not.toContain("planKey");
    expect(raw).not.toContain("FREE");
    expect(body.error.details).toBeUndefined();
  });

  it("a signed-in member running the formula INSIDE the app still gets the full refusal", async () => {
    const { id } = await createPublicFormula();
    const app = await buildMgmtApp();
    const res = await app.inject({
      method: "POST",
      url: `/formulas/${id}/run`,
      payload: { variables: { name: "World" } },
    });
    await app.close();

    expect(res.statusCode).toBe(403);
    const body = res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("PLAN_CAPABILITY_REQUIRED");
    // The full refusal names the plan and the capability and carries the
    // upgrade details.
    expect(body.error.message).toContain("Free");
    expect(body.error.message).toContain("dataApis");
    expect(body.error.details).toEqual(REFUSAL.details);
  });
});
