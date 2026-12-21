import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import Fastify from "fastify";
import { Redis } from "ioredis";
import policyEnforcementPlugin, {
  isExemptPath,
  isExemptPathForCloudSignIn,
  isExemptPathForLocalAccounts,
  anyPolicyRowsExist,
  __resetPolicyExistsCacheForTests,
} from "../policy-enforcement.plugin.js";
import { upsertPolicy } from "../../services/policy/auth-policy.service.js";
import { prisma } from "../../__tests__/setup.js";
import type { AuthClaims } from "../auth.plugin.js";
import authLocalRoute from "../../routes/auth-local.route.js";
import { communityAuth } from "../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../edition/registry.js";

describe("isExemptPath — cloud vs built-in sign-in", () => {
  const cases: Array<{ path: string; method: string; cloud: boolean; local: boolean }> = [
    { path: "/auth/sign-in", method: "POST", cloud: false, local: true },
    { path: "/auth/sign-out", method: "POST", cloud: false, local: true },
    { path: "/auth/totp/confirm", method: "POST", cloud: false, local: true },
    { path: "/users/me", method: "GET", cloud: true, local: true },
    { path: "/users/me", method: "PATCH", cloud: true, local: false },
    { path: "/users/me/page-pins", method: "GET", cloud: false, local: false },
    { path: "/companies/co_1/auth/policy", method: "PUT", cloud: true, local: false },
    { path: "/oauth/authorize", method: "GET", cloud: true, local: false },
    { path: "/uploads/ws/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png", method: "GET", cloud: true, local: false },
    { path: "/workspaces/ws_1/projects", method: "GET", cloud: false, local: false },
  ];

  it.each(cases)("$method $path cloud=$cloud local=$local", ({ path, method, cloud, local }) => {
    expect(isExemptPathForCloudSignIn(path, method)).toBe(cloud);
    expect(isExemptPathForLocalAccounts(path, method)).toBe(local);
    expect(isExemptPath(path, method, false)).toBe(cloud);
    expect(isExemptPath(path, method, true)).toBe(local);
  });
});

