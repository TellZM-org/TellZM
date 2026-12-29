import { describe, it, expect, vi, beforeEach } from "vitest";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import type { PrismaClient } from "@prisma/client";
import { PLAN_LIMIT_EXCEEDED, SEAT_CHARGE_CONFIRMATION_REQUIRED } from "@axon/shared-types";
import * as workspaceService from "../workspace.service.js";

const scheduleSeatSync = vi.fn();
const countSeatCapAdds = vi.fn();

const assertCanCreate = vi.fn();

// Who may invite and bring back whom is tested in role-limits.test.ts.
vi.mock("../role-limits.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../role-limits.js")>()),
  refuseStrongerPerson: async () => null,
}));

vi.mock("../administrators.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../administrators.js")>()),
  refuseWithoutRight: async () => null,
}));

vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return {
    ...actual,
    assertCanCreate: (...args: unknown[]) => assertCanCreate(...args),
    scheduleSeatSync: (...args: unknown[]) => scheduleSeatSync(...args),
    countSeatCapAdds: (...args: unknown[]) => countSeatCapAdds(...args),
  };
});

describe.skipIf(!HAS_CLOUD_TREE)("workspace.service seat enforcement", () => {
  const companyId = "co_1";
  const workspaceId = "ws_1";
  const actorId = "user_actor";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env["BILLING_ENFORCEMENT"] = "enforce";
    countSeatCapAdds.mockResolvedValue(1);
    scheduleSeatSync.mockResolvedValue(undefined);
  });

  function mockPrismaForInvite(): PrismaClient {
    const prisma = {
      workspace: {
        findUnique: vi.fn().mockResolvedValue({ isPersonal: false, companyId }),
      },
      // T088 seat charge gate reads the live subscription and recounts the
      // company's seat map; no subscription and no seat holders in these
      // fixtures → no confirmation required, behaviour unchanged.
      subscription: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      company: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: companyId, effectivePlanKey: "FREE", effectivePlanSource: "FREE", billingState: "OK" }),
      },
      billingPlan: {
        findUnique: vi.fn().mockResolvedValue({ key: "FREE", guestAllowancePerSeat: 2, limits: {} }),
      },
      companyMember: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({
          id: "user_new",
          email: "new@example.com",
          clerkId: "placeholder_new@example.com",
          deletedAt: null,
        }),
      },
      permissionAuditLog: { create: vi.fn() },
      workspaceMember: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({
          id: "wm_1",
          workspaceId,
          userId: "user_new",
          role: "MEMBER",
          user: { id: "user_new", name: null, email: "new@example.com", avatarUrl: null },
        }),
      },
      workspaceRole: {
        findUnique: vi.fn().mockResolvedValue({ id: "role_1" }),
      },
    } as unknown as PrismaClient;
    // The invite serialises its gate re-check + create in an interactive
    // transaction; on the mock, run the callback against the same stubs.
    (prisma as unknown as { $transaction: unknown }).$transaction = vi.fn(
      async (cb: (tx: PrismaClient) => Promise<unknown>) => cb(prisma),
    );
    (prisma as unknown as { $queryRaw: unknown }).$queryRaw = vi.fn(async () => []);
    return prisma;
  }

  it("inviteWorkspaceMember blocks before create when enforce mode exceeds cap", async () => {
    assertCanCreate.mockResolvedValue({
      ok: false,
      error: {
        error: PLAN_LIMIT_EXCEEDED,
        message: "Seat limit",
        details: { resource: "seat", current: 5, limit: 5, planKey: "FREE", companyId, upgradeUrl: "/" },
      },
    });
    const prisma = mockPrismaForInvite();

    const result = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "new@example.com", role: "MEMBER" },
      actorId,
    );

    expect(assertCanCreate).toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.workspaceMember.create).not.toHaveBeenCalled();
    expect(scheduleSeatSync).not.toHaveBeenCalled();
    expect(result).toMatchObject({ error: PLAN_LIMIT_EXCEEDED });
  });

  it("inviteWorkspaceMember creates member and schedules seat sync on success", async () => {
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = mockPrismaForInvite();

    const result = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "new@example.com", role: "MEMBER" },
      actorId,
    );

    expect(prisma.user.create).toHaveBeenCalled();
    expect(prisma.workspaceMember.create).toHaveBeenCalled();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
    expect("data" in result).toBe(true);
  });

  it("inviteWorkspaceMember proceeds in report mode when gate would block", async () => {
    process.env["BILLING_ENFORCEMENT"] = "report";
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = mockPrismaForInvite();

    const result = await workspaceService.inviteWorkspaceMember(
      prisma,
      workspaceId,
      { email: "new@example.com", role: "MEMBER" },
      actorId,
    );

    expect(prisma.workspaceMember.create).toHaveBeenCalled();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
    expect("data" in result).toBe(true);
  });

  // ─── T229 — reactivating a member is a seat add too ─────────────────

  const memberId = "wm_reactivate";

  function mockPrismaForReactivate(opts: { liveSubscription?: { unitAmount: number; currency: string; interval: string }; companyIdValue?: string | null } = {}): PrismaClient {
    const prisma = {
      workspace: {
        findUnique: vi.fn().mockResolvedValue({ isPersonal: false, companyId: opts.companyIdValue === undefined ? companyId : opts.companyIdValue }),
      },
      subscription: {
        findFirst: vi.fn().mockResolvedValue(opts.liveSubscription ?? null),
      },
      company: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: companyId, effectivePlanKey: "FREE", effectivePlanSource: "FREE", billingState: "OK" }),
      },
      billingPlan: {
        findUnique: vi.fn().mockResolvedValue({ key: "FREE", guestAllowancePerSeat: 2, limits: {} }),
      },
      companyMember: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      user: {
        findUnique: vi.fn().mockImplementation(({ where }: { where: { id: string } }) => {
          if (where.id === "user_deactivated") {
            return Promise.resolve({ id: where.id, clerkId: "clerk_deactivated", deletedAt: null });
          }
          return Promise.resolve(null);
        }),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      permissionAuditLog: { create: vi.fn() },
      workspaceMember: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue({
          id: memberId,
          isActive: false,
          userId: "user_deactivated",
          deactivatedAt: new Date(),
          inviteTokenHash: null,
          user: { clerkId: "clerk_deactivated" },
        }),
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({ id: memberId }),
      },
      workspaceRole: {
        findUnique: vi.fn().mockResolvedValue({ id: "role_1" }),
      },
    } as unknown as PrismaClient;
    (prisma as unknown as { $transaction: unknown }).$transaction = vi.fn(
      async (cb: (tx: PrismaClient) => Promise<unknown>) => cb(prisma),
    );
    (prisma as unknown as { $queryRaw: unknown }).$queryRaw = vi.fn(async () => []);
    return prisma;
  }

  it("reactivateWorkspaceMember refuses with SEAT_CHARGE_CONFIRMATION_REQUIRED on a subscribed company", async () => {
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = mockPrismaForReactivate({
      liveSubscription: { unitAmount: 5000, currency: "usd", interval: "MONTH" },
    });

    const result = await workspaceService.reactivateWorkspaceMember(
      prisma,
      workspaceId,
      memberId,
      actorId,
    );

    expect(prisma.workspaceMember.update).not.toHaveBeenCalled();
    expect(scheduleSeatSync).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      error: SEAT_CHARGE_CONFIRMATION_REQUIRED,
      details: { seatsAdded: 1, unitAmount: 5000, currency: "usd", interval: "MONTH" },
    });
  });

  it("reactivateWorkspaceMember proceeds with confirmSeatCharge: true under the company-row lock", async () => {
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = mockPrismaForReactivate({
      liveSubscription: { unitAmount: 5000, currency: "usd", interval: "MONTH" },
    });

    const result = await workspaceService.reactivateWorkspaceMember(
      prisma,
      workspaceId,
      memberId,
      actorId,
      true,
    );

    expect((prisma as unknown as { $queryRaw: ReturnType<typeof vi.fn> }).$queryRaw).toHaveBeenCalled();
    expect(prisma.workspaceMember.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: memberId },
        data: { isActive: true, deactivatedAt: null },
      }),
    );
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
    expect("data" in result).toBe(true);
  });

  it("reactivateWorkspaceMember skips charge confirmation and lock when the workspace has no company", async () => {
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = mockPrismaForReactivate({
      liveSubscription: { unitAmount: 5000, currency: "usd", interval: "MONTH" },
      companyIdValue: null,
    });

    const result = await workspaceService.reactivateWorkspaceMember(
      prisma,
      workspaceId,
      memberId,
      actorId,
    );

    expect(prisma.subscription.findFirst).not.toHaveBeenCalled();
    expect((prisma as unknown as { $queryRaw: ReturnType<typeof vi.fn> }).$queryRaw).not.toHaveBeenCalled();
    expect(prisma.workspaceMember.update).toHaveBeenCalled();
    expect("data" in result).toBe(true);
  });
});
