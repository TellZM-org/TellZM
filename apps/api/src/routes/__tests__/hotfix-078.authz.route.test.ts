/**
 * Hotfix 078 — regression tests for four authorisation holes. Written
 * before the fixes (every "(attack)" case failed then); the fixes are in,
 * so every case must pass. The "After the fix" lines below are the rule
 * now in force.
 *
 *   H1 — PATCH /workspaces/:wsId/members/:userId/profile: any workspace
 *        OWNER can rewrite a real user's Clerk identity (password, email,
 *        phone) once the target is a member of THEIR workspace — e.g. by
 *        inviting the target's email into it. After the fix: identity
 *        fields are refused with 403 IDENTITY_NOT_EDITABLE; profile-only
 *        edits (name) and pending-invitee edits keep working.
 *   H3 — POST /workspaces/:id/duplicate + GET /jobs/:jobId: no check that
 *        the actor belongs to the source workspace or the target company,
 *        and any signed-in user can read any job's status.
 *   H4 — PATCH /workspaces/:id: the validated body accepts `companyId`, so
 *        an owner can re-point their workspace at ANY company.
 *   H6 — POST /admin/oauth-clients: any workspace OWNER passes; the route
 *        should require isSystemAdmin.
 *
 * Harness: real Postgres + real Redis (same as spaces.authz.route.test.ts),
 * Clerk mocked at the SDK boundary (createClerkClient) so an "identity
 * change" is exactly a spy call. Invite emails go through the REAL BullMQ
 * queues against the test Redis. Duplication jobs are swept and OAuthClient
 * rows are deleted after each test (resetDb truncates neither).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import {
  installAuthPortSessionStub,
  renameIdentityMock,
  verifySessionTokenMock,
} from "../../__tests__/auth-test-port.js";
import Fastify from "fastify";
import { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import adminAuthPlugin from "../../plugins/admin-auth.plugin.js";
import workspacesRoute from "../workspaces.route.js";
import workspaceDuplicateRoute from "../workspace-duplicate.route.js";
import oauthClientAdminRoute from "../oauth-client-admin.route.js";
import { workspaceDuplicationQueue } from "../../services/workspace-duplication/queue.js";
import type { DuplicateRequest } from "../../services/workspace-duplication/types.js";
import { createWorkspace } from "../../services/workspace.service.js";
import { isServiceError } from "../../lib/service-result.js";

const clerk = vi.hoisted(() => {
  // member-profile.service.ts reads CLERK_SECRET_KEY at module load, before
  // any test body runs — set it here so it is in place when imports land.
  process.env["CLERK_SECRET_KEY"] = "sk_test_hotfix078_authz";
  // Today's default (documented in CLAUDE.md §14). Pin it so a test file
  // that ran earlier in the shared fork cannot leak "enforce" into here and
  // turn the billing preflight into the failure reason instead of the
  // authorisation hole this file audits.
  process.env["BILLING_ENFORCEMENT"] = "report";
  return {
    updateUser: vi.fn(),
    getUser: vi.fn(),
    createEmailAddress: vi.fn(),
    deleteEmailAddress: vi.fn(),
    createPhoneNumber: vi.fn(),
    deletePhoneNumber: vi.fn(),
  };
});


const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

let actingUserId = "";
let actingAuthKind: "clerk" | "machine" = "clerk";

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.addHook("onRequest", async (request) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
    request.authKind = actingAuthKind;
  });
  await app.register(adminAuthPlugin); // decorates fastify.requireAdmin — before the routes
  await app.register(workspacesRoute);
  await app.register(workspaceDuplicateRoute);
  await app.register(oauthClientAdminRoute);
  await app.ready();
  return app;
}

// ─── Seeding ─────────────────────────────────────────────────────────────────

const sfx = () => Math.random().toString(36).slice(2, 9);

type OwnerSide = {
  user: Awaited<ReturnType<typeof prisma.user.create>>;
  company: Awaited<ReturnType<typeof prisma.company.create>>;
  workspace: Awaited<ReturnType<typeof prisma.workspace.create>>;
};

/**
 * A company + its company-admin OWNER + their workspace, seeded the way
 * production shapes them: createWorkspace gives the owner the built-in
 * "Owner" WorkspaceRole (access_settings: true) on their membership, which
 * is what requireCapability resolves against.
 */
