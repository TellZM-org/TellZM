import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import * as workspaceService from "../workspace.service.js";
import * as passwords from "../auth/password.service.js";
import {
  acceptInviteWithPassword,
  hashInviteToken,
} from "../invite.service.js";
import { INVITE_ACCOUNT_EXISTS, INVITE_SIGNED_IN_AS_OTHER, INVITE_USED } from "@axon/shared-types";
import { createSession } from "../auth/session.service.js";

const scheduleSeatSync = vi.fn();
vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return {
    ...actual,
    scheduleSeatSync: (...args: unknown[]) => scheduleSeatSync(...(args as [string])),
  };
});

vi.mock("../workflow/member-events.js", () => ({
  publishMemberJoined: vi.fn().mockResolvedValue(undefined),
}));

const PASSWORD = "helix-table-44";
const NAME = "New Member";

beforeEach(async () => {
  await resetDb();
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
  scheduleSeatSync.mockResolvedValue(undefined);
});

async function seedOwner() {
  const owner = await prisma.user.create({
    data: { clerkId: `owner_${Date.now()}`, email: `owner-${Date.now()}@example.test`, name: "Owner" },
  });
  const company = await prisma.company.create({
    data: {
      name: "Co",
      slug: `co-${Math.random().toString(36).slice(2, 8)}`,
      effectivePlanKey: "FREE",
      effectivePlanSource: "FREE",
      billingState: "OK",
    },
  });
  await prisma.companyMember.create({
    data: { companyId: company.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Ws", slug: `ws-${Math.random().toString(36).slice(2, 8)}`, companyId: company.id },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: owner.id, role: "OWNER", isActive: true },
  });
  return { owner, companyId: company.id, workspaceId: workspace.id };
}

describe("acceptInviteWithPassword", () => {
  it("activates one workspace invite, creates credential and session", async () => {
    const { workspaceId, owner } = await seedOwner();
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "joiner@example.test", role: "MEMBER" },
      owner.id,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const { token, member } = invited.data;

    const result = await acceptInviteWithPassword(prisma, null, {
      token,
      name: NAME,
      password: PASSWORD,
      sessionCookie: null,
      ipAddress: "198.51.100.1",
      userAgent: "vitest",
    });
    expect(result).toMatchObject({ ok: true, inviteType: "workspace" });
    if (!("ok" in result) || !result.ok) throw new Error("expected success");

    const user = await prisma.user.findUniqueOrThrow({ where: { id: member.userId } });
    expect(user.clerkId.startsWith("local_")).toBe(true);
    expect(user.name).toBe(NAME);
    const cred = await prisma.localCredential.findUnique({ where: { userId: user.id } });
    expect(cred).not.toBeNull();
    const wm = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId, userId: user.id } },
    });
    expect(wm.invitedAt).toBeNull();
    expect(wm.isActive).toBe(true);
    expect(result.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("refuses when the invitee already has an account without changing their password", async () => {
    const { workspaceId, owner } = await seedOwner();
    const existing = await prisma.user.create({
      data: { clerkId: `local_exist_${Date.now()}`, email: "existing@example.test", name: "Exist" },
    });
    const hash = await passwords.hashPassword("their-secret-88");
    await prisma.localCredential.create({ data: { userId: existing.id, passwordHash: hash } });
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: existing.email, role: "MEMBER" },
      owner.id,
    );
    if (!("data" in invited)) throw new Error("invite failed");

    const beforeSessions = await prisma.localSession.count({ where: { userId: existing.id } });
    const result = await acceptInviteWithPassword(prisma, null, {
      token: invited.data.token,
      name: "Hacker",
      password: "new-password-99",
      sessionCookie: null,
      ipAddress: "198.51.100.2",
      userAgent: null,
    });
    expect(result).toEqual(
      expect.objectContaining({ error: INVITE_ACCOUNT_EXISTS }),
    );
    const cred = await prisma.localCredential.findUniqueOrThrow({ where: { userId: existing.id } });
    expect(cred.passwordHash).toBe(hash);
    expect(await prisma.localSession.count({ where: { userId: existing.id } })).toBe(beforeSessions);
  });

  it("refuses when another person is already signed in", async () => {
    const { workspaceId, owner } = await seedOwner();
    const other = await prisma.user.create({
      data: { clerkId: `local_other_${Date.now()}`, email: "other@example.test", name: "Other" },
    });
  await prisma.localCredential.create({
      data: { userId: other.id, passwordHash: await passwords.hashPassword(PASSWORD) },
    });
    const { token: sessionCookie } = await createSession(prisma, {
      userId: other.id,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: "10.0.0.1",
    });

    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "place@example.test", role: "MEMBER" },
      owner.id,
    );
    if (!("data" in invited)) throw new Error("invite failed");

    const result = await acceptInviteWithPassword(prisma, null, {
      token: invited.data.token,
      name: NAME,
      password: PASSWORD,
      sessionCookie,
      ipAddress: "198.51.100.3",
      userAgent: null,
    });
    expect(result).toEqual(expect.objectContaining({ error: INVITE_SIGNED_IN_AS_OTHER }));
  });

  it("does not activate other pending memberships on the same placeholder", async () => {
    const { workspaceId, owner, companyId } = await seedOwner();
    const ws2 = await prisma.workspace.create({
      data: { name: "Ws2", slug: `ws2-${Math.random().toString(36).slice(2, 8)}`, companyId },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: ws2.id, userId: owner.id, role: "OWNER" } });
    const email = "multi@example.test";
    const first = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email, role: "MEMBER" },
      owner.id,
    );
    const second = await workspaceService.inviteWorkspaceMember(
      prisma,
      ws2.id,
      { email, role: "MEMBER" },
      owner.id,
    );
    if (!("data" in first) || !("data" in second)) throw new Error("invite failed");
    expect(first.data.member.userId).toBe(second.data.member.userId);

    const result = await acceptInviteWithPassword(prisma, null, {
      token: first.data.token,
      name: NAME,
      password: PASSWORD,
      sessionCookie: null,
      ipAddress: "198.51.100.4",
      userAgent: null,
    });
    expect(result).toMatchObject({ ok: true });

    const otherRow = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: ws2.id, userId: first.data.member.userId } },
    });
    expect(otherRow.invitedAt).not.toBeNull();
    expect(otherRow.isActive).toBe(false);
    expect(otherRow.inviteTokenHash).toBe(hashInviteToken(second.data.token));
  });

  it("two simultaneous accepts: one succeeds and one is refused", async () => {
    const { workspaceId, owner } = await seedOwner();
    const invited = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "race@example.test", role: "MEMBER" },
      owner.id,
    );
    if (!("data" in invited)) throw new Error("invite failed");
    const input = {
      token: invited.data.token,
      name: NAME,
      password: PASSWORD,
      sessionCookie: null,
      ipAddress: "198.51.100.5",
      userAgent: null,
    };
    const [a, b] = await Promise.all([
      acceptInviteWithPassword(prisma, null, input),
      acceptInviteWithPassword(prisma, null, input),
    ]);
    const outcomes = [a, b];
    expect(outcomes.filter((o) => "ok" in o && o.ok).length).toBe(1);
    // How far the winner had come when the other one looked decides which refusal it is.
    const refusals = outcomes.flatMap((o) => ("error" in o ? [o.error] : []));
    expect(refusals).toHaveLength(1);
    expect([INVITE_USED, INVITE_ACCOUNT_EXISTS, "NOT_FOUND"]).toContain(refusals[0]);
    const { userId } = invited.data.member;
    expect(await prisma.localCredential.count({ where: { userId } })).toBe(1);
    expect(await prisma.localSession.count({ where: { userId } })).toBe(1);
  });

  async function invite(to: string, email: string, ownerId: string) {
    const invited = await workspaceService.inviteWorkspaceMember(prisma, to, { email, role: "MEMBER" }, ownerId);
    if (!("data" in invited)) throw new Error("invite failed");
    return invited.data;
  }
  const accept = (token: string, password = PASSWORD) =>
    acceptInviteWithPassword(prisma, null, {
      token,
      name: NAME,
      password,
      sessionCookie: null,
      ipAddress: "198.51.100.6",
      userAgent: null,
    });

  it("two links of one person at the same moment: one makes the account, the other stays open", async () => {
    const { workspaceId, owner, companyId } = await seedOwner();
    for (let round = 0; round < 5; round += 1) {
      const ws2 = await prisma.workspace.create({ data: { name: "B", slug: `two-${round}-${Date.now()}`, companyId } });
      await prisma.workspaceMember.create({ data: { workspaceId: ws2.id, userId: owner.id, role: "OWNER" } });
      const email = `two-${round}@example.test`;
      const first = await invite(workspaceId, email, owner.id);
      const second = await invite(ws2.id, email, owner.id);
      const results = await Promise.all([accept(first.token), accept(second.token)]);
      const won = results.findIndex((r) => "ok" in r);
      expect(results[1 - won]).toMatchObject({ error: INVITE_ACCOUNT_EXISTS });
      const rows = await prisma.workspaceMember.findMany({ where: { userId: first.member.userId } });
      expect(rows.filter((r) => r.isActive)).toHaveLength(1);
      expect(rows.filter((r) => r.inviteTokenHash !== null)).toHaveLength(1);
      expect(await prisma.localSession.count({ where: { userId: first.member.userId } })).toBe(1);
    }
  });

  it("switches off a membership without a link, such as one copied with a duplicated workspace", async () => {
    const { workspaceId, owner, companyId } = await seedOwner();
    const { token, member } = await invite(workspaceId, "copied@example.test", owner.id);
    const copy = await prisma.workspace.create({ data: { name: "Copy", slug: `copy-${Date.now()}`, companyId } });
    await prisma.workspaceMember.create({ data: { workspaceId: copy.id, userId: member.userId, isActive: true } });
    expect(await accept(token)).toMatchObject({ ok: true });
    const active = await prisma.workspaceMember.findMany({ where: { userId: member.userId, isActive: true } });
    expect(active.map((r) => r.workspaceId)).toEqual([workspaceId]);
  });

  it("a refused password does not use the link up", async () => {
    const { workspaceId, owner } = await seedOwner();
    const { token } = await invite(workspaceId, "weak@example.test", owner.id);
    expect(await accept(token, "short")).toMatchObject({ error: "AUTH_PASSWORD_REJECTED" });
    expect(await accept(token)).toMatchObject({ ok: true });
  });

  it("refuses an expired, a deactivated, a withdrawn and an unknown link", async () => {
    const { workspaceId, owner } = await seedOwner();
    const expired = await invite(workspaceId, "late@example.test", owner.id);
    const off = await invite(workspaceId, "off@example.test", owner.id);
    const gone = await invite(workspaceId, "gone@example.test", owner.id);
    const row = (userId: string) => ({ workspaceId_userId: { workspaceId, userId } });
    await prisma.workspaceMember.update({
      where: row(expired.member.userId),
      data: { inviteExpiresAt: new Date(Date.now() - 1000) },
    });
    await prisma.workspaceMember.update({ where: row(off.member.userId), data: { deactivatedAt: new Date() } });
    await prisma.workspaceMember.delete({ where: row(gone.member.userId) });

    expect(await accept(expired.token)).toMatchObject({ error: "INVITE_EXPIRED" });
    expect(await accept(off.token)).toMatchObject({ error: INVITE_USED });
    expect(await accept(gone.token)).toMatchObject({ error: "NOT_FOUND" });
    expect(await accept("x".repeat(43))).toMatchObject({ error: "NOT_FOUND" });
    expect(await prisma.localCredential.count()).toBe(0);
  });

  it("a database error is an error, not a used link", async () => {
    const { workspaceId, owner } = await seedOwner();
    const { token } = await invite(workspaceId, "db@example.test", owner.id);
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("connection lost"));
    await expect(accept(token)).rejects.toThrow("connection lost");
    expect(await accept(token)).toMatchObject({ ok: true });
  });
});
