import { afterAll, describe, it, expect, beforeEach } from "vitest";
import { Redis } from "ioredis";
import {
  registerAttempt,
  clearAttempts,
  normalizeAttemptLimitAddress,
  clearAccountAttempts,
  __resetAttemptLimitMemoryForTests,
} from "../attempt-limit.service.js";

const redis = new Redis(process.env["REDIS_URL"]!, { maxRetriesPerRequest: null });
afterAll(() => redis.disconnect());

async function clearKeys(client: Redis): Promise<void> {
  const keys = await client.keys("auth:attempt:*");
  if (keys.length > 0) await client.del(...keys);
}

describe("normalizeAttemptLimitAddress", () => {
  it("groups IPv6 addresses in the same /64", () => {
    expect(normalizeAttemptLimitAddress("2001:db8:1:2::1")).toBe("2001:db8:1:2");
    expect(normalizeAttemptLimitAddress("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2");
    expect(normalizeAttemptLimitAddress("::ffff:203.0.113.9")).toBe("203.0.113.9");
  });
});

describe("trusted sign-in address", () => {
  beforeEach(async () => {
    __resetAttemptLimitMemoryForTests();
    await clearKeys(redis);
  });

  it("lets a trusted home address try again after the account counter is full", async () => {
    const email = "trusted-member@example.test";
    const home = "198.51.100.44";
    for (let i = 0; i < 50; i += 1) {
      await registerAttempt(redis, email, `203.0.113.${i}`);
    }
    expect((await registerAttempt(redis, email, "203.0.113.200")).allowed).toBe(false);
    expect((await registerAttempt(redis, email, home)).allowed).toBe(false);
    await clearAttempts(redis, email, home);
    for (let i = 0; i < 51; i += 1) await registerAttempt(redis, email, `203.0.113.${i}`);
    expect((await registerAttempt(redis, email, "203.0.113.200")).allowed).toBe(false);
    expect((await registerAttempt(redis, email, home)).allowed).toBe(true);
  });
});

describe("clearAccountAttempts", () => {
  beforeEach(() => {
    __resetAttemptLimitMemoryForTests();
  });

  it("clears the account counter without throwing when Redis is down", async () => {
    const dead = new Redis("redis://127.0.0.1:1", { maxRetriesPerRequest: 0, retryStrategy: () => null });
    dead.on("error", () => undefined);
    await expect(clearAccountAttempts(dead, "owner@example.test")).resolves.toBeUndefined();
    dead.disconnect();
  });
});
