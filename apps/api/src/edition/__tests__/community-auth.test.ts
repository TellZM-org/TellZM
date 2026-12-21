import { describe, it, expect, beforeEach, vi } from "vitest";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import { prisma } from "../../__tests__/setup.js";
import { communityAuth } from "../community/auth.js";
import { hashPassword } from "../../services/auth/password.service.js";
import { createSession } from "../../services/auth/session.service.js";
import { issueSessionToken } from "../../services/auth/session-token.js";
import { turnOffTwoStep } from "../../services/auth/two-step-settings.service.js";
import { resetEditionForTests } from "../registry.js";

const SECRET = "test-auth-secret-at-least-32-characters-long";

describe("community auth port", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", SECRET);
    resetEditionForTests();
  });

  it("verifySessionToken checks signature and live session", async () => {
    const n = Math.random().toString(36).slice(2, 8);
    const user = await prisma.user.create({
      data: { clerkId: `local_${n}`, email: `auth-port-${n}@example.test`, name: "P" },
    });
    const pass = await hashPassword("Correct-Horse-Battery-Staple-99");
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: pass },
    });
    const session = await createSession(prisma, {
      userId: user.id,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: null,
    });
    const { token } = issueSessionToken({
      sub: user.clerkId,
      sid: session.sessionId,
      firstFactorAt: new Date(),
      secondFactorAt: null,
    });
    const verified = await communityAuth.verifySessionToken(token);
    expect(verified.sub).toBe(user.clerkId);
    expect(verified.sid).toBe(session.sessionId);
    await prisma.localSession.update({
      where: { id: session.sessionId },
      data: { endedAt: new Date(), endedReason: "sign_out" },
    });
    await expect(communityAuth.verifySessionToken(token)).rejects.toThrow();
  });

  it("deleteIdentity removes credentials, codes, sessions and resets", async () => {
    const n = Math.random().toString(36).slice(2, 8);
    const user = await prisma.user.create({
      data: { clerkId: `local_${n}`, email: `del-${n}@example.test`, name: "P" },
    });
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: await hashPassword("x") },
    });
    await createSession(prisma, {
      userId: user.id,
      secondFactorAt: null,
      userAgent: null,
      ipAddress: null,
    });
    await prisma.recoveryCode.create({
      data: { userId: user.id, codeHash: "abc" },
    });
    await prisma.passwordReset.create({
      data: {
        userId: user.id,
        tokenHash: "hash",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await communityAuth.deleteIdentity(user);
    expect(await prisma.localCredential.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.localSession.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.passwordReset.count({ where: { userId: user.id } })).toBe(0);
  });

  it("provisionUser always refuses", async () => {
    const stubLog = {
      warn() {},
      error() {},
      info() {},
      debug() {},
      trace() {},
      fatal() {},
      child() { return this; },
    } as unknown as FastifyBaseLogger;
    const stubRedis = { get: async () => null } as unknown as Redis;
    expect(await communityAuth.provisionUser("local_x", { prisma, redis: stubRedis, log: stubLog })).toBeNull();
  });

  it("exposes localAccounts true", () => {
    expect(communityAuth.localAccounts).toBe(true);
  });

  it("derives fva from the live session so a token issued before two-step confirmation still passes enforcement", async () => {
    const n = Math.random().toString(36).slice(2, 8);
    const user = await prisma.user.create({
      data: { clerkId: `local_${n}`, email: `fva-${n}@example.test`, name: "P" },
    });
    const pass = await hashPassword("Correct-Horse-Battery-Staple-99");
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: pass, totpEnabledAt: new Date() },
    });
    const secondAt = new Date();
    const session = await createSession(prisma, {
      userId: user.id,
      secondFactorAt: secondAt,
      userAgent: null,
      ipAddress: null,
    });
    const issuedBefore = new Date(secondAt.getTime() - 5_000);
    const { token } = issueSessionToken({
      sub: user.clerkId,
      sid: session.sessionId,
      firstFactorAt: issuedBefore,
      secondFactorAt: null,
    });
    const verified = await communityAuth.verifySessionToken(token);
    expect(verified.fva?.[1]).not.toBe(-1);
  });

  it("reports no second factor as soon as two-step is turned off, also for a token issued before", async () => {
    const n = Math.random().toString(36).slice(2, 8);
    const user = await prisma.user.create({
      data: { clerkId: `local_${n}`, email: `fva-off-${n}@example.test`, name: "P" },
    });
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: await hashPassword("a long password 12"), totpEnabledAt: new Date() },
    });
    const { sessionId } = await createSession(prisma, {
      userId: user.id,
      secondFactorAt: new Date(),
      userAgent: null,
      ipAddress: null,
    });
    const { token } = issueSessionToken({
      sub: user.clerkId,
      sid: sessionId,
      firstFactorAt: new Date(),
      secondFactorAt: new Date(),
    });
    expect((await communityAuth.verifySessionToken(token)).fva?.[1]).not.toBe(-1);
    const person = { userId: user.id, sessionId, email: user.email, ipAddress: "203.0.113.5" };
    const off = await turnOffTwoStep(prisma, null, person, "a long password 12");
    expect(off).toEqual({ data: { enabled: false } });
    expect((await communityAuth.verifySessionToken(token)).fva?.[1]).toBe(-1);
  });
});
