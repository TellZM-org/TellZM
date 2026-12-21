// In-memory cache for rate-limit bucket sizing on the public data-table API route.
// Avoids a per-request `dataTableApi.findFirst` on accessMode / rateLimitPerMin.
//
// Staleness: positive hits are cached for RATE_CONFIG_TTL_MS (15s). UI edits call
// `invalidateEndpointRateConfig` so accessMode / rateLimitPerMin changes apply
// immediately; otherwise callers may see the old bucket for up to 15s.

import type { PrismaClient } from "@prisma/client";

/** Cache TTL for a resolved endpoint (accessMode + rateLimitPerMin). */
export const RATE_CONFIG_TTL_MS = 15_000;

/** Shorter TTL when the token does not map to an active endpoint (negative cache). */
export const RATE_CONFIG_NOT_FOUND_TTL_MS = 5_000;

const MAX_CACHE_ENTRIES = 5000;

type FoundEntry = {
  notFound?: false;
  accessMode: string;
  rateLimitPerMin: number | null;
  expiresAt: number;
};

type NotFoundEntry = {
  notFound: true;
  expiresAt: number;
};

type CacheEntry = FoundEntry | NotFoundEntry;

const cache = new Map<string, CacheEntry>();

function evictIfNeeded(): void {
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export async function getEndpointRateConfig(
  prisma: PrismaClient,
  token: string,
): Promise<{ accessMode: string; rateLimitPerMin: number | null } | null> {
  const now = Date.now();
  const hit = cache.get(token);
  if (hit && now < hit.expiresAt) {
    if (hit.notFound) return null;
    return { accessMode: hit.accessMode, rateLimitPerMin: hit.rateLimitPerMin };
  }

  const row = await prisma.dataTableApi.findFirst({
    where: { token, deletedAt: null },
    select: { accessMode: true, rateLimitPerMin: true },
  });

  if (!row) {
    cache.set(token, { notFound: true, expiresAt: now + RATE_CONFIG_NOT_FOUND_TTL_MS });
    evictIfNeeded();
    return null;
  }

  const entry: FoundEntry = {
    accessMode: row.accessMode,
    rateLimitPerMin: row.rateLimitPerMin,
    expiresAt: now + RATE_CONFIG_TTL_MS,
  };
  cache.set(token, entry);
  evictIfNeeded();
  return { accessMode: entry.accessMode, rateLimitPerMin: entry.rateLimitPerMin };
}

export function invalidateEndpointRateConfig(token: string): void {
  cache.delete(token);
}

/** Test-only: clear the module cache between cases. */
export function clearEndpointRateConfigCache(): void {
  cache.clear();
}
