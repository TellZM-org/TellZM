import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma, resetDb } from "../../../__tests__/setup.js";
import * as passwords from "../password.service.js";
import {
  adminCreatePasswordResetLink,
  adminResetMemberTwoStep,
  adminGetCompanySignInSettings,
  adminSetTwoStepRequirement,
} from "../admin-auth.service.js";
import {
  AUTH_ADMIN_CANNOT_ACT_ON_OWNER,
  AUTH_ADMIN_REQUIRE_TWO_STEP,
  AUTH_ADMIN_SELF_ACTION,
  AUTH_ADMIN_TARGET_PENDING,
} from "@axon/shared-types";

beforeEach(async () => {
  await resetDb();
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
});

async function seedCompany() {
  const owner = await prisma.user.create({
    data: { clerkId: `local_owner_${Date.now()}`, email: `owner-${Date.now()}@example.test`, name: "Owner" },
  });
  const admin = await prisma.user.create({
    data: { clerkId: `local_admin_${Date.now()}`, email: `admin-${Date.now()}@example.test`, name: "Admin" },
  });
  const member = await prisma.user.create({
    data: { clerkId: `local_mem_${Date.now()}`, email: `member-${Date.now()}@example.test`, name: "Member" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Admin Auth Co",
      slug: `aac-${Math.random().toString(36).slice(2, 8)}`,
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
    ],
  });
  await prisma.localCredential.create({
    data: { userId: member.id, passwordHash: await passwords.hashPassword("member-pass-11") },
  });
  return { companyId: company.id, owner, admin, member };
}

