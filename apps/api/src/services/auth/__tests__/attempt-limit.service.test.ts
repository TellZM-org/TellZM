import { describe, it, expect, beforeEach } from "vitest";
import { Redis } from "ioredis";
import {
  registerAttempt,
  clearAttempts,
  __resetAttemptLimitMemoryForTests,
} from "../attempt-limit.service.js";

const redis = process.env["REDIS_URL"]
  ? new Redis(process.env["REDIS_URL"], { maxRetriesPerRequest: null })
  : null;

/** Only this service's keys: the Redis of a test run may be shared. */
async function clearKeys(client: Redis): Promise<void> {
  const keys = await client.keys("auth:attempt:*");
  if (keys.length > 0) await client.del(...keys);
}

describe("attempt-limit.service in-memory fallback", () => {
  beforeEach(() => {
    __resetAttemptLimitMemoryForTests();
  });

  it("blocks after limits are exceeded", async () => {
    const email = "member@example.test";
    const ip = "198.51.100.44";
    for (let i = 0; i < 5; i += 1) {
      expect((await registerAttempt(null, email, ip)).allowed).toBe(true);
    }
    const sixth = await registerAttempt(null, email, ip);
    expect(sixth.allowed).toBe(false);
    if (!sixth.allowed) expect(sixth.retryAfterSeconds).toBeGreaterThan(0);
    await clearAttempts(null, email, ip);
    expect((await registerAttempt(null, email, ip)).allowed).toBe(true);
  });

  it("does not let one address lock the account from another address", async () => {
    const email = "same-member@example.test";
    const ipA = "198.51.100.1";
    const ipB = "198.51.100.2";
    for (let i = 0; i < 6; i += 1) {
      await registerAttempt(null, email, ipA);
    }
    expect((await registerAttempt(null, email, ipA)).allowed).toBe(false);
    expect((await registerAttempt(null, email, ipB)).allowed).toBe(true);
  });
});

describe.each(redis ? ["memory", "redis"] : ["memory"])("one address against one member (%s)", (store) => {
  const client = store === "redis" ? redis : null;
  beforeEach(async () => {
    __resetAttemptLimitMemoryForTests();
    if (client) await clearKeys(client);
  });

  it("cannot use up the account's tries", async () => {
    for (let i = 0; i < 80; i += 1) await registerAttempt(client, "target@example.test", "198.51.100.9");
    expect((await registerAttempt(client, "target@example.test", "198.51.100.10")).allowed).toBe(true);
  });

  it("many addresses together are stopped at 50 an hour", async () => {
    let allowed = 0;
    for (let i = 0; i < 60; i += 1) {
      if ((await registerAttempt(client, "target@example.test", `203.0.113.${i}`)).allowed) allowed += 1;
    }
    expect(allowed).toBe(50);
  });
});

it("counts in the process when Redis does not answer", async () => {
  __resetAttemptLimitMemoryForTests();
  const dead = new Redis("redis://127.0.0.1:1", { maxRetriesPerRequest: 0, retryStrategy: () => null });
  dead.on("error", () => undefined);
  const results = [];
  for (let i = 0; i < 6; i += 1) results.push((await registerAttempt(dead, "a@example.test", "192.0.2.1")).allowed);
  expect(results).toEqual([true, true, true, true, true, false]);
  dead.disconnect();
});

describe("attempt-limit.service with Redis", () => {
  beforeEach(async () => {
    __resetAttemptLimitMemoryForTests();
    if (redis) await clearKeys(redis);
  });

  it("counts in Redis when available", async () => {
    if (!redis) return;
    const ip = "203.0.113.9";
    for (let i = 0; i < 30; i += 1) {
      const r = await registerAttempt(redis, `redis-member-${i}@example.test`, ip);
      expect(r.allowed).toBe(true);
    }
    const blocked = await registerAttempt(redis, "redis-member-last@example.test", ip);
    expect(blocked.allowed).toBe(false);
    const pairIp = "203.0.113.10";
    const pairEmail = "pair-only@example.test";
    for (let i = 0; i < 5; i += 1) {
      expect((await registerAttempt(redis, pairEmail, pairIp)).allowed).toBe(true);
    }
    const pairBlocked = await registerAttempt(redis, pairEmail, pairIp);
    expect(pairBlocked.allowed).toBe(false);
  });

  it("isolates account limits per address for pair key", async () => {
    if (!redis) return;
    const email = "pair-member@example.test";
    const ipBlocked = "203.0.113.50";
    const ipOther = "203.0.113.51";
    for (let i = 0; i < 6; i += 1) {
      await registerAttempt(redis, email, ipBlocked);
    }
    expect((await registerAttempt(redis, email, ipBlocked)).allowed).toBe(false);
    expect((await registerAttempt(redis, email, ipOther)).allowed).toBe(true);
  });
});
