import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { Redis } from "ioredis";
import { prisma } from "../../../__tests__/setup.js";
import { recordViolation } from "../violation.service.js";

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");
let companyId: string, userId: string;

beforeEach(async () => {
  const keys = await redis.keys("policy:violation:*");
  if (keys.length > 0) await redis.del(...keys);
  await prisma.authPolicyViolation.deleteMany({});
  await prisma.companyMember.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.company.deleteMany({});
  const c = await prisma.company.create({ data: { name: "V", slug: "v-co" } });
  companyId = c.id;
  const u = await prisma.user.create({
    data: { clerkId: "user_v_1", email: "v@example.com", name: "V" },
  });
  userId = u.id;
});

afterAll(async () => { await redis.quit(); });

describe("recordViolation", () => {
  it("writes a row the first time", async () => {
    const wrote = await recordViolation(prisma, redis, {
      companyId, userId, control: "mfa", mode: "warn",
    });
    expect(wrote).toBe(true);
    expect(await prisma.authPolicyViolation.count()).toBe(1);
  });

  it("dedupes a repeat within the hour", async () => {
    const args = { companyId, userId, control: "mfa" as const, mode: "warn" };
    await recordViolation(prisma, redis, args);
    const second = await recordViolation(prisma, redis, args);
    expect(second).toBe(false);
    expect(await prisma.authPolicyViolation.count()).toBe(1);
  });

  it("records sso and mfa separately", async () => {
    await recordViolation(prisma, redis, { companyId, userId, control: "mfa", mode: "warn" });
    await recordViolation(prisma, redis, { companyId, userId, control: "sso", mode: "warn" });
    expect(await prisma.authPolicyViolation.count()).toBe(2);
  });

  it("stores the row even with no company context", async () => {
    const wrote = await recordViolation(prisma, redis, {
      companyId: null, userId, control: "mfa", mode: "enforce",
    });
    expect(wrote).toBe(true);
    const row = await prisma.authPolicyViolation.findFirst();
    expect(row?.companyId).toBe("");
  });

  it("never throws when Redis is unusable — telemetry must not break requests", async () => {
    const broken = new Redis({ port: 1, lazyConnect: true, retryStrategy: () => null });
    await expect(
      recordViolation(prisma, broken, { companyId, userId, control: "mfa", mode: "warn" }),
    ).resolves.not.toThrow();
    broken.disconnect();
  });

  it("does not let a violation in one company suppress another company's", async () => {
    const other = await prisma.company.create({ data: { name: "V2", slug: "v-co-2" } });
    await recordViolation(prisma, redis, { companyId, userId, control: "mfa", mode: "warn" });
    const second = await recordViolation(prisma, redis, {
      companyId: other.id, userId, control: "mfa", mode: "warn",
    });
    expect(second).toBe(true);
    expect(await prisma.authPolicyViolation.count()).toBe(2);
  });
});
