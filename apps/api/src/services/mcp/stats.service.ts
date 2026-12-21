import type { PrismaClient, Prisma } from "@prisma/client";

export type Range = "24h" | "7d" | "30d";

export type StatsFilters = {
  range: Range;
  workspaceId?: string;
  vendor?: string;
  userId?: string;
};

type StatsKey = string;

type CacheEntry<T> = { ts: number; payload: T };

const CACHE_TTL_MS = 60_000;
const overviewCache = new Map<StatsKey, CacheEntry<StatsOverviewResponse>>();
const timeseriesCache = new Map<StatsKey, CacheEntry<TimeseriesResponse>>();

function cacheKey(f: StatsFilters): StatsKey {
  return `${f.range}|${f.workspaceId ?? ""}|${f.vendor ?? ""}|${f.userId ?? ""}`;
}

export function rangeStart(range: Range, now = Date.now()): Date {
  const ms = range === "24h" ? 24 * 3600e3 : range === "7d" ? 7 * 86400e3 : 30 * 86400e3;
  return new Date(now - ms);
}

export function rangeMs(range: Range): number {
  return range === "24h" ? 24 * 3600e3 : range === "7d" ? 7 * 86400e3 : 30 * 86400e3;
}

export function bucketUnit(range: Range): "hour" | "6hour" | "day" {
  return range === "24h" ? "hour" : range === "7d" ? "6hour" : "day";
}

// ─── DTOs ──────────────────────────────────────────────

export type StatsOverviewResponse = {
  range: { label: Range; start: string; end: string };
  appliedFilters: {
    workspaceId: string | null;
    vendor: string | null;
    userId: string | null;
  };
  counters: {
    activeConnections: number;
    totalCalls: number;
    errorCalls: number;
    errorRatePct: number;
    p95LatencyMs: number;
    rateLimitedCalls: number;
    newConnections: number;
  };
  trends: {
    totalCalls: { current: number; previous: number; deltaPct: number };
    errorCalls: { current: number; previous: number; deltaPct: number };
    p95LatencyMs: { current: number; previous: number; deltaPct: number };
  };
  topVendors: Array<{ vendor: string; count: number }>;
  topTools: Array<{ toolName: string; count: number }>;
  topUsers: Array<{
    userId: string;
    name: string | null;
    email: string | null;
    count: number;
  }>;
  topWorkspaces: Array<{
    workspaceId: string;
    name: string | null;
    slug: string | null;
    count: number;
  }>;
  latencyByTool: Array<{
    toolName: string;
    count: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
  }>;
  errorBreakdown: Array<{
    errorCode: string;
    count: number;
    pctOfErrors: number;
    lastSeenAt: string;
    sampleToolName: string;
  }>;
};

export type TimeseriesBucket = {
  bucket: string;
  ok: number;
  error: number;
  rate_limited: number;
  forbidden: number;
  insufficient_scope: number;
  total: number;
};

export type TimeseriesResponse = {
  range: { label: Range; start: string; end: string };
  appliedFilters: {
    workspaceId: string | null;
    vendor: string | null;
    userId: string | null;
  };
  bucketUnit: "hour" | "6hour" | "day";
  buckets: TimeseriesBucket[];
};

// ─── helpers ───────────────────────────────────────────

function buildInvocationWhere(
  filters: StatsFilters,
  start: Date,
): Prisma.MCPToolInvocationWhereInput {
  const where: Prisma.MCPToolInvocationWhereInput = {
    createdAt: { gte: start },
  };
  if (filters.workspaceId) where.workspaceId = filters.workspaceId;
  if (filters.vendor) where.assistantVendor = filters.vendor;
  if (filters.userId) where.userId = filters.userId;
  return where;
}

function pctDelta(current: number, previous: number): number {
  if (previous === 0) return current === 0 ? 0 : 100;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * q));
  return sorted[idx] ?? 0;
}

async function p95Latency(
  prisma: PrismaClient,
  filters: StatsFilters,
  start: Date,
): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ p95: number | null }>>`
    SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs")::float AS p95
    FROM "MCPToolInvocation"
    WHERE "createdAt" >= ${start}
      AND (${filters.workspaceId ?? null}::text IS NULL OR "workspaceId" = ${filters.workspaceId ?? null})
      AND (${filters.vendor ?? null}::text IS NULL OR "assistantVendor" = ${filters.vendor ?? null})
      AND (${filters.userId ?? null}::text IS NULL OR "userId" = ${filters.userId ?? null})
  `;
  return Math.round(rows[0]?.p95 ?? 0);
}

// ─── overview ──────────────────────────────────────────

