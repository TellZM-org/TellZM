// Read-response cache for published formula runs (feature 074 US3).
//
// The response for a given (formula, version, variables, data-versions) is
// deterministic, so we cache the serialized JSON in Redis with a TTL.
// Invalidation is version-based (no key scanning): the cache key folds in the
// formula's `currentVersion`, `cachePurgedAt` (manual purge), canonical
// variables, and each read table's `updatedAt` (bumped on record writes).
// Everything here fails OPEN: any Redis error degrades to "no cache".
import { createHash } from "node:crypto";

/** Minimal slice of ioredis we use — keeps this module client-agnostic. */
export type CacheRedis = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", ttlSeconds: number): Promise<unknown>;
};

/** Enforced floor for a non-zero TTL (product decision: min 5 minutes). */
export const MIN_CACHE_TTL_SECONDS = 300;

/** Default TTL when the endpoint leaves cacheTtlSeconds at its schema default. */
export const DEFAULT_CACHE_TTL_SECONDS = 600;

/** Effective TTL: 0 (disabled) stays 0; anything positive is floored at the min. */
export function effectiveCacheTtl(cacheTtlSeconds: number): number {
  if (!cacheTtlSeconds || cacheTtlSeconds <= 0) return 0;
  return Math.max(cacheTtlSeconds, MIN_CACHE_TTL_SECONDS);
}

export type FormulaCacheEndpoint = {
  token: string;
  currentVersion: number;
  cachePurgedAt: Date | null;
  /** Read tables' data-versions — sorted by tableId when building the key. */
  tableVersions: Array<{ tableId: string; updatedAt: Date }>;
  /** Tables that the caller may not open: their result is another one (spec 088). Nobody else gets it. */
  closedTables?: ReadonlySet<string>;
};

/** Stable JSON for variable maps — sorted keys, deterministic serialization. */
export function canonicalizeVariables(variables: Record<string, unknown>): string {
  const sorted = Object.keys(variables).sort();
  const ordered: Record<string, unknown> = Object.create(null);
  for (const key of sorted) {
    ordered[key] = variables[key];
  }
  return JSON.stringify(ordered);
}

/**
 * Build the cache key per formula-run-public.md:
 * sha1(token + version + cachePurgedAt + canonical(variables) + dataVersions
 * + closed tables). People who may open all tables share one entry.
 */
export function buildCacheKey(
  endpoint: FormulaCacheEndpoint,
  canonicalVariables: string,
): string {
  const tablePart = endpoint.tableVersions
    .slice()
    .sort((a, b) => a.tableId.localeCompare(b.tableId))
    .map(
      (t) =>
        `${t.tableId}:${
          t.updatedAt instanceof Date ? t.updatedAt.getTime() : String(t.updatedAt)
        }`,
    )
    .join(",");

  const version = [
    endpoint.token,
    endpoint.currentVersion,
    endpoint.cachePurgedAt instanceof Date ? endpoint.cachePurgedAt.getTime() : 0,
    canonicalVariables,
    tablePart,
    ...(endpoint.closedTables?.size ? [`closed:${[...endpoint.closedTables].sort().join(",")}`] : []),
  ].join("|");

  const hash = createHash("sha1").update(version).digest("hex");
  return `formula:cache:${endpoint.token}:${hash}`;
}

export type CachedFormulaRun = {
  output: string;
  version: number;
};

/** Read a cached response (parsed) or null. Fails open (null on any error). */
export async function getCached(
  redis: CacheRedis | undefined,
  key: string,
): Promise<CachedFormulaRun | null> {
  if (!redis) return null;
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as CachedFormulaRun) : null;
  } catch {
    return null;
  }
}

/** Store a response with TTL. Best-effort (swallows errors). */
export async function setCached(
  redis: CacheRedis | undefined,
  key: string,
  value: CachedFormulaRun,
  ttlSeconds: number,
): Promise<void> {
  if (!redis || ttlSeconds <= 0) return;
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    /* fail open */
  }
}

/** Response header value for cache status. */
export function xCacheHeader(hit: boolean): "HIT" | "MISS" {
  return hit ? "HIT" : "MISS";
}
