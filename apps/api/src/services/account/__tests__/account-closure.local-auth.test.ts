import { describe, it, expect, beforeEach, vi } from "vitest";
import { Redis } from "ioredis";
import { prisma } from "../../../__tests__/setup.js";
import { closeAccount } from "../account-closure.service.js";
import { communityAuth } from "../../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../../edition/registry.js";
import * as passwords from "../../auth/password.service.js";
import { createSession } from "../../auth/session.service.js";
import { issueSessionToken } from "../../auth/session-token.js";

const SECRET = "test-auth-secret-at-least-32-characters-long";

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  resetEditionForTests();
  setEditionPorts({ auth: communityAuth }, "community");
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
});

describe("closeAccount with built-in sign-in", () => {
  it("removes credentials, sessions and reset links and invalidates the user cache", async () => {
    const redis = new Redis(process.env["REDIS_URL"]!);
    const email = `close-local-${Date.now()}@example.test`;
    const user = await prisma.user.create({
      data: { clerkId: `local_${Date.now()}`, email, name: "U" },
    });
    await prisma.localCredential.create({
      data: { userId: user.id, passwordHash: await passwords.hashPassword("long-password-here-12") },
    });
    await prisma.recoveryCode.create({ data: { userId: user.id, codeHash: "abc" } });
    await prisma.passwordReset.create({
      data: {
        userId: user.id,
        tokenHash: "hash",
        expiresAt: new Date(Date.now() + 3600_000),
      },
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
    await redis.set(`user:${user.clerkId}`, JSON.stringify({ id: user.id }), "EX", 300);

    const r = await closeAccount(prisma, user.id, { confirmEmail: email }, { redis });
    expect("data" in r && r.data.anonymised).toBe(true);
    expect(await prisma.localCredential.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.localSession.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.passwordReset.count({ where: { userId: user.id } })).toBe(0);
    expect(await redis.get(`user:${user.clerkId}`)).toBeNull();
    await expect(communityAuth.verifySessionToken(token)).rejects.toThrow();

    await redis.quit();
  });
});