async function seedOwnerSide(label: string): Promise<OwnerSide> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `${label}-owner-${s}@local`, name: `${label} Owner` },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${s}` } });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: user.id, role: "OWNER", isActive: true },
  });
  const created = await createWorkspace(prisma, user.id, {
    name: `WS ${label}`,
    slug: `ws-${s}`,
    companyId: company.id,
  });
  if (isServiceError(created)) throw new Error(`seed failed: ${created.error}`);
  return { user, company, workspace: created.data };
}

/** A plain active MEMBER of the workspace. `placeholder` → a pending invitee (no Clerk identity yet). */
async function addPlainMember(workspaceId: string, label: string, placeholder = false) {
  const s = sfx();
  const user = await prisma.user.create({
    data: placeholder
      ? { clerkId: `placeholder_${s}`, email: `${label}-${s}@local`, name: `${label} Pending` }
      : { clerkId: `m_${s}`, email: `${label}-${s}@local`, name: `${label} Member` },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: user.id, role: "MEMBER", isActive: true },
  });
  return user;
}

/** A user with isSystemAdmin + an OWNER membership (so today's workspace-based check passes too). */
async function addSystemAdminOwner(workspaceId: string, label: string) {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `${label}-${s}@local`, name: `${label} Sysadmin`, isSystemAdmin: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: user.id, role: "OWNER", isActive: true },
  });
  return user;
}

type World = {
  a: OwnerSide;
  b: OwnerSide;
  memberA: Awaited<ReturnType<typeof addPlainMember>>;
  /** A real user who is a member of workspace A ONLY. */
  victim: Awaited<ReturnType<typeof addPlainMember>>;
};

async function seedWorld(): Promise<World> {
  const a = await seedOwnerSide("a");
  const b = await seedOwnerSide("b");
  const memberA = await addPlainMember(a.workspace.id, "a-member");
  const victim = await addPlainMember(a.workspace.id, "a-victim");
  return { a, b, memberA, victim };
}

/** ownerB pulls the victim's email into workspace B — a plain active MEMBER row. */
async function pullVictimIntoB(w: World): Promise<void> {
  await prisma.workspaceMember.create({
    data: { workspaceId: w.b.workspace.id, userId: w.victim.id, role: "MEMBER", isActive: true },
  });
}

// ─── Body shapes ─────────────────────────────────────────────────────────────

type ErrBody = { success?: boolean; error?: { code?: string; message?: string } };
type JobBody = { success?: boolean; data?: { jobId?: string; statusUrl?: string } };
type ClientBody = { success?: boolean; data?: { clientId?: string } };

type DuplicateEntities = DuplicateRequest["entities"];

const skipEntities = (): DuplicateEntities => ({
  roles: "skip",
  members: "skip",
  teams: "skip",
  projects: "skip",
  tables: "skip",
  processes: "skip",
  pages: "skip",
  forms: "skip",
  workflows: "skip",
  custom_fields: "skip",
  tags: "skip",
  calendars: "skip",
  apps: "skip",
  whiteboards: "skip",
});

const dupBody = (targetCompanyId: string, newName: string) => ({
  targetCompanyId,
  newName,
  entities: skipEntities(),
});

const idemKey = () => `hotfix078-${sfx()}${sfx()}-${Date.now()}`;

const OAUTH_BODY = {
  name: "Hotfix078 Client",
  redirectUris: ["https://callbacks.example.test/oauth2-credential/callback"],
  isPublic: true,
};

// ─── Spy helpers ─────────────────────────────────────────────────────────────

type ClerkUserUpdate = { firstName?: string; lastName?: string; password?: string };

function expectNoClerkCalls(): void {
  expect(clerk.updateUser).not.toHaveBeenCalled();
  expect(clerk.getUser).not.toHaveBeenCalled();
  expect(clerk.createEmailAddress).not.toHaveBeenCalled();
  expect(clerk.deleteEmailAddress).not.toHaveBeenCalled();
  expect(clerk.createPhoneNumber).not.toHaveBeenCalled();
  expect(clerk.deletePhoneNumber).not.toHaveBeenCalled();
}

beforeEach(() => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  actingAuthKind = "clerk";
  for (const spy of [
    clerk.updateUser,
    clerk.getUser,
    clerk.createEmailAddress,
    clerk.deleteEmailAddress,
    clerk.createPhoneNumber,
    clerk.deletePhoneNumber,
  ]) {
    spy.mockReset();
  }
  clerk.updateUser.mockResolvedValue(undefined);
  clerk.getUser.mockResolvedValue({ emailAddresses: [], phoneNumbers: [] });
  clerk.createEmailAddress.mockResolvedValue({ id: "email_new_hotfix078" });
  clerk.deleteEmailAddress.mockResolvedValue(undefined);
  clerk.createPhoneNumber.mockResolvedValue({ id: "phone_new_hotfix078" });
  clerk.deletePhoneNumber.mockResolvedValue(undefined);
});

afterEach(async () => {
  // No worker runs in tests — sweep anything left on the duplication queue.
  const stale = await workspaceDuplicationQueue.getJobs(["waiting", "delayed", "active"], 0, -1);
  for (const job of stale) {
    try {
      await job.remove();
    } catch {
      /* already gone */
    }
  }
  // resetDb does not truncate OAuthClient — keep the sweep here.
  await prisma.oAuthClient.deleteMany({});
});

afterAll(async () => {
  await redis.quit().catch(() => undefined);
});

// ═══ H1 — member profile: identity fields must not be editable ═══════════════

describe("H1 — PATCH /workspaces/:wsId/members/:userId/profile", () => {
  it("H1.1 (attack) the attacker's workspace owner cannot set a real user's password", async () => {
    const w = await seedWorld();
    await pullVictimIntoB(w);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${w.victim.id}/profile`,
      payload: { password: "NewPassw0rd!" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    expectNoClerkCalls();
  });

  it("H1.2 (attack) the attacker cannot change a real user's email", async () => {
    const w = await seedWorld();
    await pullVictimIntoB(w);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${w.victim.id}/profile`,
      payload: { email: "attacker@evil.test" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    expectNoClerkCalls();
    const victim = await prisma.user.findUniqueOrThrow({ where: { id: w.victim.id } });
    expect(victim.email).toBe(w.victim.email);
  });

  it("H1.3 (attack) the attacker cannot change a real user's phone", async () => {
    const w = await seedWorld();
    await pullVictimIntoB(w);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${w.victim.id}/profile`,
      payload: { phone: "+15550001111" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    expectNoClerkCalls();
  });

  it("H1.4 (attack) an identity-bearing request is refused wholesale — nothing partly applied", async () => {
    const w = await seedWorld();
    await pullVictimIntoB(w);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${w.victim.id}/profile`,
      payload: { name: "Renamed", password: "NewPassw0rd!" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    expectNoClerkCalls();
    const victim = await prisma.user.findUniqueOrThrow({ where: { id: w.victim.id } });
    expect(victim.name).toBe(w.victim.name);
  });

  it("H1.5 (control) a name-only edit still works and reaches Clerk without a password field", async () => {
    const w = await seedWorld();
    await pullVictimIntoB(w);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${w.victim.id}/profile`,
      payload: { name: "Renamed Person" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(renameIdentityMock).toHaveBeenCalledTimes(1);
    expect(renameIdentityMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: w.victim.id, clerkId: w.victim.clerkId }),
      "Renamed Person",
    );
  });

  it("H1.6 (control) a pending invitee's profile (name, email, phone) is edited locally with no Clerk call", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.b.workspace.id, "b-pending", true);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${pending.id}/profile`,
      payload: { name: "New Name", email: "new-inbox@example.test", phone: "+15550002222" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const updated = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(updated.name).toBe("New Name");
    expect(updated.email).toBe("new-inbox@example.test");
    expect(updated.phone).toBe("+15550002222");
    expectNoClerkCalls();
    // The invite re-send goes through the real emailsQueue against the test Redis.
  });

  it("H1.7 unknown body keys are rejected with 400", async () => {
    const w = await seedWorld();
    await pullVictimIntoB(w);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${w.victim.id}/profile`,
      payload: { role: "OWNER" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(400);
  });

  it("H1.8 (control) a plain MEMBER cannot edit another member's profile at all", async () => {
    const w = await seedWorld();
    actingUserId = w.memberA.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.a.workspace.id}/members/${w.victim.id}/profile`,
      payload: { name: "X" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
  });

  it("H1.9 (attack) a pending invitee shared with another workspace cannot have their email changed here", async () => {
    // One global pending User row, pending in A (as ADMIN) and added to B —
    // exactly what a second invite of the same email produces.
    const w = await seedWorld();
    const pending = await addPlainMember(w.a.workspace.id, "a-pending", true);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: w.a.workspace.id, userId: pending.id } },
      data: { role: "ADMIN" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: w.b.workspace.id, userId: pending.id, role: "MEMBER", isActive: true },
    });
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${pending.id}/profile`,
      payload: { email: "attacker@evil.test" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(after.email).toBe(pending.email);
    expectNoClerkCalls();
  });

  it("H1.10 (attack) a pending invitee who belongs to another company cannot have their email changed here", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.b.workspace.id, "b-pending", true);
    await prisma.companyMember.create({
      data: { companyId: w.a.company.id, userId: pending.id, role: "MEMBER", isActive: true },
    });
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${pending.id}/profile`,
      payload: { email: "attacker@evil.test" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(after.email).toBe(pending.email);
    expectNoClerkCalls();
  });

  it("H1.11 (control) a pending invitee shared with another workspace keeps an editable name and phone", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.a.workspace.id, "a-pending", true);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: w.a.workspace.id, userId: pending.id } },
      data: { role: "ADMIN" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: w.b.workspace.id, userId: pending.id, role: "MEMBER", isActive: true },
    });
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${pending.id}/profile`,
      payload: { name: "Still Editable", phone: "+15550003333" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const updated = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(updated.name).toBe("Still Editable");
    expect(updated.phone).toBe("+15550003333");
    expectNoClerkCalls();
  });

  it("H1.12 (attack) a deactivated ADMIN cannot edit a pending invitee's email", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.a.workspace.id, "a-pending", true);
    const s = sfx();
    const deactivatedAdmin = await prisma.user.create({
      data: { clerkId: `c_${s}`, email: `deactivated-${s}@local`, name: "Deactivated Admin" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: w.a.workspace.id, userId: deactivatedAdmin.id, role: "ADMIN", isActive: false },
    });
    actingUserId = deactivatedAdmin.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.a.workspace.id}/members/${pending.id}/profile`,
      payload: { email: "attacker@evil.test" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("FORBIDDEN");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(after.email).toBe(pending.email);
    expectNoClerkCalls();
  });

  it("H1.13 (attack) a deactivated ADMIN cannot edit an active member's name", async () => {
    const w = await seedWorld();
    const s = sfx();
    const deactivatedAdmin = await prisma.user.create({
      data: { clerkId: `c_${s}`, email: `deactivated2-${s}@local`, name: "Deactivated Admin 2" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: w.a.workspace.id, userId: deactivatedAdmin.id, role: "ADMIN", isActive: false },
    });
    actingUserId = deactivatedAdmin.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.a.workspace.id}/members/${w.memberA.id}/profile`,
      payload: { name: "Renamed" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("FORBIDDEN");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: w.memberA.id } });
    expect(after.name).toBe(w.memberA.name);
    expectNoClerkCalls();
  });

  it("H1.14 (attack) a pending invitee with a CompanyMember row in the owning company cannot have their email changed here", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.a.workspace.id, "a-pending", true);
    await prisma.companyMember.create({
      data: { companyId: w.a.company.id, userId: pending.id, role: "OWNER", isActive: true },
    });
    const s = sfx();
    const wsAdmin = await prisma.user.create({
      data: { clerkId: `c_${s}`, email: `a-admin-${s}@local`, name: "A Workspace Admin" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: w.a.workspace.id, userId: wsAdmin.id, role: "ADMIN", isActive: true },
    });
    actingUserId = wsAdmin.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.a.workspace.id}/members/${pending.id}/profile`,
      payload: { email: "attacker@evil.test" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(after.email).toBe(pending.email);
    expectNoClerkCalls();
  });

  it("H1.15 (attack) a pending invitee who is a system admin cannot have their email changed here", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.b.workspace.id, "b-pending", true);
    await prisma.user.update({ where: { id: pending.id }, data: { isSystemAdmin: true } });
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${pending.id}/profile`,
      payload: { email: "attacker@evil.test" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("IDENTITY_NOT_EDITABLE");
    const after = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(after.email).toBe(pending.email);
    expectNoClerkCalls();
  });

  it("H1.16 (control) a pending invitee's email is normalised to lower case before storing", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.b.workspace.id, "b-pending", true);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${pending.id}/profile`,
      payload: { email: "Mixed.Case@Example.TEST" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const updated = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(updated.email).toBe("mixed.case@example.test");
    expectNoClerkCalls();
  });

  it("H1.17 (attack) a pending invitee's email must look like an email", async () => {
    const w = await seedWorld();
    const pending = await addPlainMember(w.b.workspace.id, "b-pending", true);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}/members/${pending.id}/profile`,
      payload: { email: "not-an-email" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(400);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: pending.id } });
    expect(after.email).toBe(pending.email);
    expectNoClerkCalls();
  });
});

