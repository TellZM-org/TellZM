import { describe, it, expect, vi } from "vitest";
import {
  consumeDailyWriteQuota,
  type QuotaRedis,
} from "../daily-write-quota.js";

/**
 * Feature 071 hardening — per-endpoint daily CREATE quota (Redis day-counter).
 * Unit-tested with a fake ioredis so the helper stays race-safe without a
 * live Redis in the vitest harness.
 */

function makeFakeRedis(opts?: {
  incrImpl?: (key: string) => Promise<number>;
}): QuotaRedis & { keys: Map<string, number>; expireCalls: Array<{ key: string; seconds: number }> } {
  const keys = new Map<string, number>();
  const expireCalls: Array<{ key: string; seconds: number }> = [];
  return {
    keys,
    expireCalls,
    async incr(key: string) {
      if (opts?.incrImpl) return opts.incrImpl(key);
      const next = (keys.get(key) ?? 0) + 1;
      keys.set(key, next);
      return next;
    },
    async expire(key: string, seconds: number) {
      expireCalls.push({ key, seconds });
      return 1;
    },
    async decr(key: string) {
      const next = (keys.get(key) ?? 0) - 1;
      keys.set(key, next);
      return next;
    },
  };
}

describe("consumeDailyWriteQuota", () => {
  it("allows unlimited when dailyWriteQuota is null", async () => {
    const redis = makeFakeRedis();
    const result = await consumeDailyWriteQuota(redis, "api-1", null);
    expect(result).toEqual({ data: undefined });
    expect(redis.keys.size).toBe(0);
  });

  it("INCR + EXPIRE on first hit; allows while count ≤ quota", async () => {
    const redis = makeFakeRedis();
    const first = await consumeDailyWriteQuota(redis, "api-1", 2);
    expect(first).toEqual({ data: undefined });
    expect(redis.expireCalls).toHaveLength(1);
    expect(redis.expireCalls[0]?.seconds).toBe(26 * 60 * 60);
    expect([...redis.keys.values()][0]).toBe(1);

    const second = await consumeDailyWriteQuota(redis, "api-1", 2);
    expect(second).toEqual({ data: undefined });
    expect([...redis.keys.values()][0]).toBe(2);
  });

  it("returns QUOTA_EXCEEDED and DECRs when post-INCR count exceeds quota", async () => {
    const redis = makeFakeRedis();
    await consumeDailyWriteQuota(redis, "api-1", 1);
    const over = await consumeDailyWriteQuota(redis, "api-1", 1);
    expect(over).toEqual({
      error: "QUOTA_EXCEEDED",
      message: "Daily write quota exceeded",
    });
    // Rejected attempt must not permanently consume quota.
    expect([...redis.keys.values()][0]).toBe(1);
  });

  it("fails open (allows) when Redis throws", async () => {
    const redis = makeFakeRedis({
      incrImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const warn = vi.fn();
    const result = await consumeDailyWriteQuota(redis, "api-1", 5, { warn });
    expect(result).toEqual({ data: undefined });
    expect(warn).toHaveBeenCalled();
  });

  it("uses key shape dtapi:wq:<apiId>:<UTC-YYYYMMDD>", async () => {
    const redis = makeFakeRedis();
    await consumeDailyWriteQuota(redis, "abc123", 10);
    const key = [...redis.keys.keys()][0]!;
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    expect(key).toBe(`dtapi:wq:abc123:${today}`);
  });
});
