import { describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { communityEntitlements } from "../community/entitlements.js";

describe("community entitlements port", () => {
  it("allows creation and capability checks without limits", async () => {
    const create = await communityEntitlements.assertCanCreate(
      prisma,
      { companyId: "co_test" },
      "project",
    );
    expect(create).toEqual({ ok: true });

    const cap = await communityEntitlements.assertCapability(
      prisma,
      { companyId: "co_test" },
      "mcp",
    );
    expect(cap).toEqual({ ok: true });
  });

  it("reports unlimited seat cap and MCP headroom", async () => {
    const limits = await communityEntitlements.getMcpLimits(prisma, "ws_missing");
    expect(limits.allowMcpConnections).toBe(true);
    expect(limits.maxMcpConnections).toBe(null);
  });

  it("does not write billing audit rows", async () => {
    const before = await prisma.billingAuditLog.count();
    const result = await communityEntitlements.recordBillingAudit(prisma, {
      companyId: "co_test",
      actorType: "SYSTEM",
      action: "limit.would_block",
    });
    expect("data" in result && result.data).toBeDefined();
    const after = await prisma.billingAuditLog.count();
    expect(after).toBe(before);
  });
});
