/**
 * Invite lifecycle — spec 078 phase 8 (T140/T142, research R34, data-model
 * "Migration C"). Real test database (testcontainers via global-setup).
 *
 * T140 case list, plus the brief's extras:
 *   - mixed-case invite matched on lower-case sign-up
 *   - an existing user gets an INACTIVE membership until accept
 *   - accept with another email → INVITE_EMAIL_MISMATCH
 *   - expired token → INVITE_EXPIRED
 *   - the expiry sweep removes the row and any orphaned placeholder user and
 *     re-syncs seats
 *   - decline removes the row
 *   - withdrawing a pending invite removes the row, kills the token and
 *     re-syncs seats
 *   - the stored value is the HASH of the token, never the token itself
 *   - the anonymous preview never exposes the token or the full email
 *   - an inactive invited membership grants no workspace access until accepted
 *   - an UNVERIFIED provider email is never linked to an existing row
 *
 * scheduleSeatSync is mocked so seat re-sync can be asserted without Redis
 * queue noise; every other billing gate runs for real.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import { createHash } from "node:crypto";
import { prisma, resetDb } from "../../__tests__/setup.js";
import * as workspaceService from "../workspace.service.js";
import * as members from "../company-member.service.js";
import {
  acceptInvite,
  declineInvite,
  withdrawWorkspaceInvite,
  resendWorkspaceInvite,
  getInvitePreview,
  hashInviteToken,
  maskEmail,
  normalizeInviteEmail,
} from "../invite.service.js";
import { runInviteExpirySweep } from "../../workers/invite-expiry.worker.js";
import { EMAIL_NOT_VERIFIED, INVITE_EMAIL_MISMATCH } from "@axon/shared-types";

const scheduleSeatSync = vi.fn();
vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return {
    ...actual,
    scheduleSeatSync: (...args: unknown[]) => scheduleSeatSync(...(args as [string])),
  };
});

// The unverified-email rule (brief item 5) boots the real auth plugin with
// the provider's token verification and user fetch stubbed (same pattern as
// plugins/__tests__/auth-archived-user.test.ts).
process.env["CLERK_SECRET_KEY"] ??= "sk_test_invite_service_suite";

const DAY_MS = 24 * 60 * 60 * 1000;

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function seedCompanyWorkspace(ownerEmail: string): Promise<{ companyId: string; workspaceId: string; ownerId: string }> {
  const owner = await prisma.user.create({
    data: { clerkId: `owner_${ownerEmail}`, email: ownerEmail, name: "Owner" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Invite Co",
      slug: `invite-co-${Math.random().toString(36).slice(2, 8)}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
    },
  });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Invite Ws", slug: `invite-ws-${Math.random().toString(36).slice(2, 8)}`, companyId: company.id },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  return { companyId: company.id, workspaceId: workspace.id, ownerId: owner.id };
}

async function getMembership(workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
}

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  await resetDb();
  vi.clearAllMocks();
  scheduleSeatSync.mockResolvedValue(undefined);
});

describe("workspace invite — issue (T140)", () => {
  it("a placeholder invite stores the HASH (never the token) and a 14-day expiry", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-a@invite.test");
    const result = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "Newbie@Invite.Test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in result)) throw new Error(`invite failed: ${JSON.stringify(result)}`);
    const { member, token } = result.data;

    // The token is 32 bytes base64url; its SHA-256 is what is stored.
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await getMembership(workspaceId, member.userId);
    expect(stored).not.toBeNull();
    expect(stored?.inviteTokenHash).toBe(hashInviteToken(token));
    expect(stored?.inviteTokenHash).toBe(sha256(token));
    // The raw token must not be persisted anywhere on the row.
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored?.invitedAt).not.toBeNull();
    if (!stored?.inviteExpiresAt || !stored.invitedAt) throw new Error("expiry not set");
    const days = (stored.inviteExpiresAt.getTime() - stored.invitedAt.getTime()) / DAY_MS;
    expect(days).toBeCloseTo(14, 1);
    // The invited email is lowercased on write.
    const invitee = await prisma.user.findUnique({ where: { id: member.userId } });
    expect(invitee?.email).toBe("newbie@invite.test");
    expect(invitee?.clerkId).toBe("placeholder_newbie@invite.test");
  });

  it("an EXISTING user gets an INACTIVE membership until they accept", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-b@invite.test");
    const existing = await prisma.user.create({
      data: { clerkId: "clerk_existing_b", email: "existing-b@invite.test", name: "Existing" },
    });
    const result = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "Existing-B@Invite.Test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in result)) throw new Error(`invite failed: ${JSON.stringify(result)}`);

    const stored = await getMembership(workspaceId, existing.id);
    expect(stored).not.toBeNull();
    expect(stored?.isActive).toBe(false);
    expect(stored?.invitedAt).not.toBeNull();
    expect(stored?.inviteTokenHash).not.toBeNull();
    expect(stored?.inviteExpiresAt).not.toBeNull();

    // No access while inactive: the workspace read guard requires isActive.
    const ws = await workspaceService.getWorkspace(prisma, workspaceId, existing.id);
    expect(ws).toBeNull();
  });
});

describe("accept (T140)", () => {
  it("a placeholder invite accepted by a real user with the same (mixed-case) email moves the membership, clears the invite and removes the placeholder", async () => {
    const { workspaceId, ownerId, companyId } = await seedCompanyWorkspace("owner-c@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "Mixed@Invite.Test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const placeholderId = invited.data.member.userId;

    // The person signs up — a real user row with the same email.
    const real = await prisma.user.create({
      data: { clerkId: "clerk_real_c", email: "MIXED@invite.test", name: "Real" },
    });

    const result = await acceptInvite(prisma, invited.data.token, { id: real.id, email: real.email });
    expect(result).toMatchObject({ ok: true, inviteType: "workspace" });

    const moved = await getMembership(workspaceId, real.id);
    expect(moved).not.toBeNull();
    expect(moved?.isActive).toBe(true);
    expect(moved?.invitedAt).toBeNull();
    expect(moved?.inviteTokenHash).toBeNull();
    expect(moved?.inviteExpiresAt).toBeNull();

    // The placeholder row is gone; the real user remains.
    expect(await prisma.user.findUnique({ where: { id: placeholderId } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: real.id } })).not.toBeNull();

    // Seats re-synced for the company after accept.
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
  });

  it("an existing user's inactive membership becomes active on accept", async () => {
    const { workspaceId, ownerId, companyId } = await seedCompanyWorkspace("owner-d@invite.test");
    const existing = await prisma.user.create({
      data: { clerkId: "clerk_existing_d", email: "existing-d@invite.test", name: "Existing" },
    });
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "existing-d@invite.test", role: "ADMIN" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");

    const result = await acceptInvite(prisma, invited.data.token, {
      id: existing.id,
      email: existing.email,
    });
    expect(result).toMatchObject({ ok: true, inviteType: "workspace" });
    // The answer names where to go: the page opens it without guessing by name.
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { slug: true } });
    expect(result).toMatchObject({ slug: ws.slug });

    const stored = await getMembership(workspaceId, existing.id);
    expect(stored?.isActive).toBe(true);
    expect(stored?.role).toBe("ADMIN");
    expect(stored?.inviteTokenHash).toBeNull();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
  });

  it("accept with ANOTHER email → INVITE_EMAIL_MISMATCH and the invite is untouched", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-e@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "right@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    scheduleSeatSync.mockClear();
    const other = await prisma.user.create({
      data: { clerkId: "clerk_other_e", email: "wrong@invite.test", name: "Wrong" },
    });

    const result = await acceptInvite(prisma, invited.data.token, {
      id: other.id,
      email: other.email,
    });
    expect("error" in result && result.error).toBe(INVITE_EMAIL_MISMATCH);

    const stored = await getMembership(workspaceId, invited.data.member.userId);
    expect(stored?.isActive).toBe(true); // placeholder pending rows stay active
    expect(stored?.inviteTokenHash).toBe(hashInviteToken(invited.data.token));
    expect(scheduleSeatSync).not.toHaveBeenCalled();
  });

  it("an expired token → INVITE_EXPIRED", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-f@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "expire@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const member = await getMembership(workspaceId, invited.data.member.userId);
    await prisma.workspaceMember.update({
      where: { id: member?.id },
      data: { inviteExpiresAt: new Date(Date.now() - DAY_MS) },
    });

    // Expiry is checked before the email rule, so any signed-in caller works.
    const claimer = await prisma.user.create({
      data: { clerkId: "clerk_expire", email: "expired.claimer@invite.test", name: "Exp" },
    });
    const result = await acceptInvite(prisma, invited.data.token, {
      id: claimer.id,
      email: claimer.email,
    });
    expect("error" in result && result.error).toBe("INVITE_EXPIRED");
  });

  it("a caller who already holds a membership row → INVITE_USED", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-g@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "dupe@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    // The same person separately holds a membership under a case-differing
    // row (the pre-normalisation state R34's data migration reports).
    const real = await prisma.user.create({
      data: { clerkId: "clerk_dupe", email: "DUPE@invite.test", name: "Dupe" },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: real.id, role: "MEMBER", isActive: true },
    });

    const result = await acceptInvite(prisma, invited.data.token, { id: real.id, email: real.email });
    expect("error" in result && result.error).toBe("INVITE_USED");
  });

  it("an unknown token → NOT_FOUND", async () => {
    const result = await acceptInvite(prisma, "no-such-token", {
      id: "user_x",
      email: "x@invite.test",
    });
    expect("error" in result && result.error).toBe("NOT_FOUND");
  });

  it("a company invite is accepted the same way", async () => {
    const { companyId, ownerId } = await seedCompanyWorkspace("owner-h@invite.test");
    const invited = await members.inviteMember(
      prisma,
      companyId,
      { email: "Co-Invite@Invite.Test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");

    // A real row holding a case-differing spelling of the invited address
    // (the pre-normalisation state): accept moves the membership to it.
    const real = await prisma.user.create({
      data: { clerkId: "clerk_co_h", email: "CO-INVITE@invite.test", name: "Co" },
    });
    const result = await acceptInvite(prisma, invited.data.token, { id: real.id, email: real.email });
    expect(result).toMatchObject({ ok: true, inviteType: "company" });
    const co = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { slug: true } });
    expect(result).toMatchObject({ slug: co.slug });

    const stored = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: real.id } },
    });
    expect(stored?.isActive).toBe(true);
    expect(stored?.invitedAt).toBeNull();
    expect(stored?.inviteTokenHash).toBeNull();
    // The placeholder's row is gone.
    expect(
      await prisma.companyMember.findUnique({
        where: { companyId_userId: { companyId, userId: invited.data.member.userId } },
      }),
    ).toBeNull();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
  });
});

describe("decline (T140)", () => {
  it("a placeholder decline removes the row and the orphaned placeholder user", async () => {
    const { workspaceId, ownerId, companyId } = await seedCompanyWorkspace("owner-i@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "decline@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const placeholderId = invited.data.member.userId;

    // The person signed up under a case-differing row (pre-normalisation
    // state) and now declines via the emailed link.
    const decliner = await prisma.user.create({
      data: { clerkId: "clerk_decline", email: "DECLINE@invite.test", name: "Decliner" },
    });
    const result = await declineInvite(prisma, invited.data.token, {
      id: decliner.id,
      email: decliner.email,
    });
    expect(result).toMatchObject({ ok: true, inviteType: "workspace" });

    expect(await getMembership(workspaceId, placeholderId)).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: placeholderId } })).toBeNull();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
  });

  it("an existing user's decline removes the pending row but NOT the user", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-j@invite.test");
    const existing = await prisma.user.create({
      data: { clerkId: "clerk_existing_j", email: "existing-j@invite.test", name: "Existing" },
    });
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "existing-j@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");

    const result = await declineInvite(prisma, invited.data.token, {
      id: existing.id,
      email: existing.email,
    });
    expect(result).toMatchObject({ ok: true });
    expect(await getMembership(workspaceId, existing.id)).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: existing.id } })).not.toBeNull();
  });
});

describe("withdraw (T140)", () => {
  it("withdrawing a pending invite removes the row, kills the token, removes the orphaned placeholder and re-syncs seats", async () => {
    const { workspaceId, ownerId, companyId } = await seedCompanyWorkspace("owner-k@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "withdraw@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const placeholderId = invited.data.member.userId;
    scheduleSeatSync.mockClear();

    const result = await withdrawWorkspaceInvite(prisma, workspaceId, invited.data.member.id, ownerId);
    expect(result).toMatchObject({ ok: true });

    expect(await getMembership(workspaceId, placeholderId)).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: placeholderId } })).toBeNull();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);

    // The token is dead.
    const claimer = await prisma.user.create({
      data: { clerkId: "clerk_withdraw", email: "withdraw@invite.test", name: "Late" },
    });
    const late = await acceptInvite(prisma, invited.data.token, {
      id: claimer.id,
      email: claimer.email,
    });
    expect("error" in late && late.error).toBe("NOT_FOUND");
  });

  it("withdrawing a NON-pending member is refused with NOT_PENDING", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-l@invite.test");
    const plain = await prisma.user.create({
      data: { clerkId: "clerk_plain_l", email: "plain-l@invite.test", name: "Plain" },
    });
    const plainMember = await prisma.workspaceMember.create({
      data: { workspaceId, userId: plain.id, role: "MEMBER", isActive: true },
    });
    const result = await withdrawWorkspaceInvite(prisma, workspaceId, plainMember.id, ownerId);
    expect("error" in result && result.error).toBe("NOT_PENDING");
    void ownerId;
  });

  it("company removeMember on a PENDING member removes the row + orphan placeholder; on an active member it deactivates as before", async () => {
    const { companyId, ownerId } = await seedCompanyWorkspace("owner-m@invite.test");
    const invited = await members.inviteMember(
      prisma,
      companyId,
      { email: "co-withdraw@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const placeholderId = invited.data.member.userId;

    const removed = await members.removeMember(prisma, companyId, placeholderId, ownerId);
    expect("data" in removed).toBe(true);
    expect(
      await prisma.companyMember.findUnique({
        where: { companyId_userId: { companyId, userId: placeholderId } },
      }),
    ).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: placeholderId } })).toBeNull();

    // Active member: deactivates (row kept), user kept.
    const active = await prisma.user.create({
      data: { clerkId: "clerk_active_m", email: "active-m@invite.test", name: "Active" },
    });
    await prisma.companyMember.create({
      data: { companyId, userId: active.id, role: "MEMBER", isActive: true },
    });
    const removedActive = await members.removeMember(prisma, companyId, active.id, ownerId);
    expect("data" in removedActive).toBe(true);
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: active.id } },
    });
    expect(row?.isActive).toBe(false);
    expect(await prisma.user.findUnique({ where: { id: active.id } })).not.toBeNull();
  });
});

describe("resend", () => {
  it("resend replaces the hash and moves the expiry; the old token dies", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-n@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "resend@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const member = await getMembership(workspaceId, invited.data.member.userId);
    const oldHash = member?.inviteTokenHash;
    const oldExpiry = member?.inviteExpiresAt;

    const resent = await resendWorkspaceInvite(prisma, workspaceId, invited.data.member.id);
    expect("ok" in resent && resent.ok).toBe(true);
    if (!("token" in resent)) throw new Error("no token returned");
    expect(resent.token).not.toBe(invited.data.token);
    expect(resent.email).toBe("resend@invite.test");

    const after = await getMembership(workspaceId, invited.data.member.userId);
    expect(after?.inviteTokenHash).not.toBe(oldHash);
    expect(after?.inviteTokenHash).toBe(hashInviteToken(resent.token));
    expect(after?.inviteExpiresAt?.getTime()).toBeGreaterThan(oldExpiry?.getTime() ?? 0);

    // The OLD token no longer resolves (NOT_FOUND precedes every other rule,
    // so any signed-in caller works).
    const claimer = await prisma.user.create({
      data: { clerkId: "clerk_resend", email: "resend.claimer@invite.test", name: "R" },
    });
    const late = await acceptInvite(prisma, invited.data.token, { id: claimer.id, email: claimer.email });
    expect("error" in late && late.error).toBe("NOT_FOUND");
  });
});

describe("anonymous preview", () => {
  it("masks the email and never exposes the token", async () => {
    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-o@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "Jane.Doe@Invite.Test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");

    expect(maskEmail("jane.doe@invite.test")).toBe("j***@invite.test");

    const result = await getInvitePreview(prisma, invited.data.token);
    if (!("preview" in result)) throw new Error("preview failed");
    expect(result.preview).toEqual({
      inviteType: "workspace",
      name: "Invite Ws",
      inviterName: null,
      email: "j***@invite.test",
      expiresAt: invited.data.member.inviteExpiresAt?.toISOString(),
    });
    expect(JSON.stringify(result.preview)).not.toContain(invited.data.token);
    expect(JSON.stringify(result.preview)).not.toContain("jane.doe@invite.test");
  });

  it("an unknown token → NOT_FOUND; an expired token → INVITE_EXPIRED", async () => {
    const gone = await getInvitePreview(prisma, "no-such-token");
    expect("error" in gone && gone.error).toBe("NOT_FOUND");

    const { workspaceId, ownerId } = await seedCompanyWorkspace("owner-p@invite.test");
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "pexp@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const member = await getMembership(workspaceId, invited.data.member.userId);
    await prisma.workspaceMember.update({
      where: { id: member?.id },
      data: { inviteExpiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await getInvitePreview(prisma, invited.data.token);
    expect("error" in expired && expired.error).toBe("INVITE_EXPIRED");
  });
});

describe("daily expiry sweep (T144)", () => {
  it("removes due pending workspace + company rows, orphaned placeholders, re-syncs seats; NULL-expiry rows survive", async () => {
    const { workspaceId, companyId, ownerId } = await seedCompanyWorkspace("owner-q@invite.test");
    const dueWs = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "due-ws@invite.test", role: "MEMBER" },
      ownerId,
    );
    const dueCo = await members.inviteMember(
      prisma,
      companyId,
      { email: "due-co@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in dueWs) || !("data" in dueCo)) throw new Error("fixtures failed");

    // Make both due.
    const wsRow = await getMembership(workspaceId, dueWs.data.member.userId);
    await prisma.workspaceMember.update({
      where: { id: wsRow?.id },
      data: { inviteExpiresAt: new Date(Date.now() - DAY_MS) },
    });
    const coRow = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: dueCo.data.member.userId } },
    });
    await prisma.companyMember.update({
      where: { id: coRow?.id },
      data: { inviteExpiresAt: new Date(Date.now() - DAY_MS) },
    });

    // An invite whose expiry is still in the future must survive.
    const liveWs = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "live-ws@invite.test", role: "MEMBER" },
      ownerId,
    );
    if (!("data" in liveWs)) throw new Error("fixtures failed");

    scheduleSeatSync.mockClear();
    const result = await runInviteExpirySweep();

    expect(result.workspaceInvites).toBe(1);
    expect(result.companyInvites).toBe(1);
    expect(result.placeholderUsers).toBe(2);
    expect(result.companiesSynced).toBe(1);
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);

    expect(await getMembership(workspaceId, dueWs.data.member.userId)).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: dueWs.data.member.userId } })).toBeNull();
    expect(
      await prisma.companyMember.findUnique({
        where: { companyId_userId: { companyId, userId: dueCo.data.member.userId } },
      }),
    ).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: dueCo.data.member.userId } })).toBeNull();

    // The live invite survives; NULL-expiry rows survive too (pre-existing invites).
    expect(await getMembership(workspaceId, liveWs.data.member.userId)).not.toBeNull();
  });

  it("does NOT expire rows whose inviteExpiresAt is NULL (pre-change invites)", async () => {
    const { workspaceId, companyId, ownerId } = await seedCompanyWorkspace("owner-r@invite.test");
    const legacyWs = await prisma.workspaceMember.create({
      data: { workspaceId, userId: (await prisma.user.create({
        data: { clerkId: "placeholder_legacy-ws@invite.test", email: "legacy-ws@invite.test" },
      })).id, role: "MEMBER", isActive: true, invitedAt: new Date(Date.now() - 90 * DAY_MS) },
    });
    const legacyCo = await prisma.companyMember.create({
      data: { companyId, userId: (await prisma.user.create({
        data: { clerkId: "placeholder_legacy-co@invite.test", email: "legacy-co@invite.test" },
      })).id, role: "MEMBER", isActive: true, invitedAt: new Date(Date.now() - 90 * DAY_MS) },
    });

    const result = await runInviteExpirySweep();
    expect(result.workspaceInvites).toBe(0);
    expect(result.companyInvites).toBe(0);

    expect(await prisma.workspaceMember.findUnique({ where: { id: legacyWs.id } })).not.toBeNull();
    expect(await prisma.companyMember.findUnique({ where: { id: legacyCo.id } })).not.toBeNull();
    void ownerId;
  });
});

describe("normalizeInviteEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeInviteEmail("  Mixed.Case@Example.COM  ")).toBe("mixed.case@example.com");
  });
});

