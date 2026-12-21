import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { getPort, resetEditionForTests, setEditionPorts } from "../../edition/registry.js";
import authPolicyRoute from "../auth-policy.route.js";

vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return {
    ...actual,
    assertCapability: vi.fn(async () => ({ ok: true as const })),
  };
});

let companyId: string, userId: string;

async function buildApp(asUser: string | null) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("preHandler", async (request) => {
    if (asUser) (request as unknown as { user: { id: string } }).user = { id: asUser };
  });
  await app.register(authPolicyRoute);
  await app.ready();
  return app;
}

beforeEach(async () => {
  const policy = getPort("policy");
  resetEditionForTests();
  setEditionPorts({ policy: { ...policy, ssoPolicyWritable: () => true } }, "cloud");
  await prisma.authPolicyViolation.deleteMany({});
  await prisma.companyAuthPolicy.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.company.deleteMany({});
  const c = await prisma.company.create({ data: { name: "R", slug: "r-co" } });
  companyId = c.id;
  const u = await prisma.user.create({
    data: { clerkId: "user_r_1", email: "r@example.com", name: "R" },
  });
  userId = u.id;
  await prisma.companyMember.create({
    data: { companyId, userId, isActive: true, role: "OWNER" },
  });
});

describe("auth policy route", () => {
  it("returns off/off and live counts when no policy row exists", async () => {
    const app = await buildApp(userId);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/auth/policy` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.ssoMode).toBe("off");
    expect(body.data.compliance.members).toBe(1);
  });

  it("rejects an unauthenticated caller", async () => {
    const app = await buildApp(null);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/auth/policy` });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a caller who is not a member of the company", async () => {
    const other = await prisma.user.create({
      data: { clerkId: "user_r_2", email: "r2@example.com", name: "R2" },
    });
    const app = await buildApp(other.id);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/auth/policy` });
    expect(res.statusCode).toBe(403);
  });

  it("upserts the policy on PUT", async () => {
    const app = await buildApp(userId);
    const res = await app.inject({
      method: "PUT",
      url: `/companies/${companyId}/auth/policy`,
      payload: { ssoMode: "warn", mfaMode: "enforce" },
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.companyAuthPolicy.findUnique({ where: { companyId } });
    expect(row?.ssoMode).toBe("warn");
    expect(row?.mfaMode).toBe("enforce");
  });

  it("refuses an invalid mode", async () => {
    const app = await buildApp(userId);
    const res = await app.inject({
      method: "PUT",
      url: `/companies/${companyId}/auth/policy`,
      payload: { ssoMode: "sometimes" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("counts recent violations in the readout", async () => {
    await prisma.authPolicyViolation.create({
      data: { companyId, userId, control: "mfa", mode: "warn" },
    });
    const app = await buildApp(userId);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/auth/policy` });
    expect(res.json().data.compliance.recentViolations).toBe(1);
  });

  it("normalises an unrecognised stored mode to off on read", async () => {
    // Bypasses PUT's Zod validation on purpose — simulates a seeded or
    // hand-edited row with a typo'd mode. policy-resolve.service.ts treats
    // any unrecognised value as "off"; the readout must say the same thing
    // an admin would otherwise believe the policy is still enforcing.
    await prisma.companyAuthPolicy.create({
      data: { companyId, ssoMode: "sometimes", mfaMode: "warn" },
    });
    const app = await buildApp(userId);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/auth/policy` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.ssoMode).toBe("off");
    expect(body.data.mfaMode).toBe("warn");
  });

  it("refuses a plain MEMBER reading the policy", async () => {
    const plain = await prisma.user.create({
      data: { clerkId: "user_r_3", email: "r3@example.com", name: "R3" },
    });
    await prisma.companyMember.create({
      data: { companyId, userId: plain.id, isActive: true, role: "MEMBER" },
    });
    const app = await buildApp(plain.id);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/auth/policy` });
    expect(res.statusCode).toBe(403);
  });

  it("refuses a plain MEMBER writing the policy", async () => {
    const plain = await prisma.user.create({
      data: { clerkId: "user_r_4", email: "r4@example.com", name: "R4" },
    });
    await prisma.companyMember.create({
      data: { companyId, userId: plain.id, isActive: true, role: "MEMBER" },
    });
    const app = await buildApp(plain.id);
    const res = await app.inject({
      method: "PUT",
      url: `/companies/${companyId}/auth/policy`,
      payload: { ssoMode: "enforce" },
    });
    expect(res.statusCode).toBe(403);
    const row = await prisma.companyAuthPolicy.findUnique({ where: { companyId } });
    expect(row).toBeNull();
  });

  it("an ADMIN (not just OWNER) can read and write the policy", async () => {
    const admin = await prisma.user.create({
      data: { clerkId: "user_r_5", email: "r5@example.com", name: "R5" },
    });
    await prisma.companyMember.create({
      data: { companyId, userId: admin.id, isActive: true, role: "ADMIN" },
    });
    const app = await buildApp(admin.id);
    const getRes = await app.inject({ method: "GET", url: `/companies/${companyId}/auth/policy` });
    expect(getRes.statusCode).toBe(200);
    const putRes = await app.inject({
      method: "PUT",
      url: `/companies/${companyId}/auth/policy`,
      payload: { ssoMode: "warn" },
    });
    expect(putRes.statusCode).toBe(200);
  });
});
