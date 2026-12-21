/**
 * Spec 079, task 10: the Redis fence that makes one process the owner of a
 * page's live document. Real Redis from the API test global-setup.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Redis } from "ioredis";
import {
  FENCE_TTL_MS,
  acquireFence,
  fenceHolder,
  fenceKey,
  releaseFence,
  renewFence,
} from "../fence.js";
import { ManualTime, sfx, testRedis } from "./live-test-kit.js";

let redis: Redis;
let time: ManualTime;
const opts = () => ({ schedule: time.schedule });

beforeEach(() => {
  redis = testRedis();
  time = new ManualTime();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await redis.quit();
});

describe("fence", () => {
  it("the key is page-live:<pageId>, holds the process id and expires within the TTL", async () => {
    const pageId = `p_${sfx()}`;
    expect(fenceKey(pageId)).toBe(`page-live:${pageId}`);
    expect(await acquireFence(redis, pageId, "A", opts())).toBe("owned");
    expect(await redis.get(`page-live:${pageId}`)).toBe("A");
    const ttl = await redis.pttl(`page-live:${pageId}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(FENCE_TTL_MS);
    expect(FENCE_TTL_MS).toBe(15_000);
  });

  it("a second process is refused while the first holds it, and gets it once the key is gone", async () => {
    const pageId = `p_${sfx()}`;
    expect(await acquireFence(redis, pageId, "A", opts())).toBe("owned");
    expect(await acquireFence(redis, pageId, "B", opts())).toBe("held");
    expect(await fenceHolder(redis, pageId)).toBe("A");
    // What the TTL does when A dies without releasing.
    await redis.del(fenceKey(pageId));
    expect(await acquireFence(redis, pageId, "B", opts())).toBe("owned");
    expect(await fenceHolder(redis, pageId)).toBe("B");
  });

  it("the owner acquiring again keeps it and refreshes the TTL", async () => {
    const pageId = `p_${sfx()}`;
    await acquireFence(redis, pageId, "A", opts());
    await redis.pexpire(fenceKey(pageId), 1000);
    expect(await acquireFence(redis, pageId, "A", opts())).toBe("owned");
    expect(await redis.pttl(fenceKey(pageId))).toBeGreaterThan(1000);
  });

  it("renewal refreshes the TTL only while still owned", async () => {
    const pageId = `p_${sfx()}`;
    await acquireFence(redis, pageId, "A", opts());
    await redis.pexpire(fenceKey(pageId), 1000);
    expect(await renewFence(redis, pageId, "A", opts())).toBe("owned");
    expect(await redis.pttl(fenceKey(pageId))).toBeGreaterThan(1000);

    await redis.set(fenceKey(pageId), "B");
    expect(await renewFence(redis, pageId, "A", opts())).toBe("lost");
    expect(await redis.get(fenceKey(pageId))).toBe("B");

    await redis.del(fenceKey(pageId));
    expect(await renewFence(redis, pageId, "A", opts())).toBe("lost");
    expect(await redis.get(fenceKey(pageId))).toBeNull();
  });

  it("release is compare-and-delete: it never deletes another process's fence", async () => {
    const pageId = `p_${sfx()}`;
    await acquireFence(redis, pageId, "B", opts());
    expect(await releaseFence(redis, pageId, "A", opts())).toBe("not_owner");
    expect(await redis.get(fenceKey(pageId))).toBe("B");
    expect(await releaseFence(redis, pageId, "B", opts())).toBe("released");
    expect(await redis.get(fenceKey(pageId))).toBeNull();
  });

  it("release runs as one Redis script, never as a GET followed by a DEL", async () => {
    const pageId = `p_${sfx()}`;
    await acquireFence(redis, pageId, "A", opts());
    const get = vi.spyOn(redis, "get");
    const del = vi.spyOn(redis, "del");
    await releaseFence(redis, pageId, "A", opts());
    expect(get).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it("a Redis error is answered 'error', never 'owned'", async () => {
    const pageId = `p_${sfx()}`;
    vi.spyOn(redis, "eval").mockRejectedValue(new Error("connection refused"));
    expect(await acquireFence(redis, pageId, "A", opts())).toBe("error");
    expect(await renewFence(redis, pageId, "A", opts())).toBe("error");
    expect(await releaseFence(redis, pageId, "A", opts())).toBe("error");
  });

  it("a Redis call that does not answer within the timeout is an error", async () => {
    const pageId = `p_${sfx()}`;
    vi.spyOn(redis, "eval").mockReturnValue(new Promise<never>(() => undefined));
    const pending = acquireFence(redis, pageId, "A", { ...opts(), timeoutMs: 2000 });
    expect(time.pending(2000)).toHaveLength(1);
    await time.advance(2000);
    expect(await pending).toBe("error");
  });
});
