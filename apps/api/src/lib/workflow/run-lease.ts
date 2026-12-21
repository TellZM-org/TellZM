import type { Redis } from "ioredis";

// The run lease (spec 080, delta 06b point 1). Two jobs for one run must not both run
// its steps. Whichever job holds `wf:runlease:<runId>` runs the steps; the other is
// skipped without touching the run. The runner takes a RunLease through its deps, so
// tests can use an in-memory one. The Redis one below is what the worker passes.

/** How long a lease lasts without renewal. Renewed after every recorded step. */
export const LEASE_TTL_MS = 60_000;

export type AcquireResult = "acquired" | "busy";

export type RunLease = {
  /** Takes the lease if nobody holds it. Throws when the lease store is unreachable. */
  acquire(runId: string, token: string, ttlMs: number): Promise<AcquireResult>;
  /** Extends the lease when `token` still holds it. False when it does not. */
  renew(runId: string, token: string, ttlMs: number): Promise<boolean>;
  /** Drops the lease when `token` still holds it. False when it does not. */
  release(runId: string, token: string): Promise<boolean>;
};

/** Compare-and-extend: only the holder's token can move the expiry. */
const RENEW_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
end
return 0`;

/** Compare-and-delete: only the holder's token can release the lease. */
const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0`;

function leaseKey(runId: string): string {
  return `wf:runlease:${runId}`;
}

/** A RunLease on an ioredis client. */
export function redisRunLease(redis: Redis): RunLease {
  return {
    async acquire(runId, token, ttlMs) {
      const reply = await redis.set(leaseKey(runId), token, "PX", ttlMs, "NX");
      return reply === "OK" ? "acquired" : "busy";
    },
    async renew(runId, token, ttlMs) {
      const reply = await redis.eval(RENEW_SCRIPT, 1, leaseKey(runId), token, String(ttlMs));
      return Number(reply) === 1;
    },
    async release(runId, token) {
      const reply = await redis.eval(RELEASE_SCRIPT, 1, leaseKey(runId), token);
      return Number(reply) === 1;
    },
  };
}
