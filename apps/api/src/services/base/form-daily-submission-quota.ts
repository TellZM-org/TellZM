// Per-form daily NEW-submission quota for public forms (security hardening F5b).
//
// Redis day-counter keyed `form:sub:<viewId>:<UTC-YYYYMMDD>`. Fail-open on
// Redis errors so a limiter outage never blocks legitimate submissions.

import type { ServiceResult } from "../../lib/service-result.js";
import type { QuotaLogger, QuotaRedis } from "../data-table-api/daily-write-quota.js";

const QUOTA_TTL_SECONDS = 26 * 60 * 60;

function utcDayKey(viewId: string, now: Date = new Date()): string {
  const yyyyMmDd = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `form:sub:${viewId}:${yyyyMmDd}`;
}

/**
 * Atomically consume one NEW submission against `dailySubmissionQuota`.
 *
 * - absent quota → allow, no Redis touch.
 * - INCR then compare; over-quota attempts DECR and return FORM_SUBMISSION_QUOTA_EXCEEDED.
 * - Redis errors → fail open (allow) + warn.
 */
export async function consumeFormDailySubmissionQuota(
  redis: QuotaRedis,
  viewId: string,
  dailySubmissionQuota: number | null | undefined,
  log?: QuotaLogger,
): Promise<ServiceResult<void>> {
  if (dailySubmissionQuota == null) {
    return { data: undefined };
  }

  const key = utcDayKey(viewId);
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, QUOTA_TTL_SECONDS);
    }
    if (count > dailySubmissionQuota) {
      try {
        await redis.decr(key);
      } catch {
        // Best-effort rollback.
      }
      return {
        error: "FORM_SUBMISSION_QUOTA_EXCEEDED",
        message: "This form has reached its daily submission limit",
      };
    }
    return { data: undefined };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    log?.warn(`[public-form] daily submission quota check failed open: ${detail}`);
    return { data: undefined };
  }
}

/** Roll back quota after a counted create that ultimately failed. */
export async function releaseFormDailySubmissionQuota(
  redis: QuotaRedis,
  viewId: string,
  dailySubmissionQuota: number | null | undefined,
): Promise<void> {
  if (dailySubmissionQuota == null) return;
  try {
    await redis.decr(utcDayKey(viewId));
  } catch {
    // ignore
  }
}
