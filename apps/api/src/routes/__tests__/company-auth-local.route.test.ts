import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma, resetDb } from "../../__tests__/setup.js";
import companyAuthLocalRoute from "../company-auth-local.route.js";
import * as passwords from "../../services/auth/password.service.js";
import { AUTH_ADMIN_SELF_ACTION } from "@axon/shared-types";

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.addHook("onRequest", async (request) => {
    const bearer = request.headers.authorization?.replace("Bearer ", "");
    if (!bearer?.startsWith("user:")) return;
    const userId = bearer.slice(5);
    request.user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    request.authKind = "clerk";
  });
  await app.register(companyAuthLocalRoute);
});
afterAll(() => app.close());

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("APP_URL", "https://app.example.test");
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
});
afterEach(() => vi.unstubAllEnvs());

async function seed() {
  const admin = await prisma.user.create({
    data: { clerkId: `local_adm_${Date.now()}`, email: `adm-${Date.now()}@example.test`, name: "Admin" },
  });
  const target = await prisma.user.create({
    data: { clerkId: `local_tgt_${Date.now()}`, email: `tgt-${Date.now()}@example.test`, name: "Target" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Co",
      slug: `co-${Math.random().toString(36).slice(2, 8)}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
    },
  });
  await prisma.companyMember.createMany({
    data: [
      { companyId: company.id, userId: admin.id, role: "ADMIN", isActive: true },
      { companyId: company.id, userId: target.id, role: "MEMBER", isActive: true },
    ],
  });
  await prisma.localCredential.create({
    data: { userId: target.id, passwordHash: await passwords.hashPassword("target-pass-11") },
  });
  return { admin, target, companyId: company.id };
}

describe("company auth local routes", () => {
  it("returns a reset URL for a member", async () => {
    const { admin, target, companyId } = await seed();
    const res = await app.inject({
      method: "POST",
      url: `/companies/${companyId}/members/${target.id}/reset-password-link`,
      headers: { authorization: `Bearer user:${admin.id}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.resetUrl).toMatch(/^https:\/\//);
  });

  it("refuses self reset", async () => {
    const { admin, companyId } = await seed();
    await prisma.localCredential.create({
      data: { userId: admin.id, passwordHash: await passwords.hashPassword("adm-pass-11") },
    });
    const res = await app.inject({
      method: "POST",
      url: `/companies/${companyId}/members/${admin.id}/reset-password-link`,
      headers: { authorization: `Bearer user:${admin.id}` },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe(AUTH_ADMIN_SELF_ACTION);
  });
});
