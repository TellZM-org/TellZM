/**
 * Review round (spec 078) — the outboundWebhooks plan capability gates
 * creating an outbound webhook endpoint (integration.service.createWebhookEndpoint),
 * while inbound endpoints and updates stay ungated. The check itself is
 * covered by capability-gates.test.ts; here it is replaced by a refusal so
 * only the wiring is under test — against the REAL database, unlike
 * capability-entry-points.test.ts's proxy fake.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const assertCapability = vi.hoisted(() => vi.fn());
vi.mock("../../edition/entitlements.js", async (original) => ({
  ...(await original<typeof import("../../edition/entitlements.js")>()),
  assertCapability,
}));

import { prisma } from "../../__tests__/setup.js";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import {
  createWebhookEndpoint,
  updateWebhookEndpoint,
} from "../integration.service.js";

// The create path encrypts the signing secret.
if (!process.env["ENCRYPTION_KEY"]) {
  process.env["ENCRYPTION_KEY"] = "0".repeat(64);
}

const REFUSAL = {
  error: "PLAN_CAPABILITY_REQUIRED",
  message: "Your Free plan does not include the outboundWebhooks capability. Upgrade to access it.",
  details: { capability: "outboundWebhooks", planKey: "FREE", upgradeUrl: "/companies/acme/settings/billing" },
};

let workspaceId = "";
let userId = "";

async function seedWorld(): Promise<void> {
  const user = await prisma.user.create({
    data: { clerkId: "wh_gate_owner", email: "wh-gate@example.com", name: "WH Gate Owner" },
  });
  userId = user.id;
  const ws = await prisma.workspace.create({
    data: {
      name: "WH Gate WS",
      slug: `wh-gate-${Date.now()}`,
      company: { create: { name: "WH Gate Co", slug: `wh-gate-co-${Date.now()}` } },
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

beforeEach(async () => {
  await prisma.webhookEndpoint.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  await seedWorld();
  assertCapability.mockReset();
  assertCapability.mockResolvedValue({ ok: false, error: REFUSAL });
});

describe("outbound webhook endpoints are plan-gated (review item 1)", () => {
  it("creating an OUTBOUND endpoint is refused and writes nothing", async () => {
    const result = await createWebhookEndpoint(prisma, workspaceId, userId, {
      name: "Outbound",
      events: ["task.created"],
      url: "https://hooks.example.test/axon",
      isInbound: false,
    });
    expect(result).toMatchObject({ error: "PLAN_CAPABILITY_REQUIRED" });
    expect(assertCapability).toHaveBeenCalledTimes(1);
    expect(assertCapability.mock.calls[0]?.[1]).toEqual({ workspaceId });
    expect(assertCapability.mock.calls[0]?.[2]).toBe("outboundWebhooks");
    const rows = await prisma.webhookEndpoint.findMany({});
    expect(rows).toHaveLength(0);
  });

  it("creating an INBOUND endpoint is NOT gated and succeeds", async () => {
    const result = await createWebhookEndpoint(prisma, workspaceId, userId, {
      name: "Inbound",
      events: ["inbound.event"],
      isInbound: true,
    });
    expect(assertCapability).not.toHaveBeenCalled();
    const created = "data" in result ? result.data : null;
    if (!created) throw new Error("inbound endpoint refused");
    expect(created.isInbound).toBe(true);
  });

  it("updating an endpoint cannot switch it to outbound (no ungated path in)", async () => {
    const created = await createWebhookEndpoint(prisma, workspaceId, userId, {
      name: "Inbound",
      events: ["inbound.event"],
      isInbound: true,
    });
    if (!("data" in created)) throw new Error("setup: inbound endpoint not created");
    assertCapability.mockClear();

    // The body carries isInbound:false — an update path that honoured it
    // would be a second way in without the gate.
    const result = await updateWebhookEndpoint(prisma, created.data.id, userId, {
      name: "Renamed",
      isInbound: false,
    } as never);
    expect(assertCapability).not.toHaveBeenCalled();
    const updated = "data" in result ? result.data : null;
    if (!updated) throw new Error("update refused");
    expect(updated.isInbound).toBe(true);
  });
});