describe("isExemptPath", () => {
  it("exempts the enrolment surface, or an enforced user cannot fix their state", () => {
    expect(isExemptPath("/companies/co_1/auth/policy", "GET")).toBe(true);
    expect(isExemptPath("/companies/co_1/auth/domains", "GET")).toBe(true);
  });

  it("keeps the company-auth surface exempt for every method, not just reads — the admin's escape hatch is a POST/PUT to turn the policy off", () => {
    expect(isExemptPath("/companies/co_1/auth/policy", "POST")).toBe(true);
    expect(isExemptPath("/companies/co_1/auth/policy", "PUT")).toBe(true);
    expect(isExemptPath("/companies/co_1/auth/policy", "PATCH")).toBe(true);
    expect(isExemptPath("/companies/co_1/auth/policy", "DELETE")).toBe(true);
  });

  it("exempts the SAML SP so a user can complete SSO sign-in", () => {
    expect(isExemptPath("/auth/saml/acme/acs", "POST")).toBe(true);
    expect(isExemptPath("/auth/saml/session-verified", "GET")).toBe(true);
  });

  it("exempts identity reads the app needs to render an enrolment screen", () => {
    expect(isExemptPath("/users/me", "GET")).toBe(true);
    expect(isExemptPath("/health", "GET")).toBe(true);
  });

  it("does not exempt ordinary data routes", () => {
    expect(isExemptPath("/workspaces/ws_1/projects", "GET")).toBe(false);
    expect(isExemptPath("/tasks/t_1", "GET")).toBe(false);
  });

  it("is not fooled by an exempt prefix appearing mid-path", () => {
    expect(isExemptPath("/workspaces/ws_1/users/me", "GET")).toBe(false);
  });

  it("exempts the company list and a bare company read, so a locked-out admin can reach the policy page", () => {
    expect(isExemptPath("/companies", "GET")).toBe(true);
    expect(isExemptPath("/companies/co_1", "GET")).toBe(true);
  });

  it("does not exempt subpaths of a company beyond the bare id", () => {
    expect(isExemptPath("/companies/co_1/projects", "GET")).toBe(false);
    expect(isExemptPath("/companies/co_1/members", "GET")).toBe(false);
  });

  // Finding 3: startsWith-based prefix matching over-exempts. "/users/me" as
  // a *prefix* would also match "/users/me/page-pins" and every other
  // /users/me/* data route. Under the old single-array `startsWith` logic
  // (`EXEMPT_PREFIXES.some((p) => pathname === p || pathname.startsWith(p))`
  // with "/users/me" in that array), this assertion fails because
  // "/users/me/page-pins".startsWith("/users/me") is true. The fix moves
  // "/users/me" into an EXACT-match set, so only the identity read itself is
  // exempt.
  it("does not exempt /users/me sub-resources — only the exact identity read is exempt", () => {
    expect(isExemptPath("/users/me", "GET")).toBe(true);
    expect(isExemptPath("/users/me/page-pins", "GET")).toBe(false);
    expect(isExemptPath("/users/me/assistant-connections", "GET")).toBe(false);
    expect(isExemptPath("/users/me/recently-visited", "GET")).toBe(false);
    expect(isExemptPath("/users/me/pages-awaiting-review", "GET")).toBe(false);
  });

  // Same shape of bug for "/health": under the old prefix logic this would
  // wrongly exempt "/healthcheck" too, since it starts with "/health".
  it("does not exempt paths that merely start with an exact-match segment", () => {
    expect(isExemptPath("/health", "GET")).toBe(true);
    expect(isExemptPath("/healthcheck", "GET")).toBe(false);
  });

  // Fix round 2: the bare /companies/:id exemption exists only so a
  // locked-out admin can *read* their way to the policy-disable page. With no
  // method check it also exempted PATCH /companies/:id — the company
  // rename/slug-update route — letting a non-compliant admin under `enforce`
  // mutate company settings with zero enforcement. GET/HEAD stay exempt;
  // every other method on that path must fall through to enforcement.
  it("restricts the bare /companies/:id exemption to safe read methods — PATCH must be enforced", () => {
    expect(isExemptPath("/companies/co_1", "GET")).toBe(true);
    expect(isExemptPath("/companies/co_1", "HEAD")).toBe(true);
    expect(isExemptPath("/companies/co_1", "PATCH")).toBe(false);
    expect(isExemptPath("/companies/co_1", "POST")).toBe(false);
    expect(isExemptPath("/companies/co_1", "PUT")).toBe(false);
    expect(isExemptPath("/companies/co_1", "DELETE")).toBe(false);
  });
});

