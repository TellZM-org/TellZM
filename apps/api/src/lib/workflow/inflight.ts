import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { DelayedError } from "bullmq";
import type { DelayableJob } from "../../workers/workflow-rule.worker.js";
import { LEASE_TTL_MS } from "./run-lease.js";

// In-flight caps for workflow runs (spec 080, R8 fairness, FR-036). One busy workspace must not
// hold every worker: each run takes a slot in its workspace and in its company before it runs,
// and gives the slot back when it ends. A run with no slot is moved to delayed (not failed), the
// same way a busy run lease is handled in workflow-rule.worker.ts.
//
// Each slot is a member of a sorted set per key (fix round 26a): the member is a random token and its
// score is the time the slot expires. A holder that never releases (its process died) stops counting
// when its member expires, so a leaked slot cannot pin a workspace at its cap. A counter could not do
// that: nothing says which holder leaked it.

/** Most runs one workspace may have in flight at once. */
export const WORKSPACE_CAP = 4;

/** Most runs one company may have in flight at once, across its workspaces. */
export const COMPANY_CAP = 8;

/**
 * Lifetime of one slot (its member's expiry), refreshed by nothing: a slot that is not released in time
 * expires. Twice the run lease, and never under 15 minutes.
 */
export const INFLIGHT_TTL_SECONDS = Math.max(15 * 60, Math.ceil((2 * LEASE_TTL_MS) / 1000));
export const INFLIGHT_TTL_MS = INFLIGHT_TTL_SECONDS * 1000;

/** How long past the last slot's expiry a key itself is kept, so an idle key vanishes. */
export const SLOT_KEY_SLACK_MS = 60_000;

/** The delay a run without a slot waits before it is tried again: 2 to 5 seconds, with jitter. */
const RETRY_MIN_MS = 2_000;
const RETRY_JITTER_MS = 3_000;

export type SlotIds = {
  workspaceId: string;
  /** Null only for a workspace with no company. The schema requires one today, so this is defensive. */
  companyId: string | null;
};

export type SlotResult = { acquired: true; release: () => Promise<void> } | { acquired: false };

export function workspaceSlotKey(workspaceId: string): string {
  return `wf:inflight:ws:${workspaceId}`;
}

export function companySlotKey(companyId: string): string {
  return `wf:inflight:co:${companyId}`;
}

/** Key used in the company's place when a workspace has none. The script never reads or writes it. */
const NO_COMPANY_PLACEHOLDER_KEY = "wf:inflight:co:none";

/**
 * Takes one slot in both sorted sets, all or nothing. KEYS[1] workspace, KEYS[2] company (placeholder
 * when ARGV[6] is "0"). ARGV: 1 now (ms), 2 the member's expiry (ms), 3 the token, 4 workspace cap,
 * 5 company cap, 6 "1" when a company applies, 7 the key's expiry (ms).
 * Expired members go first, so only live slots count. Returns 1 when the token was added to both, 0 when
 * either set was at its cap (nothing added).
 */
const ACQUIRE_SCRIPT = `
local useCompany = ARGV[6] == "1"
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ARGV[1])
if useCompany then
  redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", ARGV[1])
end
if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[4]) then return 0 end
if useCompany and redis.call("ZCARD", KEYS[2]) >= tonumber(ARGV[5]) then return 0 end
redis.call("ZADD", KEYS[1], ARGV[2], ARGV[3])
redis.call("PEXPIRE", KEYS[1], ARGV[7])
if useCompany then
  redis.call("ZADD", KEYS[2], ARGV[2], ARGV[3])
  redis.call("PEXPIRE", KEYS[2], ARGV[7])
end
return 1`;

/**
 * Takes one slot in the workspace and its company. Returns `acquired: false` and changes nothing
 * when either cap is full. `release` gives the slot back; calling it again does nothing.
 */
export async function acquireSlot(redis: Redis, ids: SlotIds): Promise<SlotResult> {
  const wsKey = workspaceSlotKey(ids.workspaceId);
  const companyId = ids.companyId;
  const hasCompany = companyId !== null;
  const coKey = companyId === null ? NO_COMPANY_PLACEHOLDER_KEY : companySlotKey(companyId);
  const now = Date.now();
  const expiry = now + INFLIGHT_TTL_MS;
  const token = randomUUID();
  const reply = await redis.eval(
    ACQUIRE_SCRIPT,
    2,
    wsKey,
    coKey,
    String(now),
    String(expiry),
    token,
    String(WORKSPACE_CAP),
    String(COMPANY_CAP),
    hasCompany ? "1" : "0",
    String(INFLIGHT_TTL_MS + SLOT_KEY_SLACK_MS),
  );
  if (Number(reply) !== 1) return { acquired: false };

  let released = false;
  return {
    acquired: true,
    release: async () => {
      if (released) return;
      released = true;
      // ZREM of a missing member is a no-op, so a release after expiry (or a second release) changes nothing.
      await redis.zrem(wsKey, token);
      if (hasCompany) await redis.zrem(coKey, token);
    },
  };
}

/**
 * Runs `fn` inside a slot. With no slot the job moves to delayed after 2 to 5 seconds and
 * DelayedError is thrown, so BullMQ does not count a failure. With a slot, `fn` runs and the
 * slot is released whether `fn` returns or throws.
 */
export async function runWithSlot<T>(
  redis: Redis,
  job: DelayableJob,
  token: string | undefined,
  ids: SlotIds,
  fn: () => Promise<T>,
  random: () => number = Math.random,
): Promise<T> {
  const slot = await acquireSlot(redis, ids);
  if (!slot.acquired) {
    const jitterMs = Math.floor(random() * (RETRY_JITTER_MS + 1));
    await job.moveToDelayed(Date.now() + RETRY_MIN_MS + jitterMs, token);
    throw new DelayedError();
  }
  try {
    return await fn();
  } finally {
    await slot.release();
  }
}

export type CompanyLookup = (workspaceId: string) => Promise<string | null>;

/**
 * Wraps a workspace-to-company lookup with a short in-process cache, so a run does not query
 * the database for its company each time. Entries expire after `ttlMs`. The map is cleared
 * when it grows past `maxEntries`, which keeps memory bounded.
 */
export function cachedCompanyLookup(
  load: CompanyLookup,
  ttlMs = 60_000,
  maxEntries = 5_000,
  now: () => number = Date.now,
): CompanyLookup {
  const cache = new Map<string, { companyId: string | null; expiresAt: number }>();
  return async (workspaceId) => {
    const hit = cache.get(workspaceId);
    if (hit !== undefined && hit.expiresAt > now()) return hit.companyId;
    const companyId = await load(workspaceId);
    if (cache.size >= maxEntries) cache.clear();
    cache.set(workspaceId, { companyId, expiresAt: now() + ttlMs });
    return companyId;
  };
}
