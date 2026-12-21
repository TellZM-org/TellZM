// Per-endpoint daily CREATE quota for Data Table Write APIs (feature 071).
//
// Redis day-counter keyed `dtapi:wq:<apiId>:<UTC-YYYYMMDD>`. Fail-open on
// Redis errors so a limiter outage never blocks legitimate ingestion — the
// per-minute rate limit remains the primary abuse bound.

import type { ServiceResult } from "../../lib/service-result.js";

/** Minimal ioredis surface used by the quota helper (testable without a live Redis). */
export type QuotaRedis = {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  decr(key: string): Promise<number>;
};

export type QuotaLogger = {
  warn: (msg: string) => void;
};

const QUOTA_TTL_SECONDS = 26 * 60 * 60; // ~26h so the UTC-day key self-cleans

function utcDayKey(apiId: string, now: Date = new Date()): string {
  const yyyyMmDd = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `dtapi:wq:${apiId}:${yyyyMmDd}`;
}

/**
 * Atomically consume one CREATE against `dailyWriteQuota`.
 *
 * - `null` quota → allow (unlimited), no Redis touch.
 * - INCR then compare: if count exceeds quota, DECR and return QUOTA_EXCEEDED
 *   so rejected attempts do not permanently consume the budget.
 * - Redis errors → fail open (allow) + warn.
 */
export async function consumeDailyWriteQuota(
  redis: QuotaRedis,
  apiId: string,
  dailyWriteQuota: number | null,
  log?: QuotaLogger,
): Promise<ServiceResult<void>> {
  if (dailyWriteQuota == null) {
    return { data: undefined };
  }

  const key = utcDayKey(apiId);
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, QUOTA_TTL_SECONDS);
    }
    if (count > dailyWriteQuota) {
      try {
        await redis.decr(key);
      } catch {
        // Best-effort rollback; over-count is fail-safe.
      }
      return { error: "QUOTA_EXCEEDED", message: "Daily write quota exceeded" };
    }
    return { data: undefined };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    log?.warn(`[data-table-api] daily write quota check failed open: ${detail}`);
    return { data: undefined };
  }
}

/**
 * Roll back one successful consume after a create that ultimately failed
 * (validation already passed, Redis counted, but persistence errored).
 * Best-effort; never throws.
 */
export async function releaseDailyWriteQuota(
  redis: QuotaRedis,
  apiId: string,
  dailyWriteQuota: number | null,
): Promise<void> {
  if (dailyWriteQuota == null) return;
  try {
    await redis.decr(utcDayKey(apiId));
  } catch {
    // ignore
  }
}
