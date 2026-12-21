import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { getTwoStepStatus } from "../two-step-status.service.js";

describe("getTwoStepStatus", () => {
  it("reports enabled, recovery count and company-wide enforce requirement", async () => {
    const n = Math.random().toString(36).slice(2, 8);
    const user = await prisma.user.create({
      data: { clerkId: `local_${n}`, email: `ts-${n}@example.test`, name: "U" },
    });
    const company = await prisma.company.create({
      data: { name: "Co", slug: `co-${n}` },
    });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: user.id, role: "MEMBER", isActive: true },
    });
    await prisma.companyAuthPolicy.create({
      data: { companyId: company.id, ssoMode: "off", mfaMode: "enforce" },
    });
    const enabledAt = new Date();
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: "scrypt$1", totpEnabledAt: enabledAt },
    });
    await prisma.recoveryCode.createMany({
      data: [
        { userId: user.id, codeHash: "h1" },
        { userId: user.id, codeHash: "h2", usedAt: new Date() },
      ],
    });

    const status = await getTwoStepStatus(prisma, user.id);
    expect(status.enabled).toBe(true);
    expect(status.required).toBe(true);
    expect(status.recoveryCodesLeft).toBe(1);
  });

  it("returns zero recovery codes when two-step is off", async () => {
    const n = Math.random().toString(36).slice(2, 8);
    const user = await prisma.user.create({
      data: { clerkId: `local_${n}`, email: `off-${n}@example.test`, name: "U" },
    });
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: "scrypt$1", totpEnabledAt: null },
    });
    await prisma.recoveryCode.create({ data: { userId: user.id, codeHash: "h1" } });

    const status = await getTwoStepStatus(prisma, user.id);
    expect(status.enabled).toBe(false);
    expect(status.required).toBe(false);
    expect(status.recoveryCodesLeft).toBe(0);
  });
});