describe("anyPolicyRowsExist", () => {
  beforeEach(() => {
    __resetPolicyExistsCacheForTests();
  });

  function mockPrisma(impl: () => Promise<{ companyId: string } | null>) {
    const findFirst = vi.fn(impl);
    const prisma = { companyAuthPolicy: { findFirst } } as unknown as PrismaClient;
    return { prisma, findFirst };
  }

  it("caches a negative result so repeated requests within the TTL skip the DB", async () => {
    const { prisma, findFirst } = mockPrisma(async () => null);

    expect(await anyPolicyRowsExist(prisma, 0)).toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(1);

    // Still inside the 60s window — cache hit, no second query.
    expect(await anyPolicyRowsExist(prisma, 30_000)).toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it("expires the negative cache after the TTL and re-checks the DB", async () => {
    const { prisma, findFirst } = mockPrisma(async () => null);

    expect(await anyPolicyRowsExist(prisma, 0)).toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(1);

    // Past the 60s window — must re-query rather than trust the stale cache.
    expect(await anyPolicyRowsExist(prisma, 60_001)).toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it("never caches a positive result — every call re-checks the DB", async () => {
    const { prisma, findFirst } = mockPrisma(async () => ({ companyId: "co_1" }));

    expect(await anyPolicyRowsExist(prisma, 0)).toBe(true);
    expect(await anyPolicyRowsExist(prisma, 1)).toBe(true);
    expect(await anyPolicyRowsExist(prisma, 2)).toBe(true);
    expect(findFirst).toHaveBeenCalledTimes(3);
  });

  it("fails open on a DB error and does not cache the failure", async () => {
    const { prisma, findFirst } = mockPrisma(async () => {
      throw new Error("connection reset");
    });

    expect(await anyPolicyRowsExist(prisma, 0)).toBe(false);
    // Not cached: the very next call retries against the DB instead of
    // trusting a transient failure for the rest of the TTL.
    expect(await anyPolicyRowsExist(prisma, 1)).toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});

/**
 * FIX 2: machine identities (guest-demo sessions, internal short-lived
 * tokens, and MCP OAuth `ax_` access tokens) must never be blocked by SSO/MFA
 * enforcement — they have no second factor to enrol and no SSO session to
 * establish, so blocking them can only break automation, never lead to
 * compliance. auth.plugin.ts marks these via an explicit `request.authKind`
 * ("machine" | "clerk") rather than leaving the enforcement hook to infer
 * exemption from missing claims — inferring from absence would also (wrongly)
 * exempt a genuine Clerk user whose claims happened to be empty.
 *
 * Full Fastify + real prisma/redis, same shape as auth-policy.route.test.ts
 * and saml.route.test.ts: the preHandler under test reads fastify.prisma and
 * fastify.redis directly, so stubbing them would test nothing.
 */
describe("upsertPolicy clears the negative policy-exists cache", () => {
  beforeEach(() => {
    __resetPolicyExistsCacheForTests();
  });

  it("sees a new policy row immediately after upsertPolicy, without waiting out the TTL", async () => {
    await prisma.authPolicyViolation.deleteMany({});
    await prisma.companyAuthPolicy.deleteMany({});
    await prisma.companyMember.deleteMany({});
    await prisma.user.deleteMany({});
    await prisma.company.deleteMany({});

    const company = await prisma.company.create({ data: { name: "P", slug: "p-co" } });
    const user = await prisma.user.create({
      data: { clerkId: "user_p_1", email: "p@example.com", name: "P" },
    });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: user.id, isActive: true, role: "OWNER" },
    });

    expect(await anyPolicyRowsExist(prisma, 0)).toBe(false);
    expect(await anyPolicyRowsExist(prisma, 1)).toBe(false);

    await upsertPolicy(prisma, company.id, user.id, { mfaMode: "enforce" });
    expect(await anyPolicyRowsExist(prisma, 2)).toBe(true);
  });
});

describe("local MFA enrolment — GET /auth/two-step stays reachable", () => {
  const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

  beforeEach(() => {
    __resetPolicyExistsCacheForTests();
    resetEditionForTests();
    setEditionPorts({ auth: communityAuth }, "community");
  });

  it("does not block GET /auth/two-step while two-step is required and not yet set up", async () => {
    const company = await prisma.company.create({ data: { name: "E", slug: `enrol-${Date.now()}` } });
    const user = await prisma.user.create({
      data: { clerkId: `user_enrol_${Date.now()}`, email: `enrol-${Date.now()}@example.test`, name: "E" },
    });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: user.id, isActive: true, role: "MEMBER" },
    });
    await prisma.companyAuthPolicy.create({
      data: { companyId: company.id, ssoMode: "off", mfaMode: "enforce" },
    });
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: "scrypt$1", totpEnabledAt: null },
    });

    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("redis", redis);
    app.decorateRequest("user", null);
    app.decorateRequest("authClaims", null);
    app.decorateRequest("authKind", null);
    app.addHook("preHandler", async (request) => {
      (request as unknown as { user: { id: string; email: string } }).user = {
        id: user.id,
        email: user.email,
      };
      (request as unknown as { authClaims: AuthClaims }).authClaims = {
        fva: [100, -1],
        sid: "sess_enrol",
      };
      (request as unknown as { authKind: "clerk" }).authKind = "clerk";
    });
    await app.register(policyEnforcementPlugin);
    await app.register(authLocalRoute);
    await app.ready();

    const blocked = await app.inject({ method: "GET", url: "/workspaces/ws_x/projects" });
    expect(blocked.statusCode).toBe(403);

    const enrol = await app.inject({ method: "GET", url: "/auth/two-step" });
    expect(enrol.statusCode).toBe(200);
    const body = enrol.json() as { data: { enabled: boolean; required: boolean } };
    expect(body.data.required).toBe(true);
    expect(body.data.enabled).toBe(false);

    await app.close();
  });
});