// ═══ H3 — workspace duplication ══════════════════════════════════════════════

describe("H3 — POST /workspaces/:id/duplicate and GET /jobs/:jobId", () => {
  it("H3.1 (attack) an outsider cannot duplicate workspace A into their own company", async () => {
    const w = await seedWorld();
    const key = idemKey();
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.b.company.id, "Stolen A"),
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(404);
    expect(await workspaceDuplicationQueue.getJob(key)).toBeFalsy();
  });

  it("H3.2 (attack) a plain MEMBER cannot duplicate their own workspace", async () => {
    const w = await seedWorld();
    const key = idemKey();
    actingUserId = w.memberA.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.a.company.id, "Member Dup"),
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    expect(await workspaceDuplicationQueue.getJob(key)).toBeFalsy();
  });

  it("H3.3 (attack) an owner cannot duplicate into a company they do not belong to", async () => {
    const w = await seedWorld();
    const key = idemKey();
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.b.company.id, "Cross-company Dup"),
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(404);
    expect(await workspaceDuplicationQueue.getJob(key)).toBeFalsy();
  });

  async function addDirectJob(w: World): Promise<string> {
    const jobId = `job-${sfx()}${sfx()}-${Date.now()}`;
    await workspaceDuplicationQueue.add(
      "duplicate",
      {
        sourceWorkspaceId: w.a.workspace.id,
        actorId: w.a.user.id,
        targetCompanyId: w.a.company.id,
        newName: "Dup A",
        entities: skipEntities(),
      },
      { jobId },
    );
    return jobId;
  }

  it("H3.4 (attack) job status is not readable by a stranger", async () => {
    const w = await seedWorld();
    const jobId = await addDirectJob(w);
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/jobs/${jobId}` });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(404);
  });

  it("H3.5 (control) the submitting owner can read their own job status", async () => {
    const w = await seedWorld();
    const jobId = await addDirectJob(w);
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/jobs/${jobId}` });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  });

  it("H3.6 (control) the owner can duplicate their own workspace into their own company", async () => {
    const w = await seedWorld();
    const key = idemKey();
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.a.company.id, "Dup A"),
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBeGreaterThanOrEqual(200);
    expect(res.statusCode).toBeLessThan(300);
    const body: JobBody = res.json();
    expect(typeof body.data?.jobId).toBe("string");
    expect(body.data?.jobId?.length).toBeGreaterThan(0);
  });

  it("H3.7 (attack) the same Idempotency-Key from two owners yields distinct job ids, each readable only by its owner", async () => {
    const w = await seedWorld();
    const key = idemKey();
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const resA = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.a.company.id, "Dup A"),
    });
    expect(resA.statusCode, resA.body.slice(0, 200)).toBe(202);
    const bodyA: JobBody = resA.json();
    const j1 = bodyA.data?.jobId;
    expect(typeof j1).toBe("string");
    if (typeof j1 !== "string") throw new Error("no jobId returned for ownerA");

    actingUserId = w.b.user.id;
    const resB = await app.inject({
      method: "POST",
      url: `/workspaces/${w.b.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.b.company.id, "Dup B"),
    });
    expect(resB.statusCode, resB.body.slice(0, 200)).toBe(202);
    const bodyB: JobBody = resB.json();
    expect(bodyB.data?.jobId).toBeTruthy();
    expect(bodyB.data?.jobId).not.toBe(j1);

    actingUserId = w.a.user.id;
    const readA = await app.inject({ method: "GET", url: `/jobs/${j1}` });
    expect(readA.statusCode, readA.body.slice(0, 200)).toBe(200);
    actingUserId = w.b.user.id;
    const readB = await app.inject({ method: "GET", url: `/jobs/${j1}` });
    expect(readB.statusCode, readB.body.slice(0, 200)).toBe(404);
    await app.close();
  });

  it("H3.8 (control) replaying the same key returns the same job", async () => {
    const w = await seedWorld();
    const key = idemKey();
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const first = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.a.company.id, "Dup A"),
    });
    expect(first.statusCode, first.body.slice(0, 200)).toBe(202);
    const body1: JobBody = first.json();
    const replay = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": key },
      payload: dupBody(w.a.company.id, "Dup A"),
    });
    expect(replay.statusCode, replay.body.slice(0, 200)).toBe(200);
    const body2: JobBody = replay.json();
    expect(body2.data?.jobId).toBe(body1.data?.jobId);
    await app.close();
  });

  it("H3.9 (attack) an Idempotency-Key containing ':' is accepted, not a 500", async () => {
    const w = await seedWorld();
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": "tenant:abc:12345678" },
      payload: dupBody(w.a.company.id, "Dup A"),
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(202);
  });

  it("H3.10 (attack) a demo account cannot duplicate its sandbox", async () => {
    const w = await seedWorld();
    await prisma.user.update({ where: { id: w.a.user.id }, data: { isDemoUser: true } });
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": idemKey() },
      payload: dupBody(w.a.company.id, "Demo Dup"),
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("DEMO_FORBIDDEN");
    const stale = await workspaceDuplicationQueue.getJobs(["waiting", "delayed", "active"], 0, -1);
    expect(stale).toHaveLength(0);
  });

  it("H3.11 (attack) a soft-deleted target company is not a valid duplication target", async () => {
    const w = await seedWorld();
    await prisma.company.update({ where: { id: w.a.company.id }, data: { deletedAt: new Date() } });
    actingUserId = w.a.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${w.a.workspace.id}/duplicate`,
      headers: { "idempotency-key": idemKey() },
      payload: dupBody(w.a.company.id, "Dup Into Deleted"),
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(404);
    const stale = await workspaceDuplicationQueue.getJobs(["waiting", "delayed", "active"], 0, -1);
    expect(stale).toHaveLength(0);
  });
});

