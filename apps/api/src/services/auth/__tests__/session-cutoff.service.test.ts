import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { communityAuth } from "../../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../../edition/registry.js";
import { upsertPolicy } from "../../policy/auth-policy.service.js";
import { createSession } from "../session.service.js";
import {
  isLocalSessionLive,
  sessionRoom,
  sweepStaleLocalSessionSockets,
  __resetSessionSweepLogForTests,
} from "../session-cutoff.service.js";
import { setRealtimeIo } from "../../../lib/realtime-io-slot.js";

describe("session-cutoff.service", () => {
  beforeEach(() => {
    resetEditionForTests();
    setEditionPorts({ auth: communityAuth }, "community");
    __resetSessionSweepLogForTests();
  });

  it("isLocalSessionLive is false after the session ends", async () => {
    const user = await prisma.user.create({
      data: { clerkId: "local_cut", email: "cut@example.test", name: "P" },
    });
    const session = await createSession(prisma, {
      userId: user.id,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: null,
    });
    expect(await isLocalSessionLive(prisma, session.sessionId, user.id)).toBe(true);
    await prisma.localSession.update({
      where: { id: session.sessionId },
      data: { endedAt: new Date(), endedReason: "sign_out" },
    });
    expect(await isLocalSessionLive(prisma, session.sessionId, user.id)).toBe(false);
  });

  it("a company that now requires two-step ends the connections of its members without it, and no others", async () => {
    const company = await prisma.company.create({ data: { name: "C", slug: `two-step-${Date.now()}` } });
    const session = async (name: string, secondFactorAt: Date | null, isMember: boolean): Promise<string> => {
      const user = await prisma.user.create({ data: { clerkId: `local_${name}`, email: `${name}@example.test`, name } });
      if (isMember) await prisma.companyMember.create({ data: { companyId: company.id, userId: user.id, role: "OWNER" } });
      return (await createSession(prisma, { userId: user.id, secondFactorAt, userAgent: null, ipAddress: null })).sessionId;
    };
    await session("with_code", new Date(), true);
    await session("outside", null, false);
    const without = await session("without_code", null, true);
    const rooms = vi.fn((_rooms: string[]) => ({ disconnectSockets: vi.fn() }));
    setRealtimeIo({ in: rooms } as never);
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: "with_code@example.test" } });
    const saved = await upsertPolicy(prisma, company.id, owner.id, { mfaMode: "enforce" });
    setRealtimeIo(null);
    expect(saved).toMatchObject({ data: { mfaMode: "enforce" } });
    expect(rooms.mock.calls).toEqual([[[sessionRoom(without)]]]);
  });

  it("sweep does nothing when the database cannot be reached", async () => {
    const log = { warn: vi.fn() };
    const badPrisma = {
      localSession: {
        findMany: vi.fn().mockRejectedValue(new Error("db down")),
      },
    } as unknown as typeof prisma;
    const disconnectSockets = vi.fn();
    setRealtimeIo({
      sockets: {
        sockets: new Map([
          [
            "s1",
            { data: { authClaims: { sid: "sess-ended" } } },
          ],
        ]),
      },
      in: () => ({ disconnectSockets }),
    } as never);
    await sweepStaleLocalSessionSockets({ prisma: badPrisma, log });
    expect(log.warn).toHaveBeenCalled();
    expect(disconnectSockets).not.toHaveBeenCalled();
    setRealtimeIo(null);
  });
});