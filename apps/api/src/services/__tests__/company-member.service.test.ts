/**
 * Tests for company-member.service — add/update/remove with role + LAST_OWNER
 * guard. Real-Prisma testcontainer.
 *
 * Spec 078 T238: POST /companies/:companyId/members no longer makes an
 * existing account an active member at once — the add becomes an INVITE. The
 * row is created pending-inactive with a token; the person is in only once
 * they accept. T229: the add path shares the invite's seat-charge
 * confirmation (assertSeatChargeConfirmed) and the company-row lock.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { CompanyMemberRole } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import * as svc from "../company-member.service.js";
import * as companies from "../company.service.js";

describe("company-member.service", () => {
  let ownerId: string;
  let otherUserId: string;
  let companyId: string;

  beforeEach(async () => {
    await prisma.company.deleteMany({});
    const o = await prisma.user.create({
      data: { clerkId: `c_${Math.random().toString(36).slice(2, 9)}`, email: `o-${Math.random().toString(36).slice(2, 7)}@local`, updatedAt: new Date() },
    });
    const u = await prisma.user.create({
      data: { clerkId: `c_${Math.random().toString(36).slice(2, 9)}`, email: `u-${Math.random().toString(36).slice(2, 7)}@local`, updatedAt: new Date() },
    });
    ownerId = o.id;
    otherUserId = u.id;
    const slug = `tc-${Math.random().toString(36).slice(2, 7)}`;
    const co = await prisma.company.create({ data: { name: "TestCo", slug } });
    await prisma.companyMember.create({
      data: { companyId: co.id, userId: ownerId, role: "OWNER", isActive: true },
    });
    companyId = co.id;
  });

  async function addActiveMember(userId: string, role: CompanyMemberRole): Promise<void> {
    await prisma.companyMember.create({
      data: { companyId, userId, role, isActive: true },
    });
  }

  it("addMember creates a PENDING invite, not an active member (T238)", async () => {
    const r = await svc.addMember(prisma, companyId, { userId: otherUserId, role: "MEMBER" }, ownerId);
    expect("data" in r).toBe(true);
    if (!("data" in r)) return;
    expect(r.data.member.userId).toBe(otherUserId);
    expect(r.data.member.role).toBe("MEMBER");
    expect(r.data.pending).toBe(true);
    expect(typeof r.data.token).toBe("string");
    expect(r.data.token.length).toBeGreaterThan(0);
    // Never leak the token hash through the DTO.
    expect(JSON.stringify(r.data.member)).not.toContain("inviteTokenHash");

    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: otherUserId } },
    });
    expect(row?.isActive).toBe(false);
    expect(row?.inviteTokenHash).not.toBeNull();
    expect(row?.inviteExpiresAt).not.toBeNull();
    expect(row?.invitedAt).not.toBeNull();
  });

  it("addMember returns CONFLICT when the user is already an active member", async () => {
    await addActiveMember(otherUserId, "MEMBER");
    const r = await svc.addMember(prisma, companyId, { userId: otherUserId, role: "ADMIN" }, ownerId);
    expect("error" in r && r.error).toBe("CONFLICT");
  });

  it("addMember re-invites a previously removed member with a fresh pending invite", async () => {
    await svc.addMember(prisma, companyId, { userId: otherUserId, role: "MEMBER" }, ownerId);
    await svc.removeMember(prisma, companyId, otherUserId, ownerId);
    const r = await svc.addMember(prisma, companyId, { userId: otherUserId, role: "ADMIN" }, ownerId);
    expect("data" in r).toBe(true);
    if (!("data" in r)) return;
    expect(r.data.pending).toBe(true);
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: otherUserId } },
    });
    expect(row?.isActive).toBe(false);
    expect(row?.inviteTokenHash).not.toBeNull();
    expect(row?.role).toBe("ADMIN");
  });

  it("addMember returns NOT_FOUND for a user id that does not exist", async () => {
    const r = await svc.addMember(prisma, companyId, { userId: "user_missing", role: "MEMBER" }, ownerId);
    expect("error" in r && r.error).toBe("NOT_FOUND");
  });

  it("addMember refuses an archived user", async () => {
    await prisma.user.update({ where: { id: otherUserId }, data: { deletedAt: new Date() } });
    const r = await svc.addMember(prisma, companyId, { userId: otherUserId, role: "MEMBER" }, ownerId);
    expect("error" in r && r.error).toBe("FORBIDDEN");
  });

  it("addMember by a non-admin is refused", async () => {
    await addActiveMember(otherUserId, "MEMBER");
    const r = await svc.addMember(
      prisma,
      companyId,
      { userId: otherUserId, role: "MEMBER" as const },
      otherUserId,
    );
    expect("error" in r && r.error).toBe("FORBIDDEN");
  });

  it("updateMember promotes role when caller is OWNER", async () => {
    await addActiveMember(otherUserId, "MEMBER");
    const r = await svc.updateMember(prisma, companyId, otherUserId, { role: "ADMIN" }, ownerId);
    expect("data" in r).toBe(true);
    if ("data" in r) expect(r.data.role).toBe("ADMIN");
  });

  it("removeMember soft-deactivates (isActive = false)", async () => {
    await addActiveMember(otherUserId, "MEMBER");
    const r = await svc.removeMember(prisma, companyId, otherUserId, ownerId);
    expect("data" in r).toBe(true);
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: otherUserId } },
    });
    expect(row?.isActive).toBe(false);
  });

  it("removeMember withdraws a pending invite", async () => {
    await svc.addMember(prisma, companyId, { userId: otherUserId, role: "MEMBER" }, ownerId);
    const r = await svc.removeMember(prisma, companyId, otherUserId, ownerId);
    expect("data" in r).toBe(true);
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: otherUserId } },
    });
    expect(row).toBeNull();
  });

  it("an administrator neither withdraws nor lowers the invitation of an owner; an owner does (spec 088)", async () => {
    const admin = await prisma.user.create({ data: { clerkId: `c_${companyId}`, email: `admin-${companyId}@local` } });
    await addActiveMember(admin.id, "ADMIN");
    const invite = await svc.inviteMember(prisma, companyId, { email: `boss-${companyId}@local`, role: "OWNER" }, ownerId);
    if (!("data" in invite)) throw new Error("not invited");
    const invited = async (userId: string) => (await prisma.companyMember.findUnique({ where: { companyId_userId: { companyId, userId } } }))?.role;
    expect(await svc.removeMember(prisma, companyId, invite.data.member.userId, admin.id)).toMatchObject({ error: "FORBIDDEN" });
    expect(await invited(invite.data.member.userId)).toBe("OWNER");

    await svc.addMember(prisma, companyId, { userId: otherUserId, role: "OWNER" }, ownerId);
    const lower = (actorId: string) => svc.addMember(prisma, companyId, { userId: otherUserId, role: "MEMBER" }, actorId);
    expect(await lower(admin.id)).toMatchObject({ error: "FORBIDDEN" });
    expect(await invited(otherUserId)).toBe("OWNER");
    expect(await lower(ownerId)).toHaveProperty("data");
    expect(await invited(otherUserId)).toBe("MEMBER");
    expect(await svc.removeMember(prisma, companyId, invite.data.member.userId, ownerId)).toEqual({ data: { ok: true } });
  });

  it("LAST_OWNER guard — cannot remove the only OWNER", async () => {
    const r = await svc.removeMember(prisma, companyId, ownerId, ownerId);
    expect("error" in r && r.error).toBe("LAST_OWNER");
  });

  it("LAST_OWNER guard — cannot demote the only OWNER", async () => {
    const r = await svc.updateMember(prisma, companyId, ownerId, { role: "MEMBER" }, ownerId);
    expect("error" in r && r.error).toBe("LAST_OWNER");
  });

  it("inviteMember returns pending: true for an EXISTING user too (T238)", async () => {
    const email = (await prisma.user.findUnique({ where: { id: otherUserId }, select: { email: true } }))?.email ?? "";
    const r = await svc.inviteMember(prisma, companyId, { email, role: "MEMBER" }, ownerId);
    expect("data" in r).toBe(true);
    if (!("data" in r)) return;
    expect(r.data.pending).toBe(true);
    const row = await prisma.companyMember.findUnique({
      where: { companyId_userId: { companyId, userId: otherUserId } },
    });
    expect(row?.isActive).toBe(false);
    expect(row?.inviteTokenHash).not.toBeNull();
  });
});
