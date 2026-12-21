import { describe, it, expect, vi, beforeEach } from "vitest";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import type { PrismaClient } from "@prisma/client";
import { PLAN_LIMIT_EXCEEDED, SEAT_CHARGE_CONFIRMATION_REQUIRED } from "@axon/shared-types";
import * as members from "../company-member.service.js";

const scheduleSeatSync = vi.fn();
const countSeatCapAdds = vi.fn();

const assertCanCreate = vi.fn();

vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return {
    ...actual,
    assertCanCreate: (...args: unknown[]) => assertCanCreate(...args),
    scheduleSeatSync: (...args: unknown[]) => scheduleSeatSync(...args),
    countSeatCapAdds: (...args: unknown[]) => countSeatCapAdds(...args),
  };
});

describe.skipIf(!HAS_CLOUD_TREE)("company-member.service seat enforcement", () => {
  const companyId = "co_1";
  const actorId = "user_owner";
  const targetUserId = "user_target";

  beforeEach(() => {
    vi.clearAllMocks();
    countSeatCapAdds.mockResolvedValue(1);
    scheduleSeatSync.mockResolvedValue(undefined);
  });

  /** Stubs for the addMember (invite) path up to the seat gates. The
   *  charge-confirmation gate runs its REAL seat recount, so the plan-read
   *  stubs mirror workspace.service.seat-enforcement.test.ts. */
  function basePrisma(opts: { liveSubscription?: { unitAmount: number; currency: string; interval: string } } = {}): PrismaClient {
    const stub = {
      company: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: companyId, effectivePlanKey: "FREE", effectivePlanSource: "FREE", billingState: "OK" }),
      },
      billingPlan: {
        findUnique: vi.fn().mockResolvedValue({ key: "FREE", guestAllowancePerSeat: 2, limits: {} }),
      },
      companyMember: {
        findUnique: vi.fn().mockImplementation(({ where }: { where: { companyId_userId: { userId: string } } }) => {
          if (where.companyId_userId.userId === actorId) {
            return Promise.resolve({ role: "OWNER", isActive: true });
          }
          return Promise.resolve(null);
        }),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({
          id: "cm_1",
          companyId,
          userId: targetUserId,
          role: "MEMBER",
          isActive: false,
          joinedAt: new Date(),
          inviteTokenHash: "hash",
          inviteExpiresAt: new Date(),
        }),
        update: vi.fn(),
      },
      workspaceMember: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      user: {
        findUnique: vi.fn().mockImplementation(({ where }: { where: { id: string } }) => {
          if (where.id === actorId || where.id === targetUserId) {
            return Promise.resolve({
              id: where.id,
              name: null,
              email: `${where.id}@example.com`,
              clerkId: `clerk_${where.id}`,
              deletedAt: null,
            });
          }
          return Promise.resolve(null);
        }),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(),
      },
      subscription: {
        findFirst: vi.fn().mockResolvedValue(opts.liveSubscription ?? null),
      },
      $transaction: vi.fn(async (cb: (tx: PrismaClient) => Promise<unknown>) => cb(stub as PrismaClient)),
      $queryRaw: vi.fn(async () => []),
    } as unknown as PrismaClient;
    prismaRef = stub as PrismaClient;
    return stub as PrismaClient;
  }

  let prismaRef: PrismaClient;

  it("addMember returns PLAN_LIMIT_EXCEEDED before create in enforce mode", async () => {
    assertCanCreate.mockResolvedValue({
      ok: false,
      error: {
        error: PLAN_LIMIT_EXCEEDED,
        message: "Seat limit",
        details: { resource: "seat", current: 5, limit: 5, planKey: "FREE", companyId, upgradeUrl: "/" },
      },
    });
    const prisma = basePrisma();

    const result = await members.addMember(
      prisma,
      companyId,
      { userId: targetUserId, role: "MEMBER" },
      actorId,
    );

    expect(prisma.companyMember.create).not.toHaveBeenCalled();
    expect(scheduleSeatSync).not.toHaveBeenCalled();
    expect(result).toMatchObject({ error: PLAN_LIMIT_EXCEEDED });
  });

  function invitePrismaNewEmail(): PrismaClient {
    return {
      company: {
        findFirst: vi.fn().mockResolvedValue({ id: companyId }),
      },
      companyMember: {
        findUnique: vi.fn().mockImplementation(({ where }: { where: { companyId_userId: { userId: string } } }) => {
          if (where.companyId_userId.userId === actorId) {
            return Promise.resolve({ role: "OWNER", isActive: true });
          }
          return Promise.resolve(null);
        }),
        create: vi.fn(),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
      },
      subscription: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaClient;
  }

  it("inviteMember does not create user or membership when seat gate blocks a new email", async () => {
    assertCanCreate.mockResolvedValue({
      ok: false,
      error: {
        error: PLAN_LIMIT_EXCEEDED,
        message: "Seat limit",
        details: { resource: "seat", current: 5, limit: 5, planKey: "FREE", companyId, upgradeUrl: "/" },
      },
    });
    const prisma = invitePrismaNewEmail();

    const result = await members.inviteMember(
      prisma,
      companyId,
      { email: "new@example.com", role: "MEMBER" },
      actorId,
    );

    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.companyMember.create).not.toHaveBeenCalled();
    expect(scheduleSeatSync).not.toHaveBeenCalled();
    expect(result).toMatchObject({ error: PLAN_LIMIT_EXCEEDED });
  });

  it("addMember creates a pending invite and schedules seat sync on success (T238)", async () => {
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = basePrisma();

    const result = await members.addMember(
      prisma,
      companyId,
      { userId: targetUserId, role: "MEMBER" },
      actorId,
    );

    expect(prisma.companyMember.create).toHaveBeenCalled();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
    if (!("data" in result)) throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(result.data.pending).toBe(true);
    expect(typeof result.data.token).toBe("string");
  });

  it("addMember refuses with SEAT_CHARGE_CONFIRMATION_REQUIRED on a subscribed company (T229)", async () => {
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = basePrisma({
      liveSubscription: { unitAmount: 5000, currency: "usd", interval: "MONTH" },
    });

    const result = await members.addMember(
      prisma,
      companyId,
      { userId: targetUserId, role: "MEMBER" },
      actorId,
    );

    expect(prisma.companyMember.create).not.toHaveBeenCalled();
    expect(scheduleSeatSync).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      error: SEAT_CHARGE_CONFIRMATION_REQUIRED,
      details: { seatsAdded: 1, unitAmount: 5000, currency: "usd", interval: "MONTH" },
    });
  });

  it("addMember proceeds with confirmSeatCharge: true under the company-row lock (T229)", async () => {
    assertCanCreate.mockResolvedValue({ ok: true });
    const prisma = basePrisma({
      liveSubscription: { unitAmount: 5000, currency: "usd", interval: "MONTH" },
    });

    const result = await members.addMember(
      prisma,
      companyId,
      { userId: targetUserId, role: "MEMBER", confirmSeatCharge: true },
      actorId,
    );

    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.companyMember.create).toHaveBeenCalled();
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
    expect("data" in result).toBe(true);
  });
});
