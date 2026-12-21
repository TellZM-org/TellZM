import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import {
  createSession,
  findLiveSession,
  isSessionLive,
  touchSession,
  endSession,
  endOtherSessions,
  endAllSessions,
  listSessions,
} from "../session.service.js";

async function seedUser(): Promise<string> {
  const n = Math.random().toString(36).slice(2, 10);
  const user = await prisma.user.create({
    data: { clerkId: `local_${n}`, email: `sess-${n}@example.test`, name: "Session Tester" },
  });
  return user.id;
}

describe("session.service", () => {
  it("creates, finds and ends a live session", async () => {
    const userId = await seedUser();
    const { sessionId, token } = await createSession(prisma, {
      userId,
      secondFactorAt: null,
      userAgent: "vitest",
      ipAddress: "198.51.100.10",
    });
    const live = await findLiveSession(prisma, token);
    expect(live).toMatchObject({ sessionId, userId, secondFactorAt: null });
    expect(await isSessionLive(prisma, sessionId, userId)).toBe(true);
    expect(await endSession(prisma, { sessionId, userId, reason: "sign_out" })).toBe(sessionId);
    expect(await findLiveSession(prisma, token)).toBeNull();
  });

  it("extends expiry at most once per five minutes and caps at ninety days", async () => {
    const userId = await seedUser();
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const { sessionId, token } = await createSession(prisma, {
      userId,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: null,
    });
    await prisma.localSession.update({
      where: { id: sessionId },
      data: {
        createdAt,
        lastSeenAt: createdAt,
        expiresAt: new Date("2026-01-15T00:00:00Z"),
      },
    });
    const t1 = new Date("2026-01-02T00:00:00Z");
    await touchSession(prisma, sessionId, t1);
    const after1 = await prisma.localSession.findUnique({ where: { id: sessionId } });
    expect(after1?.lastSeenAt.toISOString()).toBe(t1.toISOString());
    await touchSession(prisma, sessionId, new Date(t1.getTime() + 60_000));
    const after2 = await prisma.localSession.findUnique({ where: { id: sessionId } });
    expect(after2?.lastSeenAt.toISOString()).toBe(t1.toISOString());
    await prisma.localSession.update({
      where: { id: sessionId },
      data: { lastSeenAt: new Date("2026-03-01T00:00:00Z"), expiresAt: new Date("2026-03-15T00:00:00Z") },
    });
    const nearCap = new Date("2026-03-10T00:00:00Z");
    await touchSession(prisma, sessionId, nearCap);
    const capped = await prisma.localSession.findUnique({ where: { id: sessionId } });
    expect(capped?.expiresAt.toISOString()).toBe(new Date("2026-04-01T00:00:00Z").toISOString());
    expect(await findLiveSession(prisma, token, nearCap)).not.toBeNull();
  });

  it("ends other sessions and lists without token hashes", async () => {
    const userId = await seedUser();
    const a = await createSession(prisma, {
      userId,
      secondFactorAt: null,
      userAgent: "a",
      ipAddress: null,
    });
    const b = await createSession(prisma, {
      userId,
      secondFactorAt: null,
      userAgent: "b",
      ipAddress: null,
    });
    const ended = await endOtherSessions(prisma, userId, a.sessionId, "password_change");
    expect(ended).toEqual([b.sessionId]);
    const list = await listSessions(prisma, userId, a.sessionId);
    expect(list.every((row) => !("tokenHash" in row))).toBe(true);
    expect(list.find((r) => r.id === a.sessionId)?.current).toBe(true);
    expect(list.map((r) => r.id)).toEqual([a.sessionId]);
    const other = await prisma.localSession.findUniqueOrThrow({ where: { id: b.sessionId } });
    expect(other.endedReason).toBe("password_change");
  });

  it("endAllSessions ends every session", async () => {
    const userId = await seedUser();
    await createSession(prisma, {
      userId,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: null,
    });
    const ended = await endAllSessions(prisma, userId, "removal");
    expect(ended).toHaveLength(1);
  });

  it("treats deleted users as not live", async () => {
    const userId = await seedUser();
    const { token } = await createSession(prisma, {
      userId,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: null,
    });
    await prisma.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    expect(await findLiveSession(prisma, token)).toBeNull();
  });
});
