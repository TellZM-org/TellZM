// Read-response cache for the public data-table API (GET list).
//
// The response for a given (endpoint, query) is deterministic, so we cache the
// serialized JSON in Redis with a TTL. Invalidation is version-based (no key
// scanning): the cache key folds in the backing table's `updatedAt` (bumped on
// any write of a record or field), the endpoint's `cachePurgedAt` (bumped on manual
// purge) and what the endpoint gives out — so a data change, a purge or a field
// taken back produces a new key and the old entry simply
// expires by TTL. Everything here fails OPEN: any Redis error degrades to
// "no cache", never an error to the caller.
import { createHash } from "node:crypto";
import type { ResolvedEndpoint } from "./data-table-api-read.service.js";

/** Minimal slice of ioredis we use — keeps this module client-agnostic. */
export type CacheRedis = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", ttlSeconds: number): Promise<unknown>;
};

/** Enforced floor for a non-zero TTL (product decision: min 5 minutes). */
export const MIN_CACHE_TTL_SECONDS = 300;

/** Effective TTL: 0 (disabled) stays 0; anything positive is floored at the min. */
export function effectiveCacheTtl(cacheTtlSeconds: number): number {
  if (!cacheTtlSeconds || cacheTtlSeconds <= 0) return 0;
  return Math.max(cacheTtlSeconds, MIN_CACHE_TTL_SECONDS);
}

/**
 * Build the cache key. Includes the endpoint id, the table's data-version
 * (updatedAt), the manual-purge marker, what the endpoint gives out, and the raw
 * query string — so any of those changing yields a fresh key.
 */
export function buildCacheKey(endpoint: ResolvedEndpoint, rawQueryString: string): string {
  const version = [
    endpoint.tableUpdatedAt instanceof Date ? endpoint.tableUpdatedAt.getTime() : String(endpoint.tableUpdatedAt),
    endpoint.cachePurgedAt instanceof Date ? endpoint.cachePurgedAt.getTime() : 0,
    JSON.stringify([endpoint.exposedFieldIds, endpoint.queryableFieldIds, endpoint.rowFilter, endpoint.maxPageSize]),
    rawQueryString,
  ].join("|");
  const hash = createHash("sha1").update(version).digest("hex");
  return `dtapi:cache:${endpoint.id}:${hash}`;
}

/** Read a cached response (parsed) or null. Fails open (null on any error). */
export async function getCached(redis: CacheRedis | undefined, key: string): Promise<unknown | null> {
  if (!redis) return null;
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

/** Store a response with TTL. Best-effort (swallows errors). */
export async function setCached(
  redis: CacheRedis | undefined,
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  if (!redis || ttlSeconds <= 0) return;
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    /* fail open */
  }
}