export async function getStatsOverview(
  prisma: PrismaClient,
  filters: StatsFilters,
): Promise<StatsOverviewResponse> {
  const key = cacheKey(filters);
  const cached = overviewCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.payload;

  const now = new Date();
  const start = rangeStart(filters.range, now.getTime());
  const prevStart = new Date(start.getTime() - rangeMs(filters.range));
  const prevEnd = start;

  const where = buildInvocationWhere(filters, start);
  const prevWhere: Prisma.MCPToolInvocationWhereInput = {
    ...where,
    createdAt: { gte: prevStart, lt: prevEnd },
  };

  const connWhere: Prisma.AssistantConnectionWhereInput = {};
  if (filters.workspaceId) connWhere.workspaceId = filters.workspaceId;
  if (filters.vendor) connWhere.oauthClient = { vendor: filters.vendor };
  if (filters.userId) connWhere.userId = filters.userId;

  const [
    activeConnections,
    newConnections,
    totalCalls,
    errorCalls,
    rateLimitedCalls,
    p95LatencyMs,
    prevTotal,
    prevError,
    prevP95,
    topVendorsRaw,
    topToolsRaw,
    topUsersRaw,
    topWorkspacesRaw,
    errorGroupsRaw,
  ] = await Promise.all([
    prisma.assistantConnection.count({
      where: { ...connWhere, revokedAt: null },
    }),
    prisma.assistantConnection.count({
      where: { ...connWhere, createdAt: { gte: start } },
    }),
    prisma.mCPToolInvocation.count({ where }),
    prisma.mCPToolInvocation.count({
      where: { ...where, resultStatus: { not: "ok" } },
    }),
    prisma.mCPToolInvocation.count({
      where: { ...where, resultStatus: "rate_limited" },
    }),
    p95Latency(prisma, filters, start),
    prisma.mCPToolInvocation.count({ where: prevWhere }),
    prisma.mCPToolInvocation.count({
      where: { ...prevWhere, resultStatus: { not: "ok" } },
    }),
    p95Latency(prisma, filters, prevStart).then(async () => {
      // For trends, p95 is computed against the previous window separately
      const rows = await prisma.$queryRaw<Array<{ p95: number | null }>>`
        SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs")::float AS p95
        FROM "MCPToolInvocation"
        WHERE "createdAt" >= ${prevStart} AND "createdAt" < ${prevEnd}
          AND (${filters.workspaceId ?? null}::text IS NULL OR "workspaceId" = ${filters.workspaceId ?? null})
          AND (${filters.vendor ?? null}::text IS NULL OR "assistantVendor" = ${filters.vendor ?? null})
          AND (${filters.userId ?? null}::text IS NULL OR "userId" = ${filters.userId ?? null})
      `;
      return Math.round(rows[0]?.p95 ?? 0);
    }),
    prisma.mCPToolInvocation.groupBy({
      by: ["assistantVendor"],
      where,
      _count: { _all: true },
      orderBy: { _count: { assistantVendor: "desc" } },
      take: 10,
    }),
    prisma.mCPToolInvocation.groupBy({
      by: ["toolName"],
      where,
      _count: { _all: true },
      orderBy: { _count: { toolName: "desc" } },
      take: 10,
    }),
    prisma.mCPToolInvocation.groupBy({
      by: ["userId"],
      where,
      _count: { _all: true },
      orderBy: { _count: { userId: "desc" } },
      take: 10,
    }),
    prisma.mCPToolInvocation.groupBy({
      by: ["workspaceId"],
      where,
      _count: { _all: true },
      orderBy: { _count: { workspaceId: "desc" } },
      take: 10,
    }),
    prisma.mCPToolInvocation.groupBy({
      by: ["errorCode"],
      where: { ...where, resultStatus: { not: "ok" } },
      _count: { _all: true },
      _max: { createdAt: true },
      orderBy: { _count: { errorCode: "desc" } },
      take: 20,
    }),
  ]);

  // Hydrate user + workspace labels
  const userIds = topUsersRaw.map((u) => u.userId);
  const wsIds = topWorkspacesRaw.map((w) => w.workspaceId);
  const [users, workspaces] = await Promise.all([
    userIds.length
      ? prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, email: true },
        })
      : Promise.resolve([]),
    wsIds.length
      ? prisma.workspace.findMany({
          where: { id: { in: wsIds } },
          select: { id: true, name: true, slug: true },
        })
      : Promise.resolve([]),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));
  const wsMap = new Map(workspaces.map((w) => [w.id, w]));

  // latencyByTool — pick top 10 tools then compute percentiles per tool
  const topToolNames = topToolsRaw.map((t) => t.toolName);
  const latencyByTool = await Promise.all(
    topToolNames.map(async (toolName) => {
      const durations = await prisma.mCPToolInvocation.findMany({
        where: { ...where, toolName },
        select: { durationMs: true },
        orderBy: { createdAt: "desc" },
        take: 500,
      });
      const sorted = durations.map((d) => d.durationMs).sort((a, b) => a - b);
      return {
        toolName,
        count: sorted.length,
        p50Ms: Math.round(percentile(sorted, 0.5)),
        p95Ms: Math.round(percentile(sorted, 0.95)),
        p99Ms: Math.round(percentile(sorted, 0.99)),
      };
    }),
  );
  latencyByTool.sort((a, b) => b.p95Ms - a.p95Ms);

  // errorBreakdown — compute pct and attach one sample tool per code
  const totalErrors = errorGroupsRaw.reduce(
    (acc, r) => acc + (r._count._all as number),
    0,
  );
  const errorBreakdown = await Promise.all(
    errorGroupsRaw
      .filter((r) => r.errorCode)
      .map(async (r) => {
        const sample = await prisma.mCPToolInvocation.findFirst({
          where: { ...where, errorCode: r.errorCode },
          select: { toolName: true },
          orderBy: { createdAt: "desc" },
        });
        const count = r._count._all as number;
        return {
          errorCode: r.errorCode as string,
          count,
          pctOfErrors:
            totalErrors > 0
              ? Math.round((count / totalErrors) * 1000) / 10
              : 0,
          lastSeenAt: (r._max.createdAt ?? new Date()).toISOString(),
          sampleToolName: sample?.toolName ?? "",
        };
      }),
  );

  const errorRatePct =
    totalCalls > 0
      ? Math.round((errorCalls / totalCalls) * 1000) / 10
      : 0;

  const payload: StatsOverviewResponse = {
    range: {
      label: filters.range,
      start: start.toISOString(),
      end: now.toISOString(),
    },
    appliedFilters: {
      workspaceId: filters.workspaceId ?? null,
      vendor: filters.vendor ?? null,
      userId: filters.userId ?? null,
    },
    counters: {
      activeConnections,
      totalCalls,
      errorCalls,
      errorRatePct: Math.max(0, Math.min(100, errorRatePct)),
      p95LatencyMs,
      rateLimitedCalls,
      newConnections,
    },
    trends: {
      totalCalls: {
        current: totalCalls,
        previous: prevTotal,
        deltaPct: pctDelta(totalCalls, prevTotal),
      },
      errorCalls: {
        current: errorCalls,
        previous: prevError,
        deltaPct: pctDelta(errorCalls, prevError),
      },
      p95LatencyMs: {
        current: p95LatencyMs,
        previous: prevP95,
        deltaPct: pctDelta(p95LatencyMs, prevP95),
      },
    },
    topVendors: topVendorsRaw.map((v) => ({
      vendor: v.assistantVendor,
      count: v._count._all as number,
    })),
    topTools: topToolsRaw.map((t) => ({
      toolName: t.toolName,
      count: t._count._all as number,
    })),
    topUsers: topUsersRaw.map((u) => {
      const rec = userMap.get(u.userId);
      return {
        userId: u.userId,
        name: rec?.name ?? null,
        email: rec?.email ?? null,
        count: u._count._all as number,
      };
    }),
    topWorkspaces: topWorkspacesRaw.map((w) => {
      const rec = wsMap.get(w.workspaceId);
      return {
        workspaceId: w.workspaceId,
        name: rec?.name ?? null,
        slug: rec?.slug ?? null,
        count: w._count._all as number,
      };
    }),
    latencyByTool,
    errorBreakdown,
  };

  overviewCache.set(key, { ts: Date.now(), payload });
  return payload;
}

