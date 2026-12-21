/**
 * Authz for built-in sign-in routes (spec 081 T049).
 *
 * Behavioural tests (same answer for unknown accounts, limits, cookies) live in
 * auth-local.route.test.ts, invite-local.route.test.ts and company-auth-local.route.test.ts —
 * not duplicated here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import localAccountsModule from "../../edition/community/local-accounts/index.js";
import authLocalRoute from "../auth-local.route.js";
import inviteLocalRoute from "../invite-local.route.js";
import companyAuthLocalRoute from "../company-auth-local.route.js";
import {
  buildAuthzApp,
  setActingUser,
  setActingAuthKind,
  expectForbidden,
  type UserRow,
} from "./authz-harness.js";
import { prisma, resetDb } from "../../__tests__/setup.js";
import * as passwords from "../../services/auth/password.service.js";

const MANIFEST_KEYS = Object.keys(localAccountsModule.manifest ?? {});

const LOCAL_AUTH_ROUTES = MANIFEST_KEYS;

/** Filled as cases run; the closing test fails if a manifest route is missing. */
const authzCasesCovered = new Set<string>();

function markAuthz(routeKey: string): void {
  authzCasesCovered.add(routeKey);
}

type CompanyWorld = {
  companyId: string;
  targetUserId: string;
  owner: UserRow;
  admin: UserRow;
  member: UserRow;
  outsiderAdmin: UserRow;
};

async function seedCompanyWorld(): Promise<CompanyWorld> {
  const n = Math.random().toString(36).slice(2, 8);
  const owner = await prisma.user.create({
    data: { clerkId: `own_${n}`, email: `own-${n}@example.test`, name: "Owner" },
  });
  const admin = await prisma.user.create({
    data: { clerkId: `adm_${n}`, email: `adm-${n}@example.test`, name: "Admin" },
  });
  const member = await prisma.user.create({
    data: { clerkId: `mem_${n}`, email: `mem-${n}@example.test`, name: "Member" },
  });
  const outsiderAdmin = await prisma.user.create({
    data: { clerkId: `out_${n}`, email: `out-${n}@example.test`, name: "Out" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Co",
      slug: `co-${n}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
    },
  });
  const other = await prisma.company.create({
    data: {
      name: "Other",
      slug: `other-${n}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
    },
  });
  await prisma.companyMember.createMany({
    data: [
      { companyId: company.id, userId: owner.id, role: "OWNER", isActive: true },
      { companyId: company.id, userId: admin.id, role: "ADMIN", isActive: true },
      { companyId: company.id, userId: member.id, role: "MEMBER", isActive: true },
      { companyId: other.id, userId: outsiderAdmin.id, role: "ADMIN", isActive: true },
    ],
  });
  await prisma.localCredential.create({
    data: { userId: member.id, passwordHash: await passwords.hashPassword("target-pass-11") },
  });
  return { companyId: company.id, targetUserId: member.id, owner, admin, member, outsiderAdmin };
}

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([authLocalRoute, inviteLocalRoute, companyAuthLocalRoute]);
});
afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDb();
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
});

describe("manifest coverage", () => {
  it("lists every built-in sign-in route for authz", () => {
    expect(LOCAL_AUTH_ROUTES.length).toBeGreaterThan(0);
    expect(new Set(LOCAL_AUTH_ROUTES).size).toBe(LOCAL_AUTH_ROUTES.length);
  });
});

/** Who may call the three routes that act on other people's sign-in. */
const COMPANY_ROUTES = [
  {
    key: "GET /companies/:companyId/sign-in-settings",
    method: "GET",
    url: (w: CompanyWorld) => `/companies/${w.companyId}/sign-in-settings`,
    untouched: async () => undefined,
  },
  {
    key: "POST /companies/:companyId/members/:userId/reset-password-link",
    method: "POST",
    url: (w: CompanyWorld) => `/companies/${w.companyId}/members/${w.targetUserId}/reset-password-link`,
    untouched: async () => expect(await prisma.passwordReset.count()).toBe(0),
  },
  {
    key: "POST /companies/:companyId/members/:userId/reset-two-step",
    method: "POST",
    url: (w: CompanyWorld) => `/companies/${w.companyId}/members/${w.targetUserId}/reset-two-step`,
    untouched: async () => expect(await prisma.securityEvent.count()).toBe(0),
  },
  {
    key: "PUT /companies/:companyId/two-step-requirement",
    method: "PUT",
    url: (w: CompanyWorld) => `/companies/${w.companyId}/two-step-requirement`,
    payload: { required: false },
    untouched: async () => expect(await prisma.companyAuthPolicy.count()).toBe(0),
  },
] as const;

