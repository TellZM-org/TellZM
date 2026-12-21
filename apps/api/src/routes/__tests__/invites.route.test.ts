/**
 * Route tests for /invites/:token (spec 078 T143, contracts/api-changes.md).
 *
 *   R1 — GET is PUBLIC through the real auth plugin (pattern on
 *        PUBLIC_ROUTE_PATTERNS): no Authorization header answers 200.
 *   R2 — the lookup response masks the email, never contains the token.
 *   R3 — unknown token 404; expired token 410 INVITE_EXPIRED.
 *   R4 — the route declares a 20-per-minute per-address rate limit.
 *   R5 — an internal (machine) token cannot accept → 403.
 *   R6 — accept/decline without sign-in → 401.
 *   R7 — accept with the right email activates the membership; the API
 *        response never contains the token.
 *   R8 — decline removes the pending membership.
 *   R9 — an inactive invited membership grants no access to
 *        GET /workspaces/:id until accepted.
 *   R10 — the workspace invite email link is ${APP_URL}/invite/<token> and
 *         the invite RESPONSE body never carries the token.
 *   R11 — the identity provider's events: with the cloud's webhook tests.
 *   R12 — deactivate: a pending invite answers 409 (withdraw it instead); a
 *         real, active member whose row still carries an old `invitedAt`
 *         (written before invite tokens existed) is deactivated normally.
 *
 * Harness: bare Fastify + the REAL auth plugin (verifyToken stubbed, same
 * pattern as plugins/__tests__/auth-archived-user.test.ts) + the route
 * plugins under test against the real test database.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import authPlugin from "../../plugins/auth.plugin.js";
import invitesRoute from "../invites.route.js";
import workspacesRoute from "../workspaces.route.js";
import { mintInternalToken } from "../../lib/internal-token.js";
import * as workspaceServiceModule from "../../services/workspace.service.js";
import { isServiceError } from "../../lib/service-result.js";
import { hashInviteToken } from "../../services/invite.service.js";
import { INVITE_EXPIRED, INVITE_USED } from "@axon/shared-types";

process.env["CLERK_SECRET_KEY"] ??= "sk_test_invites_route";


const emailsQueueAdd = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/queues.js")>();
  return {
    ...actual,
    emailsQueue: { ...actual.emailsQueue, add: emailsQueueAdd },
  };
});

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

const DAY_MS = 24 * 60 * 60 * 1000;

let app: FastifyInstance;

async function seedCompanyWorkspace(ownerEmail: string): Promise<{ companyId: string; workspaceId: string; ownerId: string }> {
  const owner = await prisma.user.create({
    data: { clerkId: `owner_${ownerEmail}`, email: ownerEmail, name: "Owner" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Route Co",
      slug: `route-co-${Math.random().toString(36).slice(2, 8)}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
    },
  });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  // Through the service so the built-in WorkspaceRole rows (and their
  // capabilities) exist — the invite route's requireCapability resolves
  // against them.
  const created = await workspaceServiceModule.createWorkspace(prisma, owner.id, {
    name: "Route Ws",
    slug: `route-ws-${Math.random().toString(36).slice(2, 8)}`,
    companyId: company.id,
  });
  if (isServiceError(created)) throw new Error(`workspace setup failed: ${created.error}`);
  return { companyId: company.id, workspaceId: created.data.id, ownerId: owner.id };
}

async function inviteViaService(workspaceId: string, ownerId: string, email: string) {
  const result = await workspaceServiceModule.inviteWorkspaceMember(
    prisma,
    workspaceId,
    { email, role: "MEMBER" },
    ownerId,
  );
  if (!("data" in result)) throw new Error(`invite failed: ${JSON.stringify(result)}`);
  return result.data;
}

function authHeaders(clerkId: string): Record<string, string> {
  return { authorization: `Bearer ${clerkId}` };
}

beforeAll(async () => {
  if (!process.env["ENCRYPTION_KEY"]) {
    process.env["ENCRYPTION_KEY"] = "0".repeat(64);
  }
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(authPlugin);
  await app.register(invitesRoute);
  await app.register(workspacesRoute);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);
});

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

    emailsQueueAdd.mockClear();
  await redis.flushdb();
});

afterEach(() => {
  delete process.env["APP_URL"];
});

describe("GET /invites/:token", () => {
  it("R1: answers without an Authorization header (public through the real auth plugin)", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r1-owner@route.test");
    const { token } = await inviteViaService(workspaceId, ownerId, "r1@route.test");

    const res = await app.inject({ method: "GET", url: `/invites/${token}` });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as { success: boolean; data: { inviteType: string; name: string } };
    expect(body.success).toBe(true);
    expect(body.data.inviteType).toBe("workspace");
    expect(body.data.name).toBe("Route Ws");
  });

  it("R2: masks the email and never contains the token", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r2-owner@route.test");
    const { token } = await inviteViaService(workspaceId, ownerId, "jane.doe@route.test");

    const res = await app.inject({ method: "GET", url: `/invites/${token}` });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(token);
    expect(res.body).not.toContain("jane.doe@route.test");
    const body = JSON.parse(res.payload) as { data: { email: string; inviterName: string | null; expiresAt: string } };
    expect(body.data.email).toBe("j***@route.test");
    expect(body.data.inviterName).toBeNull();
    expect(typeof body.data.expiresAt).toBe("string");
  });

  it("R3: unknown token → 404; expired token → 410 INVITE_EXPIRED", async () => {
    const missing = await app.inject({ method: "GET", url: "/invites/no-such-token" });
    expect(missing.statusCode).toBe(404);

    const { workspaceId, ownerId } = await seedCompanyWorkspace("r3-owner@route.test");
    const invite = await inviteViaService(workspaceId, ownerId, "r3@route.test");
    const member = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: invite.member.userId } },
    });
    await prisma.workspaceMember.update({
      where: { id: member?.id },
      data: { inviteExpiresAt: new Date(Date.now() - DAY_MS) },
    });
    const expired = await app.inject({ method: "GET", url: `/invites/${invite.token}` });
    expect(expired.statusCode).toBe(410);
    expect(expired.json().error.code).toBe(INVITE_EXPIRED);
  });

  it("R4: the route declares a 20-per-minute rate limit", async () => {
    const routes: Array<{
      url: string;
      config?: { rateLimit?: { max?: number; timeWindow?: string } };
    }> = [];
    const probe = Fastify();
    probe.addHook("onRoute", (opts) => {
      routes.push({ url: opts.url, config: opts.config as { rateLimit?: { max?: number } } | undefined });
    });
    await probe.register(invitesRoute);
    await probe.ready();
    await probe.close();

    const lookup = routes.find((r) => r.url === "/invites/:token");
    expect(lookup).toBeDefined();
    expect(lookup?.config?.rateLimit).toBeTruthy();
    expect(lookup?.config?.rateLimit?.max).toBe(20);
    expect(lookup?.config?.rateLimit?.timeWindow).toBe("1 minute");
  });
});

describe("POST /invites/:token/accept", () => {
  it("R5: an internal (machine) token gets 403", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r5-owner@route.test");
    const invite = await inviteViaService(workspaceId, ownerId, "r5@route.test");
    const userId = (
      await prisma.user.create({ data: { clerkId: "clerk_r5", email: "r5.claimer@route.test", name: "R5" } })
    ).id;

    const res = await app.inject({
      method: "POST",
      url: `/invites/${invite.token}/accept`,
      headers: { authorization: `Bearer ${mintInternalToken(userId, "res_1")}` },
    });
    expect(res.statusCode).toBe(403);

    const stored = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: invite.member.userId } },
    });
    expect(stored?.inviteTokenHash).toBe(hashInviteToken(invite.token));
  });

  it("R6: without sign-in → 401", async () => {
    const res = await app.inject({ method: "POST", url: "/invites/no-such-token/accept" });
    expect(res.statusCode).toBe(401);
  });

  it("R7: accept with the caller's own (lower-cased equal) email activates the membership; the response never carries the token", async () => {
    const { workspaceId, ownerId, companyId } = await seedCompanyWorkspace("r7-owner@route.test");
    const invite = await inviteViaService(workspaceId, ownerId, "r7@route.test");
    const real = await prisma.user.create({
      data: { clerkId: "clerk_r7", email: "R7@route.test", name: "R7" },
    });

    const res = await app.inject({
      method: "POST",
      url: `/invites/${invite.token}/accept`,
      headers: authHeaders("clerk_r7"),
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(invite.token);
    const body = JSON.parse(res.payload) as { data: { ok: boolean; inviteType: string } };
    expect(body.data.ok).toBe(true);
    expect(body.data.inviteType).toBe("workspace");

    const stored = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: real.id } },
    });
    expect(stored?.isActive).toBe(true);
    expect(stored?.inviteTokenHash).toBeNull();
    // Placeholder removed by the move.
    expect(await prisma.user.findUnique({ where: { id: invite.member.userId } })).toBeNull();
    void companyId;
  });

  it("R7b: a used invite (caller already a member) → 410 INVITE_USED", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r7b-owner@route.test");
    const invite = await inviteViaService(workspaceId, ownerId, "r7b@route.test");
    const real = await prisma.user.create({
      data: { clerkId: "clerk_r7b", email: "R7B@route.test", name: "R7b" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: real.id, role: "MEMBER", isActive: true },
    });

    const res = await app.inject({
      method: "POST",
      url: `/invites/${invite.token}/accept`,
      headers: authHeaders("clerk_r7b"),
    });
    expect(res.statusCode).toBe(410);
    expect(res.json().error.code).toBe(INVITE_USED);
  });
});

describe("POST /invites/:token/decline", () => {
  it("R8: decline removes the pending membership and the orphaned placeholder", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r8-owner@route.test");
    const invite = await inviteViaService(workspaceId, ownerId, "r8@route.test");
    await prisma.user.create({
      data: { clerkId: "clerk_r8", email: "R8@route.test", name: "R8" },
    });

    const res = await app.inject({
      method: "POST",
      url: `/invites/${invite.token}/decline`,
      headers: authHeaders("clerk_r8"),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(invite.token);

    expect(
      await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: invite.member.userId } },
      }),
    ).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: invite.member.userId } })).toBeNull();
  });
});

describe("no access until accepted (R9)", () => {
  it("an inactive invited membership gets 404 from GET /workspaces/:id; after accept it reads the workspace", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r9-owner@route.test");
    const existing = await prisma.user.create({
      data: { clerkId: "clerk_r9", email: "r9@route.test", name: "R9" },
    });
    const invite = await inviteViaService(workspaceId, ownerId, "r9@route.test");

    const before = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}`,
      headers: authHeaders("clerk_r9"),
    });
    expect(before.statusCode).toBe(404);

    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${invite.token}/accept`,
      headers: authHeaders("clerk_r9"),
    });
    expect(accepted.statusCode).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: `/workspaces/${workspaceId}`,
      headers: authHeaders("clerk_r9"),
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().data.id).toBe(workspaceId);
    void existing;
  });
});

describe("the invite email link (R10)", () => {
  it("POST /workspaces/:id/invite enqueues /invite/<token> and the response never carries the token", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r10-owner@route.test");
    process.env["APP_URL"] = "https://app.route.test";

    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${workspaceId}/invite`,
      headers: authHeaders("owner_r10-owner@route.test"),
      payload: { email: "r10-invite@route.test" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toMatch(/invite\/[A-Za-z0-9_-]{43}/);

    expect(emailsQueueAdd).toHaveBeenCalledTimes(1);
    const job = emailsQueueAdd.mock.calls[0]?.[1] as { type: string; joinUrl: string };
    expect(job.type).toBe("workspace_invite");
    expect(job.joinUrl).toMatch(/^https:\/\/app\.route\.test\/invite\/[A-Za-z0-9_-]{43}$/);
  });
});

describe("deactivate and pending invites (R12)", () => {
  it("409 for a pending invite; a member with a stale invitedAt is deactivated", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("r12-owner@route.test");
    const existing = await prisma.user.create({ data: { clerkId: "clerk_r12_existing", email: "r12-existing@route.test", name: "E" } });
    const invited = await inviteViaService(workspaceId, ownerId, existing.email);
    const veteran = await prisma.user.create({ data: { clerkId: "clerk_r12_veteran", email: "r12-veteran@route.test", name: "V" } });
    const veteranRow = await prisma.workspaceMember.create({
      data: { workspaceId, userId: veteran.id, role: "MEMBER", isActive: true, invitedAt: new Date(Date.now() - 90 * DAY_MS) },
    });
    const headers = authHeaders("owner_r12-owner@route.test");

    const pending = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/members/${invited.member.id}/deactivate`, headers });
    expect(pending.statusCode).toBe(409);

    const member = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/members/${veteranRow.id}/deactivate`, headers });
    expect(member.statusCode).toBe(200);
    expect((await prisma.workspaceMember.findUniqueOrThrow({ where: { id: veteranRow.id } })).isActive).toBe(false);
  });
});
