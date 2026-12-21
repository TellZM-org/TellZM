/**
 * Spec 078 phase 8 — review cases for the invite work (T140/T142/T144).
 * Each one failed against the first implementation.
 *
 *   H1 — resending a company invite needs company admin rights: a stranger
 *        and an ordinary member are refused, and the stored token is untouched.
 *   H2 — an invited EXISTING user (inactive until they accept) occupies a
 *        pending seat, so the seat cap counts them; accepting moves the seat
 *        from pending to member.
 *   H3 — first sign-in acceptance skips an EXPIRED invite: the row is removed,
 *        not turned into an active membership.
 *   H4 — an admin cannot activate a pending invite for the invitee
 *        (workspace reactivate, company member update).
 *   H5 — the member list shows an invited existing user as "pending", with the
 *        expiry, and never returns the token hash; neither does the invite result.
 *   H6 — the expiry sweep never removes an ACCEPTED membership, even if a
 *        stale expiry date was left on the row.
 *   H7 — the company member list says which rows are pending and when they expire.
 *   H8 — rows written before invite tokens existed: the old sign-in link never
 *        cleared `invitedAt`, so real, active members still carry it (about ten
 *        such rows on production on 2026-12-12). They are members, not pending
 *        invites; a row of a person who never signed in IS still pending.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import { prisma, resetDb } from "../../__tests__/setup.js";
import * as workspaceService from "../workspace.service.js";
import * as members from "../company-member.service.js";
import {
  acceptInvite,
  acceptPendingInvitesForUser,
  resendCompanyInvite,
  resendWorkspaceInvite,
  withdrawWorkspaceInvite,
} from "../invite.service.js";
import { countSeats } from "../../edition/entitlements.js";
import { runInviteExpirySweep } from "../../workers/invite-expiry.worker.js";

const scheduleSeatSync = vi.fn();
vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return { ...actual, scheduleSeatSync: (...args: unknown[]) => scheduleSeatSync(...(args as [string])) };
});

const DAY_MS = 24 * 60 * 60 * 1000;

async function seed(tag: string) {
  const owner = await prisma.user.create({ data: { clerkId: `own_${tag}`, email: `owner-${tag}@harden.test`, name: "Owner" } });
  const company = await prisma.company.create({
    data: { name: "Harden Co", slug: `harden-${tag}`, effectivePlanKey: "FREE", effectivePlanSource: "FREE", billingState: "OK" },
  });
  await prisma.companyMember.create({ data: { companyId: company.id, userId: owner.id, role: "OWNER", isActive: true } });
  const workspace = await prisma.workspace.create({ data: { name: "Harden Ws", slug: `harden-ws-${tag}`, companyId: company.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: owner.id, role: "OWNER", isActive: true } });
  return { companyId: company.id, workspaceId: workspace.id, ownerId: owner.id };
}

async function realUser(tag: string) {
  return prisma.user.create({ data: { clerkId: `clerk_${tag}`, email: `${tag}@harden.test`, name: tag } });
}

async function inviteWs(workspaceId: string, ownerId: string, email: string) {
  const r = await workspaceService.inviteWorkspaceMember(prisma, workspaceId, { email, role: "MEMBER" }, ownerId);
  if (!("data" in r)) throw new Error(`invite failed: ${JSON.stringify(r)}`);
  return r.data;
}

async function inviteCo(companyId: string, ownerId: string, email: string) {
  const r = await members.inviteMember(prisma, companyId, { email, role: "MEMBER" }, ownerId);
  if (!("data" in r)) throw new Error(`company invite failed: ${JSON.stringify(r)}`);
  return r.data;
}

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  scheduleSeatSync.mockResolvedValue(undefined);
});

describe("H1 company invite resend needs company admin rights", () => {
  it("refuses a stranger and an ordinary member; the stored token is untouched; an owner may resend", async () => {
    const { companyId, ownerId } = await seed("h1");
    const invited = await inviteCo(companyId, ownerId, "h1-invitee@harden.test");
    const targetUserId = invited.member.userId;
    const before = await prisma.companyMember.findUniqueOrThrow({ where: { companyId_userId: { companyId, userId: targetUserId } } });

    const stranger = await realUser("h1-stranger");
    const plain = await realUser("h1-plain");
    await prisma.companyMember.create({ data: { companyId, userId: plain.id, role: "MEMBER", isActive: true } });

    for (const actor of [stranger.id, plain.id]) {
      const refused = await resendCompanyInvite(prisma, companyId, targetUserId, actor);
      expect(refused).toMatchObject({ error: "FORBIDDEN" });
    }
    const after = await prisma.companyMember.findUniqueOrThrow({ where: { companyId_userId: { companyId, userId: targetUserId } } });
    expect(after.inviteTokenHash).toBe(before.inviteTokenHash);
    expect(after.inviteExpiresAt?.getTime()).toBe(before.inviteExpiresAt?.getTime());

    const allowed = await resendCompanyInvite(prisma, companyId, targetUserId, ownerId);
    expect(allowed).toMatchObject({ ok: true });
  });
});

describe.skipIf(!HAS_CLOUD_TREE)("H2 an invited existing user occupies a pending seat", () => {
  it("workspace invite: pending 1 before accept, member after", async () => {
    const { companyId, workspaceId, ownerId } = await seed("h2a");
    const existing = await realUser("h2a-existing");
    const before = await countSeats(prisma, companyId);

    const invited = await inviteWs(workspaceId, ownerId, existing.email);
    const pendingState = await countSeats(prisma, companyId);
    expect(pendingState.pending).toBe(before.pending + 1);
    expect(pendingState.members).toBe(before.members);
    expect(pendingState.billable).toBe(before.billable);

    await acceptInvite(prisma, invited.token, { id: existing.id, email: existing.email });
    const accepted = await countSeats(prisma, companyId);
    expect(accepted.pending).toBe(before.pending);
    expect(accepted.members).toBe(before.members + 1);
  });

  it("company invite: pending 1 before accept", async () => {
    const { companyId, ownerId } = await seed("h2b");
    const existing = await realUser("h2b-existing");
    const before = await countSeats(prisma, companyId);

    await inviteCo(companyId, ownerId, existing.email);

    expect((await countSeats(prisma, companyId)).pending).toBe(before.pending + 1);
  });

  it("someone who already holds a seat in the company is not counted twice while invited to a second workspace", async () => {
    const { companyId, ownerId } = await seed("h2c");
    const existing = await realUser("h2c-existing");
    await prisma.companyMember.create({ data: { companyId, userId: existing.id, role: "MEMBER", isActive: true } });
    const second = await prisma.workspace.create({ data: { name: "Second", slug: "harden-ws-h2c-2", companyId } });
    await prisma.workspaceMember.create({ data: { workspaceId: second.id, userId: ownerId, role: "OWNER", isActive: true } });
    const before = await countSeats(prisma, companyId);

    await inviteWs(second.id, ownerId, existing.email);

    const after = await countSeats(prisma, companyId);
    expect(after.pending).toBe(before.pending);
    expect(after.members).toBe(before.members);
  });

  it("a deactivated membership is not a pending seat", async () => {
    const { companyId, workspaceId, ownerId } = await seed("h2d");
    const gone = await realUser("h2d-gone");
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: gone.id, role: "MEMBER", isActive: false, deactivatedAt: new Date() },
    });
    expect((await countSeats(prisma, companyId)).pending).toBe(0);
    void ownerId;
  });
});

describe("H3 first sign-in acceptance skips an expired invite", () => {
  it("removes the expired row and accepts the live one", async () => {
    const a = await seed("h3a");
    const b = await seed("h3b");
    const email = "h3-new@harden.test";
    const expired = await inviteWs(a.workspaceId, a.ownerId, email);
    await inviteWs(b.workspaceId, b.ownerId, email);
    const placeholderId = expired.member.userId;
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: a.workspaceId, userId: placeholderId } },
      data: { inviteExpiresAt: new Date(Date.now() - DAY_MS) },
    });

    const accepted = await acceptPendingInvitesForUser(prisma, placeholderId);

    expect(accepted).toBe(1);
    expect(
      await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: a.workspaceId, userId: placeholderId } } }),
    ).toBeNull();
    const live = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: b.workspaceId, userId: placeholderId } },
    });
    expect(live).toMatchObject({ isActive: true, invitedAt: null, inviteTokenHash: null, inviteExpiresAt: null });
  });
});

describe("H4 an admin cannot accept an invite on the invitee's behalf", () => {
  it("workspace reactivate refuses a pending invite", async () => {
    const { workspaceId, ownerId } = await seed("h4a");
    const existing = await realUser("h4a-existing");
    const invited = await inviteWs(workspaceId, ownerId, existing.email);

    const result = await workspaceService.reactivateWorkspaceMember(prisma, workspaceId, invited.member.id, ownerId);

    expect(result).toMatchObject({ error: "CONFLICT" });
    const row = await prisma.workspaceMember.findUniqueOrThrow({ where: { id: invited.member.id } });
    expect(row.isActive).toBe(false);
    expect(row.inviteTokenHash).not.toBeNull();
  });

  it("company member update refuses to change isActive on a pending invite, but may change its role", async () => {
    const { companyId, ownerId } = await seed("h4b");
    const existing = await realUser("h4b-existing");
    await inviteCo(companyId, ownerId, existing.email);

    const activate = await members.updateMember(prisma, companyId, existing.id, { isActive: true }, ownerId);
    expect(activate).toMatchObject({ error: "CONFLICT" });
    const row = await prisma.companyMember.findUniqueOrThrow({ where: { companyId_userId: { companyId, userId: existing.id } } });
    expect(row.isActive).toBe(false);

    const role = await members.updateMember(prisma, companyId, existing.id, { role: "ADMIN" }, ownerId);
    expect("data" in role).toBe(true);
  });
});

describe("H5 member list and invite result", () => {
  it("lists an invited existing user as pending with the expiry, and never returns the token hash", async () => {
    const { workspaceId, ownerId } = await seed("h5");
    const existing = await realUser("h5-existing");
    const invited = await inviteWs(workspaceId, ownerId, existing.email);
    expect(JSON.stringify(invited.member)).not.toContain("inviteTokenHash");

    const listed = await workspaceService.listMembers(prisma, workspaceId, ownerId);
    if (!("data" in listed) || !listed.data) throw new Error("list failed");
    const row = listed.data.find((m) => m.userId === existing.id);
    expect(row?.status).toBe("pending");
    expect(row?.inviteExpiresAt).toBeInstanceOf(Date);
    expect(JSON.stringify(listed.data)).not.toContain("inviteTokenHash");

    await prisma.workspaceMember.update({ where: { id: invited.member.id }, data: { inviteExpiresAt: new Date(Date.now() - DAY_MS) } });
    const again = await workspaceService.listMembers(prisma, workspaceId, ownerId);
    if (!("data" in again) || !again.data) throw new Error("list failed");
    expect(again.data.find((m) => m.userId === existing.id)?.status).toBe("expired");
  });
});

describe("H6 the expiry sweep leaves accepted memberships alone", () => {
  it("does not remove an active, accepted member that carries a stale expiry date", async () => {
    const { workspaceId, companyId } = await seed("h6");
    const member = await realUser("h6-member");
    const ws = await prisma.workspaceMember.create({
      data: { workspaceId, userId: member.id, role: "MEMBER", isActive: true, inviteExpiresAt: new Date(Date.now() - DAY_MS) },
    });
    const co = await prisma.companyMember.create({
      data: { companyId, userId: member.id, role: "MEMBER", isActive: true, inviteExpiresAt: new Date(Date.now() - DAY_MS) },
    });

    await runInviteExpirySweep();

    expect(await prisma.workspaceMember.findUnique({ where: { id: ws.id } })).not.toBeNull();
    expect(await prisma.companyMember.findUnique({ where: { id: co.id } })).not.toBeNull();
  });
});

describe("H7 company member list shows pending invites", () => {
  it("marks the invited row pending with its expiry; an accepted row is not pending", async () => {
    const { companyId, ownerId } = await seed("h7");
    const existing = await realUser("h7-existing");
    await inviteCo(companyId, ownerId, existing.email);

    const listed = await members.listMembers(prisma, companyId, ownerId);
    if (!("data" in listed)) throw new Error("list failed");
    const invitedRow = listed.data.find((m) => m.userId === existing.id);
    expect(invitedRow?.pending).toBe(true);
    expect(typeof invitedRow?.inviteExpiresAt).toBe("string");
    const ownerRow = listed.data.find((m) => m.userId === ownerId);
    expect(ownerRow?.pending).toBe(false);
    expect(ownerRow?.inviteExpiresAt).toBeNull();
  });
});

describe.skipIf(!HAS_CLOUD_TREE)("H8 rows from before invite tokens", () => {
  it("an active member with a stale invitedAt is a member: listed active, not withdrawable, not resendable, not a pending seat", async () => {
    const { workspaceId, companyId, ownerId } = await seed("h8a");
    const veteran = await realUser("h8a-veteran");
    const row = await prisma.workspaceMember.create({
      data: { workspaceId, userId: veteran.id, role: "MEMBER", isActive: true, invitedAt: new Date(Date.now() - 90 * DAY_MS) },
    });

    const listed = await workspaceService.listMembers(prisma, workspaceId, ownerId);
    if (!("data" in listed) || !listed.data) throw new Error("list failed");
    expect(listed.data.find((m) => m.userId === veteran.id)?.status).toBe("active");

    expect(await withdrawWorkspaceInvite(prisma, workspaceId, row.id)).toMatchObject({ error: "NOT_PENDING" });
    expect(await resendWorkspaceInvite(prisma, workspaceId, row.id)).toMatchObject({ error: "NOT_PENDING" });
    expect(await prisma.workspaceMember.findUnique({ where: { id: row.id } })).not.toBeNull();

    const seats = await countSeats(prisma, companyId);
    expect(seats.pending).toBe(0);
    expect(seats.members).toBe(2);
  });

  it("a deactivated member with a stale invitedAt can be reactivated and is not a pending seat", async () => {
    const { workspaceId, companyId, ownerId } = await seed("h8b");
    const veteran = await realUser("h8b-veteran");
    // Inactive without a deactivation date: rows like this predate the date column.
    const row = await prisma.workspaceMember.create({
      data: { workspaceId, userId: veteran.id, role: "MEMBER", isActive: false, invitedAt: new Date(Date.now() - 90 * DAY_MS) },
    });
    expect((await countSeats(prisma, companyId)).pending).toBe(0);

    const result = await workspaceService.reactivateWorkspaceMember(prisma, workspaceId, row.id, ownerId);

    expect(result).toMatchObject({ data: { ok: true } });
  });

  it("a person who never signed in is still pending without a token: listed pending, resendable, withdrawable", async () => {
    const { workspaceId, ownerId } = await seed("h8c");
    const ghost = await prisma.user.create({ data: { clerkId: "placeholder_h8c-ghost@harden.test", email: "h8c-ghost@harden.test" } });
    const row = await prisma.workspaceMember.create({
      data: { workspaceId, userId: ghost.id, role: "MEMBER", isActive: true, invitedAt: new Date(Date.now() - 90 * DAY_MS) },
    });

    const listed = await workspaceService.listMembers(prisma, workspaceId, ownerId);
    if (!("data" in listed) || !listed.data) throw new Error("list failed");
    expect(listed.data.find((m) => m.userId === ghost.id)?.status).toBe("pending");

    const resent = await resendWorkspaceInvite(prisma, workspaceId, row.id);
    expect(resent).toMatchObject({ ok: true });
    expect((await prisma.workspaceMember.findUniqueOrThrow({ where: { id: row.id } })).inviteExpiresAt).not.toBeNull();

    expect(await withdrawWorkspaceInvite(prisma, workspaceId, row.id)).toMatchObject({ ok: true });
    expect(await prisma.user.findUnique({ where: { id: ghost.id } })).toBeNull();
  });

  it("sign-up acceptance clears a stale invitedAt without switching an inactive legacy row on", async () => {
    const { workspaceId } = await seed("h8d");
    const seeded = await realUser("h8d-seeded");
    const row = await prisma.workspaceMember.create({
      data: { workspaceId, userId: seeded.id, role: "MEMBER", isActive: false, invitedAt: new Date(Date.now() - 90 * DAY_MS) },
    });

    await acceptPendingInvitesForUser(prisma, seeded.id);

    const after = await prisma.workspaceMember.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.isActive).toBe(false);
    expect(after.invitedAt).toBeNull();
  });
});
