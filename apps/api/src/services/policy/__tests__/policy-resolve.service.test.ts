import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { resolveCompanyId, resolveEffectivePolicy } from "../policy-resolve.service.js";

let strictId: string, laxId: string, userId: string, wsStrictId: string;

beforeEach(async () => {
  await prisma.companyAuthPolicy.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.company.deleteMany({});

  const strict = await prisma.company.create({ data: { name: "Strict", slug: "strict" } });
  const lax = await prisma.company.create({ data: { name: "Lax", slug: "lax" } });
  strictId = strict.id; laxId = lax.id;

  const u = await prisma.user.create({
    data: { clerkId: "user_policy_1", email: "p@example.com", name: "P" },
  });
  userId = u.id;
  await prisma.companyMember.create({ data: { companyId: strictId, userId, isActive: true } });
  await prisma.companyMember.create({ data: { companyId: laxId, userId, isActive: true } });

  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: "ws-strict", companyId: strictId, updatedAt: new Date() },
  });
  wsStrictId = ws.id;

  await prisma.companyAuthPolicy.create({
    data: { companyId: strictId, ssoMode: "enforce", mfaMode: "enforce" },
  });
  await prisma.companyAuthPolicy.create({
    data: { companyId: laxId, ssoMode: "off", mfaMode: "off" },
  });
});

describe("resolveCompanyId", () => {
  it("reads companyId straight from params", async () => {
    expect(await resolveCompanyId(prisma, { companyId: strictId })).toBe(strictId);
  });

  it("derives the company from a workspaceId", async () => {
    expect(await resolveCompanyId(prisma, { workspaceId: wsStrictId })).toBe(strictId);
  });

  it("returns null when the request names no company context", async () => {
    expect(await resolveCompanyId(prisma, {})).toBeNull();
  });

  it("returns null for an unknown workspace rather than throwing", async () => {
    expect(await resolveCompanyId(prisma, { workspaceId: "ws_does_not_exist" })).toBeNull();
  });
});

describe("resolveEffectivePolicy", () => {
  it("uses the governing company's policy when there is context", async () => {
    const p = await resolveEffectivePolicy(prisma, userId, laxId);
    expect(p.ssoMode).toBe("off");
    expect(p.mfaMode).toBe("off");
  });

  it("with no context, the strictest policy across the user's companies wins", async () => {
    const p = await resolveEffectivePolicy(prisma, userId, null);
    expect(p.ssoMode).toBe("enforce");
    expect(p.mfaMode).toBe("enforce");
  });

  it("treats a company with no policy row as off", async () => {
    const bare = await prisma.company.create({ data: { name: "Bare", slug: "bare" } });
    const p = await resolveEffectivePolicy(prisma, userId, bare.id);
    expect(p.ssoMode).toBe("off");
    expect(p.mfaMode).toBe("off");
  });

  it("ignores companies the user is not an active member of", async () => {
    await prisma.companyMember.updateMany({
      where: { companyId: strictId, userId },
      data: { isActive: false },
    });
    const p = await resolveEffectivePolicy(prisma, userId, null);
    expect(p.ssoMode).toBe("off");
  });

  it("treats an unrecognised mode value as off", async () => {
    const garbage = await prisma.company.create({ data: { name: "Garbage", slug: "garbage" } });
    await prisma.companyAuthPolicy.create({
      data: { companyId: garbage.id, ssoMode: "sometimes", mfaMode: "off" },
    });
    const p = await resolveEffectivePolicy(prisma, userId, garbage.id);
    expect(p.ssoMode).toBe("off");
  });

  it("does not let a garbage mode value poison the strictest-wins calculation", async () => {
    const garbage = await prisma.company.create({ data: { name: "Garbage2", slug: "garbage2" } });
    await prisma.companyMember.create({ data: { companyId: garbage.id, userId, isActive: true } });
    await prisma.companyAuthPolicy.create({
      data: { companyId: garbage.id, ssoMode: "sometimes", mfaMode: "sometimes" },
    });
    // strictId already has mfaMode: "enforce" from beforeEach.
    const p = await resolveEffectivePolicy(prisma, userId, null);
    expect(p.mfaMode).toBe("enforce");
  });

  it("resolves warn as the strictest mode in a mixed off/warn membership", async () => {
    await prisma.companyAuthPolicy.update({
      where: { companyId: strictId },
      data: { ssoMode: "warn", mfaMode: "warn" },
    });
    // laxId already has ssoMode/mfaMode: "off" from beforeEach.
    const p = await resolveEffectivePolicy(prisma, userId, null);
    expect(p.ssoMode).toBe("warn");
    expect(p.mfaMode).toBe("warn");
  });
});