describe("admin-auth.service", () => {
  it("returns a 24-hour reset link and cancels earlier links", async () => {
    const { companyId, admin, member } = await seedCompany();
    const first = await adminCreatePasswordResetLink(prisma, {
      companyId,
      targetUserId: member.id,
      actorId: admin.id,
      ipAddress: "203.0.113.1",
    });
    expect(first).toMatchObject({ ok: true });
    if (!("ok" in first) || !first.ok) return;
    const second = await adminCreatePasswordResetLink(prisma, {
      companyId,
      targetUserId: member.id,
      actorId: admin.id,
      ipAddress: "203.0.113.2",
    });
    expect("ok" in second && second.ok).toBe(true);
    const rows = await prisma.passwordReset.findMany({ where: { userId: member.id } });
    expect(rows.filter((r) => r.usedAt === null)).toHaveLength(1);
    expect(await prisma.securityEvent.count({ where: { type: "password_reset_by_admin" } })).toBe(2);
  });

  it("refuses admin resetting their own password link", async () => {
    const { companyId, admin } = await seedCompany();
    await prisma.localCredential.create({
      data: { userId: admin.id, passwordHash: await passwords.hashPassword("admin-pass-11") },
    });
    const result = await adminCreatePasswordResetLink(prisma, {
      companyId,
      targetUserId: admin.id,
      actorId: admin.id,
      ipAddress: null,
    });
    expect(result).toEqual(expect.objectContaining({ error: AUTH_ADMIN_SELF_ACTION }));
  });

  it("refuses non-owner acting on owner", async () => {
    const { companyId, owner, admin } = await seedCompany();
    await prisma.localCredential.create({
      data: { userId: owner.id, passwordHash: await passwords.hashPassword("owner-pass-11") },
    });
    const result = await adminCreatePasswordResetLink(prisma, {
      companyId,
      targetUserId: owner.id,
      actorId: admin.id,
      ipAddress: null,
    });
    expect(result).toEqual(expect.objectContaining({ error: AUTH_ADMIN_CANNOT_ACT_ON_OWNER }));
  });

  it("refuses reset link for a pending placeholder", async () => {
    const { companyId, admin } = await seedCompany();
    const pending = await prisma.user.create({
      data: { clerkId: "placeholder_pending@example.test", email: "pending@example.test" },
    });
    await prisma.companyMember.create({
      data: {
        companyId,
        userId: pending.id,
        role: "MEMBER",
        isActive: true,
        invitedAt: new Date(),
        inviteTokenHash: "abc",
      },
    });
    const result = await adminCreatePasswordResetLink(prisma, {
      companyId,
      targetUserId: pending.id,
      actorId: admin.id,
      ipAddress: null,
    });
    expect(result).toEqual(expect.objectContaining({ error: AUTH_ADMIN_TARGET_PENDING }));
  });

  it("reset-two-step ends sessions and records the event", async () => {
    const { companyId, admin, member } = await seedCompany();
    await prisma.localCredential.update({
      where: { userId: member.id },
      data: { totpEnabledAt: new Date(), totpSecretEnc: "enc" },
    });
    await prisma.localSession.create({
      data: {
        userId: member.id,
        tokenHash: "a".repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const result = await adminResetMemberTwoStep(prisma, {
      companyId,
      targetUserId: member.id,
      actorId: admin.id,
      ipAddress: null,
    });
    expect(result).toEqual({ ok: true });
    const cred = await prisma.localCredential.findUniqueOrThrow({ where: { userId: member.id } });
    expect(cred.totpEnabledAt).toBeNull();
    expect(
      await prisma.localSession.count({ where: { userId: member.id, endedAt: null } }),
    ).toBe(0);
    expect(await prisma.securityEvent.count({ where: { type: "two_step_reset_by_admin" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: member.id, type: "auth.two_step_reset" } })).toBe(1);
  });

  it("requires admin two-step before enforcing for everyone", async () => {
    const { companyId, admin } = await seedCompany();
    const blocked = await adminSetTwoStepRequirement(prisma, {
      companyId,
      required: true,
      actorId: admin.id,
      ipAddress: null,
    });
    expect(blocked).toEqual(expect.objectContaining({ error: AUTH_ADMIN_REQUIRE_TWO_STEP }));
    await prisma.localCredential.create({
      data: {
        userId: admin.id,
        passwordHash: await passwords.hashPassword("admin-pass-22"),
        totpEnabledAt: new Date(),
      },
    });
    const ok = await adminSetTwoStepRequirement(prisma, {
      companyId,
      required: true,
      actorId: admin.id,
      ipAddress: null,
    });
    expect(ok).toEqual({ ok: true, required: true });
    const policy = await prisma.companyAuthPolicy.findUniqueOrThrow({ where: { companyId } });
    expect(policy.mfaMode).toBe("enforce");
  });

  describe("a member whose account reaches further than this company", () => {
    const reset = (companyId: string, targetUserId: string, actorId: string) =>
      adminCreatePasswordResetLink(prisma, { companyId, targetUserId, actorId, ipAddress: null });

    it("needs the same role in every other company", async () => {
      const { companyId, owner, admin, member } = await seedCompany();
      const other = await prisma.company.create({ data: { name: "Other", slug: `oth-${Date.now()}` } });
      const join = (userId: string, role: "OWNER" | "ADMIN" | "MEMBER") =>
        prisma.companyMember.upsert({
          where: { companyId_userId: { companyId: other.id, userId } },
          create: { companyId: other.id, userId, role, isActive: true },
          update: { role },
        });

      await join(member.id, "MEMBER");
      expect(await reset(companyId, member.id, admin.id)).toMatchObject({ error: "FORBIDDEN" });
      expect(await reset(companyId, member.id, owner.id)).toMatchObject({ error: "FORBIDDEN" });
      await join(admin.id, "ADMIN");
      expect(await reset(companyId, member.id, admin.id)).toMatchObject({ ok: true });
      await join(member.id, "OWNER");
      expect(await reset(companyId, member.id, admin.id)).toMatchObject({ error: "FORBIDDEN" });
      expect(await prisma.passwordReset.count({ where: { userId: member.id } })).toBe(1);
    });

    it("needs a system administrator for a system administrator", async () => {
      const { companyId, owner, member } = await seedCompany();
      await prisma.user.update({ where: { id: member.id }, data: { isSystemAdmin: true } });
      expect(await reset(companyId, member.id, owner.id)).toMatchObject({ error: "FORBIDDEN" });
      await prisma.user.update({ where: { id: owner.id }, data: { isSystemAdmin: true } });
      expect(await reset(companyId, member.id, owner.id)).toMatchObject({ ok: true });
    });

    it("a stranger and a former member are not found", async () => {
      const { companyId, owner, member } = await seedCompany();
      const stranger = await prisma.user.create({ data: { clerkId: "local_str", email: "str@example.test" } });
      expect(await reset(companyId, stranger.id, owner.id)).toMatchObject({ error: "NOT_FOUND" });
      await prisma.companyMember.updateMany({ where: { userId: member.id }, data: { isActive: false } });
      expect(await reset(companyId, member.id, owner.id)).toMatchObject({ error: "NOT_FOUND" });
    });
  });

  it("the owner of a shared workspace answers only to the owner of the company", async () => {
    const { companyId, owner, admin, member } = await seedCompany();
    const link = (actorId: string) => adminCreatePasswordResetLink(prisma, { companyId, targetUserId: member.id, actorId, ipAddress: null });
    const reset = (actorId: string) => adminResetMemberTwoStep(prisma, { companyId, targetUserId: member.id, actorId, ipAddress: null });
    const workspace = await prisma.workspace.create({ data: { name: "Design", slug: `design-${companyId}`, companyId, isPersonal: true } });
    const { id } = await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: member.id, role: "OWNER", isActive: true } });
    // Everybody owns their personal workspace.
    expect(await link(admin.id)).toMatchObject({ ok: true });

    await prisma.workspace.update({ where: { id: workspace.id }, data: { isPersonal: false } });
    for (const ask of [link, reset]) {
      expect(await ask(admin.id)).toMatchObject({ error: AUTH_ADMIN_CANNOT_ACT_ON_OWNER, message: expect.stringContaining("shared workspace") });
      expect(await ask(owner.id)).toMatchObject({ ok: true });
    }

    await prisma.workspaceMember.update({ where: { id }, data: { isActive: false } });
    expect(await link(admin.id)).toMatchObject({ ok: true });
  });

  it("returns sign-in settings without secrets", async () => {
    const { companyId, admin, member } = await seedCompany();
    await prisma.companyAuthPolicy.create({
      data: { companyId, ssoMode: "off", mfaMode: "enforce" },
    });
    await prisma.localCredential.update({
      where: { userId: member.id },
      data: { totpEnabledAt: new Date() },
    });
    const result = await adminGetCompanySignInSettings(prisma, companyId, admin.id);
    expect("ok" in result && result.ok).toBe(true);
    if (!("ok" in result) || !result.ok) return;
    expect(result.data.twoStepRequired).toBe(true);
    const row = result.data.members.find((m) => m.userId === member.id);
    expect(row).toEqual({ userId: member.id, hasPassword: true, twoStep: true });
    expect(JSON.stringify(result.data)).not.toMatch(/passwordHash|codeHash|totpSecret/i);
  });
});
