// In-memory aggregation for rate-limited (429) public data-api requests.
// Flushed periodically so the onSend hook never touches the database.

import type { PrismaClient } from "@prisma/client";
import { fireAndForget } from "../../lib/fire-and-forget.js";

export const MAX_KEYS = 20_000;
const DEFAULT_FLUSH_INTERVAL_MS = 30_000;

let maxKeysLimit = MAX_KEYS;

/** Test-only: lower the in-memory cap without changing production MAX_KEYS. */
export function _setMaxKeysForTests(n: number): void {
  maxKeysLimit = n;
}

export function _resetMaxKeysForTests(): void {
  maxKeysLimit = MAX_KEYS;
}

export function pendingThrottleKeyCount(): number {
  return pending.size;
}

/** Drop in-memory throttle counters without flushing (test isolation). */
export function clearPendingThrottles(): void {
  pending.clear();
}

type ThrottleEntry = {
  token: string;
  ip: string;
  userAgent: string | null;
  count: number;
};

const pending = new Map<string, ThrottleEntry>();

function mapKey(token: string, ip: string): string {
  return `${token}\0${ip}`;
}

/** Synchronous, in-memory — safe to call from the 429 onSend hook. */
export function recordThrottle(token: string, ip: string, userAgent: string | null): void {
  const key = mapKey(token, ip);
  const existing = pending.get(key);
  if (existing) {
    existing.count += 1;
    return;
  }
  if (pending.size >= maxKeysLimit) {
    return;
  }
  pending.set(key, { token, ip, userAgent, count: 1 });
}

export async function flushThrottles(prisma: PrismaClient): Promise<void> {
  if (pending.size === 0) return;

  const snapshot = new Map(pending);
  pending.clear();

  const tokens = [...new Set([...snapshot.values()].map((e) => e.token))];
  if (tokens.length === 0) return;

  try {
    const apis = await prisma.dataTableApi.findMany({
      where: { token: { in: tokens }, deletedAt: null },
      select: { id: true, token: true },
    });
    const tokenToId = new Map(apis.map((a) => [a.token, a.id]));

    const at = new Date();
    const rows: Array<{
      apiId: string;
      outcome: string;
      ip: string;
      userAgent: string | null;
      count: number;
      at: Date;
    }> = [];

    for (const entry of snapshot.values()) {
      const apiId = tokenToId.get(entry.token);
      if (!apiId) continue;
      rows.push({
        apiId,
        outcome: "throttled",
        ip: entry.ip,
        userAgent: entry.userAgent,
        count: entry.count,
        at,
      });
    }

    if (rows.length === 0) return;

    await prisma.dataTableApiAccessLog.createMany({ data: rows });
  } catch {
    // best-effort — never throw
  }
}

export function startThrottleFlusher(
  prisma: PrismaClient,
  intervalMs = DEFAULT_FLUSH_INTERVAL_MS,
): () => Promise<void> {
  const handle = setInterval(() => {
    fireAndForget(flushThrottles(prisma), "data-table-api:throttle-flush");
  }, intervalMs);
  handle.unref();

  return async () => {
    clearInterval(handle);
    await flushThrottles(prisma);
  };
}
