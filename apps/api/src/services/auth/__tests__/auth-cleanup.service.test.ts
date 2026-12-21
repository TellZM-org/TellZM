import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { runAuthCleanupSweep } from "../auth-cleanup.service.js";

async function seedUser(): Promise<string> {
  const n = Math.random().toString(36).slice(2, 10);
  const user = await prisma.user.create({
    data: { clerkId: `local_${n}`, email: `cleanup-${n}@example.test`, name: "Cleanup Tester" },
  });
  return user.id;
}

const NOW = new Date("2026-06-15T12:00:00Z");
const MS_DAY = 24 * 60 * 60 * 1000;

describe("auth-cleanup.service", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("removes security events only past LOG_RETENTION_DAYS", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "90");
    await prisma.securityEvent.create({
      data: { type: "setup_completed", createdAt: new Date(NOW.getTime() - 91 * MS_DAY) },
    });
    await prisma.securityEvent.create({
      data: { type: "setup_completed", createdAt: new Date(NOW.getTime() - 89 * MS_DAY) },
    });
    const result = await runAuthCleanupSweep(prisma, { now: NOW, batchSize: 10 });
    expect(result.securityEvents).toBe(1);
    expect(await prisma.securityEvent.count()).toBe(1);
  });

  it("removes ended or expired sessions only past 30 days", async () => {
    const userId = await seedUser();
    await prisma.localSession.create({
      data: {
        userId,
        tokenHash: `old_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() - 31 * MS_DAY),
        endedAt: new Date(NOW.getTime() - 31 * MS_DAY),
        endedReason: "sign_out",
      },
    });
    await prisma.localSession.create({
      data: {
        userId,
        tokenHash: `edge_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() - 29 * MS_DAY),
        endedAt: new Date(NOW.getTime() - 29 * MS_DAY),
        endedReason: "sign_out",
      },
    });
    await prisma.localSession.create({
      data: {
        userId,
        tokenHash: `live_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() + 5 * MS_DAY),
        endedAt: null,
      },
    });
    const result = await runAuthCleanupSweep(prisma, { now: NOW, batchSize: 10 });
    expect(result.sessions).toBe(1);
    expect(await prisma.localSession.count()).toBe(2);
  });

  it("removes used or expired password resets only past 7 days", async () => {
    const userId = await seedUser();
    await prisma.passwordReset.create({
      data: {
        userId,
        tokenHash: `used_old_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() + MS_DAY),
        usedAt: new Date(NOW.getTime() - 8 * MS_DAY),
      },
    });
    await prisma.passwordReset.create({
      data: {
        userId,
        tokenHash: `used_new_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() + MS_DAY),
        usedAt: new Date(NOW.getTime() - 6 * MS_DAY),
      },
    });
    await prisma.passwordReset.create({
      data: {
        userId,
        tokenHash: `open_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() + MS_DAY),
        usedAt: null,
      },
    });
    await prisma.passwordReset.create({
      data: {
        userId,
        tokenHash: `expired_old_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() - 8 * MS_DAY),
        usedAt: null,
      },
    });
    await prisma.passwordReset.create({
      data: {
        userId,
        tokenHash: `expired_new_${Math.random().toString(36).slice(2)}`,
        expiresAt: new Date(NOW.getTime() - 6 * MS_DAY),
        usedAt: null,
      },
    });
    const result = await runAuthCleanupSweep(prisma, { now: NOW, batchSize: 10 });
    expect(result.passwordResets).toBe(2);
    expect(await prisma.passwordReset.count()).toBe(3);
  });

  it("needs more than one batch", async () => {
    const old = new Date(NOW.getTime() - 200 * MS_DAY);
    await prisma.securityEvent.createMany({ data: Array.from({ length: 5 }, () => ({ type: "setup_completed", createdAt: old })) });
    expect(await runAuthCleanupSweep(prisma, { now: NOW, batchSize: 2 })).toMatchObject({ securityEvents: 5 });
  });
});
