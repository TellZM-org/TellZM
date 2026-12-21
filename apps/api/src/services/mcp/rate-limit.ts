/**
 * Two-tier Redis rate limiter for MCP tool calls.
 *
 * Per-connection: 60 requests/minute (spec SC-006).
 * Per-workspace: 600 requests/minute across every connection in that workspace.
 *
 * Both counters use Redis INCR with a 60-second TTL. A single Lua script
 * would be atomically nicer, but since connection + workspace buckets are
 * independent the race window is negligible for the v1 thresholds — we just
 * INCR each and check the sum of its return against the cap.
 */
import type { Redis } from "ioredis";

const DEFAULT_CONNECTION_LIMIT = 60;
const WORKSPACE_LIMIT_MULTIPLIER = 10; // workspace cap = per-connection cap × 10
const WINDOW_SECONDS = 60;

export type RateLimitResult = {
  allowed: boolean;
  retryAfterMs?: number;
  remaining: number;
};

export async function checkRateLimit(
  redis: Redis,
  connectionId: string,
  workspaceId: string,
  /**
   * Per-connection rate limit from the workspace's plan.
   *   - null or undefined → use the default of 60/min
   *   - 0 → blocked (no calls allowed)
   *   - negative → unlimited (admin bypass)
   *   - positive → that exact limit per minute
   */
  connectionLimitOverride?: number | null,
  /** System admins bypass rate limits entirely. */
  isSystemAdmin?: boolean,
): Promise<RateLimitResult> {
  if (isSystemAdmin) {
    return { allowed: true, remaining: Infinity };
  }
  const connLimit =
    connectionLimitOverride === undefined || connectionLimitOverride === null
      ? DEFAULT_CONNECTION_LIMIT
      : connectionLimitOverride;
  if (connLimit < 0) {
    return { allowed: true, remaining: Infinity };
  }
  if (connLimit === 0) {
    return { allowed: false, retryAfterMs: 60_000, remaining: 0 };
  }
  const wsLimit = connLimit * WORKSPACE_LIMIT_MULTIPLIER;

  const connKey = `mcp:rate:${connectionId}`;
  const wsKey = `mcp:rate:ws:${workspaceId}`;

  const [connCount, wsCount] = await Promise.all([
    redis.incr(connKey),
    redis.incr(wsKey),
  ]);
  if (connCount === 1) await redis.expire(connKey, WINDOW_SECONDS);
  if (wsCount === 1) await redis.expire(wsKey, WINDOW_SECONDS);

  if (connCount > connLimit) {
    const ttl = await redis.ttl(connKey);
    return {
      allowed: false,
      retryAfterMs: Math.max(1000, ttl * 1000),
      remaining: 0,
    };
  }
  if (wsCount > wsLimit) {
    const ttl = await redis.ttl(wsKey);
    return {
      allowed: false,
      retryAfterMs: Math.max(1000, ttl * 1000),
      remaining: 0,
    };
  }

  return {
    allowed: true,
    remaining: Math.max(0, connLimit - connCount),
  };
}
