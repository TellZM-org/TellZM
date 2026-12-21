// Aggregated request insights for a Data Table API endpoint (owner/admin).

import type { PrismaClient } from "@prisma/client";
import type {
  DataTableApiInsights,
  DataTableApiInsightsWindow,
} from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { canManageDataTableApi } from "./data-table-api.service.js";

const SCAN_CAP = 50_000;
const TOP_N = 20;

const WINDOW_MS: Record<DataTableApiInsightsWindow, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

function bucketMs(window: DataTableApiInsightsWindow): number {
  return window === "1h" ? 5 * 60 * 1000 : 60 * 60 * 1000;
}

function emptyOutcomes() {
  return { ok: 0, denied: 0, throttled: 0, not_found: 0 };
}

function bumpOutcome(
  bucket: ReturnType<typeof emptyOutcomes>,
  outcome: string,
  delta: number,
): void {
  if (outcome === "ok") bucket.ok += delta;
  else if (outcome === "denied") bucket.denied += delta;
  else if (outcome === "throttled") bucket.throttled += delta;
  else if (outcome === "not_found") bucket.not_found += delta;
}

function bucketStart(at: Date, sizeMs: number): number {
  return Math.floor(at.getTime() / sizeMs) * sizeMs;
}

export async function getDataTableApiInsights(
  prisma: PrismaClient,
  userId: string,
  apiId: string,
  window: DataTableApiInsightsWindow,
): Promise<ServiceResult<DataTableApiInsights>> {
  const row = await prisma.dataTableApi.findFirst({
    where: { id: apiId, deletedAt: null },
    select: { id: true, workspaceId: true, createdById: true, tableId: true },
  });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const allowed = await canManageDataTableApi(prisma, userId, row);
  if (!allowed) {
    return {
      error: "FORBIDDEN",
      message: "Only the endpoint's owner or a workspace admin can view insights",
    };
  }

  const to = new Date();
  const from = new Date(to.getTime() - WINDOW_MS[window]);
  const sizeMs = bucketMs(window);

  const rows = await prisma.dataTableApiAccessLog.findMany({
    where: { apiId, at: { gte: from, lte: to } },
    orderBy: { at: "desc" },
    take: SCAN_CAP,
    select: { at: true, outcome: true, ip: true, userAgent: true, count: true, queryString: true },
  });

  const scanCapped = rows.length >= SCAN_CAP;

  const totals = { total: 0, ...emptyOutcomes() };
  const byIpMap = new Map<
    string,
    { count: number; outcomes: ReturnType<typeof emptyOutcomes> }
  >();
  const byUaMap = new Map<string, number>();
  const byQueryMap = new Map<string, number>();
  const seriesMap = new Map<number, ReturnType<typeof emptyOutcomes>>();

  for (const log of rows) {
    const n = log.count;
    totals.total += n;
    bumpOutcome(totals, log.outcome, n);

    const ipKey = log.ip ?? "(unknown)";
    const ipRow = byIpMap.get(ipKey) ?? { count: 0, outcomes: emptyOutcomes() };
    ipRow.count += n;
    bumpOutcome(ipRow.outcomes, log.outcome, n);
    byIpMap.set(ipKey, ipRow);

    const uaKey = log.userAgent?.trim() ? log.userAgent : "(unknown)";
    byUaMap.set(uaKey, (byUaMap.get(uaKey) ?? 0) + n);

    // Only rows that carry a query string contribute to the filter breakdown;
    // an empty query (unfiltered read) is grouped under "(no filter)".
    if (log.queryString !== null && log.queryString !== undefined) {
      const qKey = log.queryString.trim() ? log.queryString : "(no filter)";
      byQueryMap.set(qKey, (byQueryMap.get(qKey) ?? 0) + n);
    }

    const t0 = bucketStart(log.at, sizeMs);
    const seriesRow = seriesMap.get(t0) ?? emptyOutcomes();
    bumpOutcome(seriesRow, log.outcome, n);
    seriesMap.set(t0, seriesRow);
  }

  const byIp = [...byIpMap.entries()]
    .map(([ip, v]) => ({ ip, count: v.count, outcomes: v.outcomes }))
    .sort((a, b) => b.count - a.count)
    .slice(0, TOP_N);

  const byUserAgent = [...byUaMap.entries()]
    .map(([userAgent, count]) => ({ userAgent, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, TOP_N);

  const byQuery = [...byQueryMap.entries()]
    .map(([query, count]) => ({ query, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, TOP_N);

  const timeseries: DataTableApiInsights["timeseries"] = [];
  const startBucket = bucketStart(from, sizeMs);
  const endBucket = bucketStart(to, sizeMs);
  for (let t = startBucket; t <= endBucket; t += sizeMs) {
    const counts = seriesMap.get(t) ?? emptyOutcomes();
    timeseries.push({
      t: new Date(t).toISOString(),
      ok: counts.ok,
      denied: counts.denied,
      throttled: counts.throttled,
    });
  }

  return {
    data: {
      window,
      from: from.toISOString(),
      to: to.toISOString(),
      totals,
      byIp,
      byUserAgent,
      byQuery,
      timeseries,
      scanCapped,
    },
  };
}