const CALLERS = [
  { who: "the owner", as: (w: CompanyWorld) => w.owner, status: 200 },
  { who: "an admin", as: (w: CompanyWorld) => w.admin, status: 200 },
  { who: "a member", as: (w: CompanyWorld) => w.member, status: 403 },
  { who: "an admin of another company", as: (w: CompanyWorld) => w.outsiderAdmin, status: 403 },
  { who: "the owner's machine token", as: (w: CompanyWorld) => w.owner, kind: "machine" as const, status: 403 },
  { who: "nobody", as: () => null, status: 401 },
];

describe.each(COMPANY_ROUTES)("$key", (route) => {
  it.each(CALLERS)("answers $status to $who", async ({ as, status, ...caller }) => {
    markAuthz(route.key);
    const world = await seedCompanyWorld();
    await prisma.securityEvent.deleteMany();
    setActingUser(as(world));
    setActingAuthKind("kind" in caller && caller.kind ? caller.kind : "clerk");
    const res = await app.inject({
      method: route.method,
      url: route.url(world),
      ...("payload" in route ? { payload: route.payload } : {}),
    });
    expect(res.statusCode, res.body).toBe(status);
    if (status === 403) expectForbidden(res);
    if (status !== 200) await route.untouched();
  });
});

const PUBLIC_AUTH_ROUTE_KEYS = [
  "POST /auth/sign-in",
  "POST /auth/sign-in/second-factor",
  "POST /auth/token",
  "POST /auth/sign-out",
  "POST /auth/password/forgot",
  "POST /auth/password/reset",
  "POST /invites/:token/accept-with-password",
  "GET /setup/status",
  "POST /setup",
] as const;

describe("public auth routes (unauthenticated)", () => {
  it.each(PUBLIC_AUTH_ROUTE_KEYS)("without sign-in, %s is not 401 solely for missing auth", async (routeKey) => {
    markAuthz(routeKey);
    setActingUser(null);
    const [method, path] = routeKey.split(" ", 2) as [string, string];
    const url = path.includes(":token") ? path.replace(":token", "invalid-token") : path;
    const res = await app.inject({
      method: method as "GET" | "POST" | "DELETE" | "PUT",
      url,
      ...(method === "POST" ? { payload: {} } : {}),
    });
    expect(res.statusCode).not.toBe(401);
  });
});

const SIGNED_IN_GET_ROUTES = [
  { key: "GET /auth/sessions", url: "/auth/sessions" },
  { key: "GET /auth/two-step", url: "/auth/two-step" },
] as const;

const SIGNED_IN_CALLERS = [
  { who: "a member", as: (w: CompanyWorld) => w.member, status: 200 },
  { who: "nobody", as: () => null, status: 401 },
  { who: "a machine token", as: (w: CompanyWorld) => w.member, kind: "machine" as const, status: 403 },
];

describe.each(SIGNED_IN_GET_ROUTES)("$key", (route) => {
  it.each(SIGNED_IN_CALLERS)("answers $status to $who", async ({ as, status, ...caller }) => {
    markAuthz(route.key);
    const world = await seedCompanyWorld();
    setActingUser(as(world));
    setActingAuthKind("kind" in caller && caller.kind ? caller.kind : "clerk");
    const res = await app.inject({ method: "GET", url: route.url });
    expect(res.statusCode, res.body).toBe(status);
  });
});

describe("signed-in-only auth routes", () => {
  it("returns 403 for a machine token on POST /auth/password", async () => {
    markAuthz("POST /auth/password");
    const world = await seedCompanyWorld();
    setActingUser(world.member);
    setActingAuthKind("machine");
    const res = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { current: "x", next: "y" },
    });
    expect(res.statusCode).toBe(403);
  });

  const otherSignedInOnly: Array<{ key: string; method: "POST" | "DELETE"; url: string }> = [
    { key: "DELETE /auth/sessions", method: "DELETE", url: "/auth/sessions" },
    { key: "DELETE /auth/sessions/:id", method: "DELETE", url: "/auth/sessions/s_missing" },
    { key: "POST /auth/totp/start", method: "POST", url: "/auth/totp/start" },
    { key: "POST /auth/totp/confirm", method: "POST", url: "/auth/totp/confirm" },
    { key: "DELETE /auth/totp", method: "DELETE", url: "/auth/totp" },
    { key: "POST /auth/recovery-codes", method: "POST", url: "/auth/recovery-codes" },
  ];

  it.each(otherSignedInOnly)("$key returns 401 without sign-in", async ({ key, method, url }) => {
    markAuthz(key);
    setActingUser(null);
    const res = await app.inject({ method, url, payload: {} });
    expect(res.statusCode).toBe(401);
  });
});

describe("manifest authz completeness", () => {
  it("has at least one authz case per manifest route", () => {
    const missing = LOCAL_AUTH_ROUTES.filter((key) => !authzCasesCovered.has(key));
    expect(missing, `add authz cases for: ${missing.join(", ")}`).toEqual([]);
  });
});
