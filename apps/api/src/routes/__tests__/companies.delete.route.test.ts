/**
 * DELETE /companies/:companyId — owner-only company deletion (spec 078
 * T129, contracts api-changes.md "Signed-in" table).
 *
 * Pins the route contract: 401 anonymous, 403 non-owner, 409
 * SUBSCRIPTION_ACTIVE while a live subscription exists, 400 VALIDATION on a
 * mismatched confirmSlug, 404 for an unknown or already-deleted company,
 * and 200 { deleted: true } soft-deleting the company and its workspaces.
 * The service rules themselves are covered by
 * services/account/__tests__/account-closure.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";

vi.hoisted(() => {
  process.env["CLERK_SECRET_KEY"] ??= "sk_test_companies_delete_route";
});


import { prisma } from "../../__tests__/setup.js";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import companiesRoute from "../companies.route.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

let actingUserId = "";
let actingAuthKind: "clerk" | "machine" = "clerk";

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.addHook("onRequest", async (request) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
    request.authKind = request.user ? actingAuthKind : null;
  });
  await app.register(companiesRoute);
  await app.ready();
  return app;
}

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);
});

const sfx = () => Math.random().toString(36).slice(2, 9);

async function seedOwnerCompany() {
  const owner = await prisma.user.create({
    data: { clerkId: `clerk_${sfx()}`, email: `owner-${sfx()}@example.com` },
  });
  const company = await prisma.company.create({ data: { name: "Delete Co", slug: `co-${sfx()}` } });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  const ws = await prisma.workspace.create({
    data: {
      name: "ws",
      slug: `ws-${sfx()}`,
      companyId: company.id,
      members: { create: { userId: owner.id, role: "OWNER", isActive: true } },
    },
  });
  return { owner, company, ws };
}

async function seedLiveSubscription(companyId: string) {
  const n = sfx();
  await prisma.subscription.create({
    data: {
      companyId,
      planKey: "PRO",
      interval: "MONTH",
      currency: "USD",
      quantity: 2,
      status: "ACTIVE",
      stripeCustomerId: `cus_${n}`,
      stripeSubscriptionId: `sub_${n}`,
      stripeSubscriptionItemId: `si_${n}`,
      stripePriceId: `price_${n}`,
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
  });
}

describe("DELETE /companies/:companyId", () => {
  it("401 without an authenticated user", async () => {
    const { company } = await seedOwnerCompany();
    const res = await app.inject({
      method: "DELETE",
      url: `/companies/${company.id}`,
      payload: { confirmSlug: company.slug },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
  });

  it("403 when the caller is not the company OWNER", async () => {
    const { owner, company } = await seedOwnerCompany();
    const member = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `member-${sfx()}@example.com` },
    });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: member.id, role: "MEMBER", isActive: true },
    });
    actingUserId = member.id;

    const res = await app.inject({
      method: "DELETE",
      url: `/companies/${company.id}`,
      payload: { confirmSlug: company.slug },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
    const row = await prisma.company.findUnique({ where: { id: company.id } });
    expect(row?.deletedAt).toBeNull();
    void owner;
  });

  it.skipIf(!HAS_CLOUD_TREE)("409 SUBSCRIPTION_ACTIVE while a live subscription exists", async () => {
    const { owner, company, ws } = await seedOwnerCompany();
    await seedLiveSubscription(company.id);
    actingUserId = owner.id;

    const res = await app.inject({
      method: "DELETE",
      url: `/companies/${company.id}`,
      payload: { confirmSlug: company.slug },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("SUBSCRIPTION_ACTIVE");
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).toBeNull();
    const wsRow = await prisma.workspace.findUnique({ where: { id: ws.id } });
    expect(wsRow?.deletedAt).toBeNull();
  });

  it.skipIf(!HAS_CLOUD_TREE)("400 VALIDATION when confirmSlug does not match", async () => {
    const { owner, company } = await seedOwnerCompany();
    actingUserId = owner.id;

    const res = await app.inject({
      method: "DELETE",
      url: `/companies/${company.id}`,
      payload: { confirmSlug: "wrong-slug" },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION");
    const row = await prisma.company.findUnique({ where: { id: company.id } });
    expect(row?.deletedAt).toBeNull();
  });

  it("404 for an unknown company", async () => {
    const owner = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `owner-${sfx()}@example.com` },
    });
    actingUserId = owner.id;

    const res = await app.inject({
      method: "DELETE",
      url: "/companies/does-not-exist",
      payload: { confirmSlug: "anything" },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
  });

  it.skipIf(!HAS_CLOUD_TREE)("200 deleted: true — the owner soft-deletes the company and its workspaces", async () => {
    const { owner, company, ws } = await seedOwnerCompany();
    actingUserId = owner.id;

    const res = await app.inject({
      method: "DELETE",
      url: `/companies/${company.id}`,
      payload: { confirmSlug: company.slug },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.deleted).toBe(true);
    const coRow = await prisma.company.findUnique({ where: { id: company.id } });
    expect(coRow?.deletedAt).not.toBeNull();
    const wsRow = await prisma.workspace.findUnique({ where: { id: ws.id } });
    expect(wsRow?.deletedAt).not.toBeNull();
  });

  it("403 for a token that is not a signed-in person, even when it belongs to the owner", async () => {
    const { owner, company } = await seedOwnerCompany();
    actingUserId = owner.id;
    actingAuthKind = "machine";
    try {
      const res = await app.inject({
        method: "DELETE",
        url: `/companies/${company.id}`,
        payload: { confirmSlug: company.slug },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
      const row = await prisma.company.findUnique({ where: { id: company.id } });
      expect(row?.deletedAt).toBeNull();
    } finally {
      actingAuthKind = "clerk";
    }
  });

  it("ends the access that the company holds to workspaces of others (spec 088)", async () => {
    const { owner, company } = await seedOwnerCompany();
    const client = await seedOwnerCompany();
    const { id } = await prisma.companyAccessGrant.create({
      data: { clientCompanyId: client.company.id, agencyCompanyId: company.id, workspaceId: client.ws.id, roleMappings: {} },
    });
    actingUserId = owner.id;
    const res = await app.inject({ method: "DELETE", url: `/companies/${company.id}`, payload: { confirmSlug: company.slug } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.companyAccessGrant.findUniqueOrThrow({ where: { id } })).revokedAt).not.toBeNull();
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: client.ws.id } })).deletedAt).toBeNull();
  });

  it("404 for someone who is not a member of the company", async () => {
    const { company } = await seedOwnerCompany();
    const stranger = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `stranger-${sfx()}@example.com` },
    });
    actingUserId = stranger.id;

    const res = await app.inject({
      method: "DELETE",
      url: `/companies/${company.id}`,
      payload: { confirmSlug: company.slug },
    });

    expect(res.statusCode).toBe(404);
    const row = await prisma.company.findUnique({ where: { id: company.id } });
    expect(row?.deletedAt).toBeNull();
  });
});