describe("policy enforcement — machine-token exemption", () => {
  const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");
  let companyId: string;
  let clerkUserId: string;
  let machineUserId: string;

  async function buildApp(authKind: "clerk" | "machine", userId: string, claims: AuthClaims) {
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("redis", redis);
    app.decorateRequest("user", null);
    app.decorateRequest("authClaims", null);
    app.decorateRequest("authKind", null);
    app.addHook("preHandler", async (request) => {
      (request as unknown as { user: { id: string } }).user = { id: userId };
      (request as unknown as { authClaims: AuthClaims }).authClaims = claims;
      (request as unknown as { authKind: "clerk" | "machine" }).authKind = authKind;
    });
    await app.register(policyEnforcementPlugin);
    app.get("/companies/:companyId/widgets", async () => ({ ok: true }));
    await app.ready();
    return app;
  }

  beforeEach(async () => {
    __resetPolicyExistsCacheForTests();
    await prisma.authPolicyViolation.deleteMany({});
    await prisma.companyAuthPolicy.deleteMany({});
    await prisma.companyMember.deleteMany({});
    await prisma.user.deleteMany({});
    await prisma.company.deleteMany({});

    const company = await prisma.company.create({ data: { name: "M", slug: "m-co" } });
    companyId = company.id;

    const clerkUser = await prisma.user.create({
      data: { clerkId: "user_clerk_1", email: "clerk@example.com", name: "Clerk User" },
    });
    clerkUserId = clerkUser.id;

    const machineUser = await prisma.user.create({
      data: { clerkId: "user_machine_1", email: "machine@example.com", name: "Machine User" },
    });
    machineUserId = machineUser.id;

    await prisma.companyMember.create({
      data: { companyId, userId: clerkUserId, isActive: true, role: "OWNER" },
    });
    await prisma.companyMember.create({
      data: { companyId, userId: machineUserId, isActive: true, role: "OWNER" },
    });

    // enforce mode, no second factor on either user's claims — the only
    // variable between the two tests below is authKind.
    await prisma.companyAuthPolicy.create({
      data: { companyId, ssoMode: "off", mfaMode: "enforce" },
    });
  });

  const noSecondFactor: AuthClaims = { fva: [1000, -1], sid: null };

  it("does not enforce a machine-token request even under mfaMode: enforce", async () => {
    const app = await buildApp("machine", machineUserId, noSecondFactor);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/widgets` });
    expect(res.statusCode).toBe(200);
  });

  it("still enforces a Clerk user request with no second factor under mfaMode: enforce", async () => {
    const app = await buildApp("clerk", clerkUserId, noSecondFactor);
    const res = await app.inject({ method: "GET", url: `/companies/${companyId}/widgets` });
    expect(res.statusCode).toBe(403);
    const body = res.json();
    expect(body.error.code).toBe("AUTH_POLICY_VIOLATION");
    expect(body.error.details.control).toBe("mfa");
    // Spec 078 T147 — the enrolment link points at the app's account-security
    // page (the provider's own account component), not the removed
    // /settings/security route.
    expect(String(body.error.details.enrolUrl)).toContain("/account/security");
  });
});
