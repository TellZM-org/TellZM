/**
 * Review round (spec 078 item 2) — publishing a formula, moving its status to
 * published through updateFormula, acknowledging public exposure, and issuing
 * a formula API key are gated on the dataApis plan capability, not only the
 * published run. The run-time check in runPublishedFormula is left as it is
 * (owner has not decided it). The check itself is covered by
 * capability-gates.test.ts; here it is replaced by a refusal so only the
 * wiring is under test.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const assertCapability = vi.hoisted(() => vi.fn());
vi.mock("../../../edition/entitlements.js", async (original) => ({
  ...(await original<typeof import("../../../edition/entitlements.js")>()),
  assertCapability,
}));

import { prisma } from "../../../__tests__/setup.js";
import { generateToken } from "../../data-table-api/keygen.js";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import {
  publishFormula,
  updateFormula,
  acknowledgePublicFormula,
} from "../formula.service.js";
import { issueKey } from "../formula-api-key.service.js";

const REFUSAL = {
  error: "PLAN_CAPABILITY_REQUIRED",
  message: "Your Free plan does not include the dataApis capability. Upgrade to access it.",
  details: { capability: "dataApis", planKey: "FREE", upgradeUrl: "/companies/acme/settings/billing" },
};

let workspaceId = "";
let editorId = "";

async function seedWorld(): Promise<void> {
  const user = await prisma.user.create({
    data: { clerkId: "formula_gate_editor", email: "formula-gate@example.com", name: "Gate Editor" },
  });
  editorId = user.id;
  const ws = await prisma.workspace.create({
    data: {
      name: "Formula Gate WS",
      slug: `formula-gate-${Date.now()}`,
      company: { create: { name: "Formula Gate Co", slug: `formula-gate-co-${Date.now()}` } },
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

async function createDraftFormula(): Promise<string> {
  const row = await prisma.formula.create({
    data: {
      workspaceId,
      name: "Gate formula",
      slug: `gate-${Date.now()}`,
      template: "Hello {{ name }}",
      declaredInputs: [{ key: "name", type: "string", required: true }] as Prisma.InputJsonValue,
      currentVersion: 1,
      status: "draft",
      accessMode: "authenticated",
      token: generateToken(),
      ownerId: editorId,
      createdById: editorId,
    },
  });
  return row.id;
}

beforeEach(async () => {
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

describe("formula publishing surfaces are plan-gated (review item 2)", () => {
  it("publishFormula is refused and the formula stays a draft", async () => {
    const id = await createDraftFormula();
    const result = await publishFormula(prisma, editorId, id);
    expect(result).toMatchObject({ error: "PLAN_CAPABILITY_REQUIRED" });
    expect(assertCapability.mock.calls[0]?.[2]).toBe("dataApis");
    expect(assertCapability.mock.calls[0]?.[1]).toEqual({ workspaceId });
    const row = await prisma.formula.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("draft");
  });

  it("updateFormula moving the status to published is refused", async () => {
    const id = await createDraftFormula();
    const result = await updateFormula(prisma, editorId, id, { status: "published" });
    expect(result).toMatchObject({ error: "PLAN_CAPABILITY_REQUIRED" });
    const row = await prisma.formula.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("draft");
  });

  it("updateFormula that does not move the status to published is NOT gated", async () => {
    const id = await createDraftFormula();
    const result = await updateFormula(prisma, editorId, id, { name: "Renamed" });
    expect(assertCapability).not.toHaveBeenCalled();
    expect("data" in result).toBe(true);
  });

  it("updateFormula keeping an already-published formula published is NOT gated", async () => {
    const id = await createDraftFormula();
    await prisma.formula.update({ where: { id }, data: { status: "published" } });
    const result = await updateFormula(prisma, editorId, id, { name: "Renamed" });
    expect(assertCapability).not.toHaveBeenCalled();
    expect("data" in result).toBe(true);
  });

  it("acknowledgePublicFormula is refused and the formula stays private", async () => {
    const id = await createDraftFormula();
    const result = await acknowledgePublicFormula(prisma, editorId, id);
    expect(result).toMatchObject({ error: "PLAN_CAPABILITY_REQUIRED" });
    const row = await prisma.formula.findUniqueOrThrow({ where: { id } });
    expect(row.publicAcknowledgedAt).toBeNull();
    expect(row.accessMode).toBe("authenticated");
  });

  it("issueKey is refused and no key row is written", async () => {
    const id = await createDraftFormula();
    const result = await issueKey(prisma, editorId, id, "ci key");
    expect(result).toMatchObject({ error: "PLAN_CAPABILITY_REQUIRED" });
    expect(await prisma.formulaApiKey.count()).toBe(0);
  });

  it("with the capability allowed, publishing succeeds (gate is create-time only)", async () => {
    assertCapability.mockResolvedValue({ ok: true });
    const id = await createDraftFormula();
    const result = await publishFormula(prisma, editorId, id);
    expect("data" in result).toBe(true);
    const row = await prisma.formula.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("published");
  });
});