// ─── timeseries ────────────────────────────────────────

type RawBucketRow = {
  bucket: Date;
  resultStatus: string;
  count: bigint;
};

export async function getStatsTimeseries(
  prisma: PrismaClient,
  filters: StatsFilters,
): Promise<TimeseriesResponse> {
  const key = cacheKey(filters);
  const cached = timeseriesCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.payload;

  const now = new Date();
  const start = rangeStart(filters.range, now.getTime());
  const unit = bucketUnit(filters.range);

  // date_trunc unit: hour for 24h, 6hour (custom) for 7d, day for 30d.
  // Postgres doesn't support "6hour" natively — we truncate to hour and snap in SQL.
  let rows: RawBucketRow[];
  const wsFilter = filters.workspaceId ?? null;
  const vFilter = filters.vendor ?? null;
  const uFilter = filters.userId ?? null;

  if (unit === "hour") {
    rows = await prisma.$queryRaw<RawBucketRow[]>`
      SELECT date_trunc('hour', "createdAt") AS bucket,
             "resultStatus",
             count(*)::bigint AS count
      FROM "MCPToolInvocation"
      WHERE "createdAt" >= ${start}
        AND (${wsFilter}::text IS NULL OR "workspaceId" = ${wsFilter})
        AND (${vFilter}::text IS NULL OR "assistantVendor" = ${vFilter})
        AND (${uFilter}::text IS NULL OR "userId" = ${uFilter})
      GROUP BY bucket, "resultStatus"
      ORDER BY bucket ASC
    `;
  } else if (unit === "day") {
    rows = await prisma.$queryRaw<RawBucketRow[]>`
      SELECT date_trunc('day', "createdAt") AS bucket,
             "resultStatus",
             count(*)::bigint AS count
      FROM "MCPToolInvocation"
      WHERE "createdAt" >= ${start}
        AND (${wsFilter}::text IS NULL OR "workspaceId" = ${wsFilter})
        AND (${vFilter}::text IS NULL OR "assistantVendor" = ${vFilter})
        AND (${uFilter}::text IS NULL OR "userId" = ${uFilter})
      GROUP BY bucket, "resultStatus"
      ORDER BY bucket ASC
    `;
  } else {
    // 6hour: truncate to hour then snap to nearest 6-hour boundary
    rows = await prisma.$queryRaw<RawBucketRow[]>`
      SELECT date_trunc('hour', "createdAt")
              - make_interval(hours => (EXTRACT(hour FROM "createdAt")::int % 6)) AS bucket,
             "resultStatus",
             count(*)::bigint AS count
      FROM "MCPToolInvocation"
      WHERE "createdAt" >= ${start}
        AND (${wsFilter}::text IS NULL OR "workspaceId" = ${wsFilter})
        AND (${vFilter}::text IS NULL OR "assistantVendor" = ${vFilter})
        AND (${uFilter}::text IS NULL OR "userId" = ${uFilter})
      GROUP BY bucket, "resultStatus"
      ORDER BY bucket ASC
    `;
  }

  // Group rows by bucket timestamp
  const byBucket = new Map<string, TimeseriesBucket>();
  for (const r of rows) {
    const k = r.bucket.toISOString();
    let b = byBucket.get(k);
    if (!b) {
      b = {
        bucket: k,
        ok: 0,
        error: 0,
        rate_limited: 0,
        forbidden: 0,
        insufficient_scope: 0,
        total: 0,
      };
      byBucket.set(k, b);
    }
    const n = Number(r.count);
    switch (r.resultStatus) {
      case "ok":
        b.ok += n;
        break;
      case "error":
        b.error += n;
        break;
      case "rate_limited":
        b.rate_limited += n;
        break;
      case "forbidden":
        b.forbidden += n;
        break;
      case "insufficient_scope":
        b.insufficient_scope += n;
        break;
    }
    b.total += n;
  }

  // Zero-fill every expected slot
  const slotMs =
    unit === "hour" ? 3600e3 : unit === "day" ? 86400e3 : 6 * 3600e3;
  const snapStart = snapBucket(start, unit);
  const snapEnd = snapBucket(now, unit);
  const buckets: TimeseriesBucket[] = [];
  for (let t = snapStart.getTime(); t <= snapEnd.getTime(); t += slotMs) {
    const iso = new Date(t).toISOString();
    buckets.push(
      byBucket.get(iso) ?? {
        bucket: iso,
        ok: 0,
        error: 0,
        rate_limited: 0,
        forbidden: 0,
        insufficient_scope: 0,
        total: 0,
      },
    );
  }

  const payload: TimeseriesResponse = {
    range: {
      label: filters.range,
      start: start.toISOString(),
      end: now.toISOString(),
    },
    appliedFilters: {
      workspaceId: filters.workspaceId ?? null,
      vendor: filters.vendor ?? null,
      userId: filters.userId ?? null,
    },
    bucketUnit: unit,
    buckets,
  };

  timeseriesCache.set(key, { ts: Date.now(), payload });
  return payload;
}

function snapBucket(d: Date, unit: "hour" | "6hour" | "day"): Date {
  const c = new Date(d);
  c.setUTCMinutes(0, 0, 0);
  if (unit === "hour") return c;
  if (unit === "day") {
    c.setUTCHours(0);
    return c;
  }
  // 6hour: snap to nearest 6-hour boundary (0, 6, 12, 18 UTC)
  c.setUTCHours(c.getUTCHours() - (c.getUTCHours() % 6));
  return c;
}
