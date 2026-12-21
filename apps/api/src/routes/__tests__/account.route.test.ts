/**
 * DELETE /users/me — account closure route (spec 078 T129, contracts
 * api-changes.md "Signed-in" table).
 *
 * Pins the route contract: 401 anonymous, body confirmEmail validated
 * (400 VALIDATION on mismatch), 409 SOLE_OWNER with the blocking companies
 * in `details`, 200 { anonymised } otherwise — and a second call answers
 * anonymised: false. The closure service itself is covered by
 * services/account/__tests__/account-closure.test.ts (T119); here the
 * identity provider is likewise mocked at the SDK boundary.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import {
  deleteIdentityMock,
  installAuthPortSessionStub,
  verifySessionTokenMock,
} from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";

process.env["CLERK_SECRET_KEY"] ??= "sk_test_account_route";


import { prisma } from "../../__tests__/setup.js";
import accountRoute from "../account.route.js";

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
  await app.register(accountRoute);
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

beforeEach(() => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  actingUserId = "";
});

const sfx = () => Math.random().toString(36).slice(2, 9);

describe("DELETE /users/me", () => {
  it("401 without an authenticated user", async () => {
    const res = await app.inject({ method: "DELETE", url: "/users/me", payload: { confirmEmail: "x@example.com" } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    expect(deleteIdentityMock).not.toHaveBeenCalled();
  });

  it("400 VALIDATION when confirmEmail does not match — nothing changes", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `me-${sfx()}@example.com`, name: "Route User" },
    });
    actingUserId = user.id;

    const res = await app.inject({
      method: "DELETE",
      url: "/users/me",
      payload: { confirmEmail: "wrong@example.com" },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION");
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.anonymisedAt).toBeNull();
    expect(deleteIdentityMock).not.toHaveBeenCalled();
  });

  it("200 anonymised: true — the account is closed and the identity removed at the provider", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `me-${sfx()}@example.com`, name: "Route User" },
    });
    actingUserId = user.id;

    const res = await app.inject({
      method: "DELETE",
      url: "/users/me",
      payload: { confirmEmail: user.email },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.anonymised).toBe(true);
    expect(deleteIdentityMock).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, clerkId: user.clerkId }));
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row?.email).toBe(`closed+${user.id}@accounts.invalid`);
    expect(row?.anonymisedAt).not.toBeNull();
  });

  it("409 SOLE_OWNER with the companies listed when the caller is a sole owner of an occupied company", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `me-${sfx()}@example.com` },
    });
    const other = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `other-${sfx()}@example.com` },
    });
    const company = await prisma.company.create({ data: { name: "Occupied Co", slug: `co-${sfx()}` } });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: user.id, role: "OWNER", isActive: true },
    });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: other.id, role: "MEMBER", isActive: true },
    });
    actingUserId = user.id;

    const res = await app.inject({
      method: "DELETE",
      url: "/users/me",
      payload: { confirmEmail: user.email },
    });

    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.error.code).toBe("SOLE_OWNER");
    expect(body.error.details.companies.map((c: { companyId: string }) => c.companyId)).toContain(
      company.id,
    );
    expect(deleteIdentityMock).not.toHaveBeenCalled();
  });

  it("a second call answers anonymised: false (idempotent)", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `me-${sfx()}@example.com` },
    });
    actingUserId = user.id;

    const first = await app.inject({ method: "DELETE", url: "/users/me", payload: { confirmEmail: user.email } });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.anonymised).toBe(true);

    const second = await app.inject({ method: "DELETE", url: "/users/me", payload: { confirmEmail: user.email } });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.anonymised).toBe(false);
    expect(deleteIdentityMock).toHaveBeenCalledTimes(1);
  });

  it("403 for a token that is not a signed-in person (assistant, demo or service token) — nothing changes", async () => {
    const user = await prisma.user.create({
      data: { clerkId: `clerk_${sfx()}`, email: `tok-${sfx()}@example.com`, name: "Token Caller" },
    });
    actingUserId = user.id;
    actingAuthKind = "machine";
    try {
      const res = await app.inject({
        method: "DELETE",
        url: "/users/me",
        payload: { confirmEmail: user.email },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("FORBIDDEN");
      const row = await prisma.user.findUnique({ where: { id: user.id } });
      expect(row?.anonymisedAt).toBeNull();
      expect(deleteIdentityMock).not.toHaveBeenCalled();
    } finally {
      actingAuthKind = "clerk";
    }
  });
});