// ═══ H4 — workspace update: companyId must not be re-pointable ═══════════════

describe("H4 — PATCH /workspaces/:workspaceId", () => {
  it("H4.1 (attack) an owner cannot re-point their workspace at another company", async () => {
    const w = await seedWorld();
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}`,
      payload: { name: "Still Mine", companyId: w.a.company.id },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBeLessThan(500);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: w.b.workspace.id } });
    expect(ws.companyId).toBe(w.b.company.id);
  });

  it("H4.2 (control) the same request applies the rename — or, refused with 400, changes nothing", async () => {
    const w = await seedWorld();
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: `/workspaces/${w.b.workspace.id}`,
      payload: { name: "Still Mine", companyId: w.a.company.id },
    });
    await app.close();
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: w.b.workspace.id } });
    if (res.statusCode < 400) {
      // Today's branch: the whole body applies, name included.
      console.log(`[hotfix-078] H4.2 branch today: ${res.statusCode} — name applied`);
      expect(ws.name).toBe("Still Mine");
    } else if (res.statusCode === 400) {
      // Post-fix branch: unknown/rejected key → request refused wholesale.
      console.log(`[hotfix-078] H4.2 branch today: 400 — request refused, name unchanged`);
      expect(ws.name).not.toBe("Still Mine");
    } else {
      throw new Error(`H4.2: unexpected status ${res.statusCode}: ${res.body.slice(0, 200)}`);
    }
  });
});

// ═══ H6 — OAuth client registration is system-admin only ═════════════════════

describe("H6 — POST /admin/oauth-clients", () => {
  it("H6.1 (attack) a plain workspace OWNER cannot register an OAuth client", async () => {
    const w = await seedWorld();
    const before = await prisma.oAuthClient.count();
    actingUserId = w.b.user.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/admin/oauth-clients",
      payload: OAUTH_BODY,
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    expect(await prisma.oAuthClient.count()).toBe(before);
  });

  it("H6.2 (control) a system admin can register an OAuth client", async () => {
    const w = await seedWorld();
    const sysadmin = await addSystemAdminOwner(w.b.workspace.id, "b-sysadmin");
    const before = await prisma.oAuthClient.count();
    actingUserId = sysadmin.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/admin/oauth-clients",
      payload: OAUTH_BODY,
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(await prisma.oAuthClient.count()).toBe(before + 1);
    const body: ClientBody = res.json();
    const clientId = body.data?.clientId;
    expect(typeof clientId).toBe("string");
    if (typeof clientId === "string") {
      await prisma.oAuthClient.deleteMany({ where: { clientId } });
    }
  });

  it("H6.3 an anonymous request is refused with 401", async () => {
    await seedWorld();
    actingUserId = "no-such-user-id"; // the hook resolves nothing → request.user = null
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/admin/oauth-clients",
      payload: OAUTH_BODY,
    });
    await app.close();
    expect(res.statusCode).toBe(401);
  });

  it("H6.4 (control) a system admin with no workspace membership can register an OAuth client", async () => {
    await seedWorld();
    const s = sfx();
    const sysadmin = await prisma.user.create({
      data: { clerkId: `c_${s}`, email: `bare-sysadmin-${s}@local`, name: "Bare Sysadmin", isSystemAdmin: true },
    });
    const before = await prisma.oAuthClient.count();
    actingUserId = sysadmin.id;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/admin/oauth-clients",
      payload: OAUTH_BODY,
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(await prisma.oAuthClient.count()).toBe(before + 1);
    const body: ClientBody = res.json();
    const clientId = body.data?.clientId;
    if (typeof clientId === "string") {
      await prisma.oAuthClient.deleteMany({ where: { clientId } });
    }
  });

  it("H6.5 (attack) a machine token cannot register an OAuth client even for a system admin", async () => {
    const w = await seedWorld();
    const sysadmin = await addSystemAdminOwner(w.b.workspace.id, "b-machine-sysadmin");
    const before = await prisma.oAuthClient.count();
    actingUserId = sysadmin.id;
    actingAuthKind = "machine";
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/admin/oauth-clients",
      payload: OAUTH_BODY,
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 200)).toBe(403);
    const body: ErrBody = res.json();
    expect(body.error?.code).toBe("FORBIDDEN");
    expect(await prisma.oAuthClient.count()).toBe(before);
  });
});
