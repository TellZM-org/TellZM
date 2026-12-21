"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import Link from "next/link";
import {
  Loader2,
  Bot,
  Activity,
  AlertCircle,
  Zap,
  RefreshCw,
  Gauge,
  PlugZap,
  TrendingUp,
  TrendingDown,
  ArrowRight,
} from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  BarChart,
  Bar,
  Cell,
} from "recharts";
import { api } from "../../../../../src/lib/api-client";
import type { StatsOverviewResponse, TimeseriesResponse, Range } from "./types";

const RANGES: Range[] = ["24h", "7d", "30d"];

const STATUS_COLORS: Record<string, string> = {
  ok: "#34D399",
  error: "#F87171",
  rate_limited: "#FBBF24",
  forbidden: "#FB923C",
  insufficient_scope: "#60A5FA",
};

const STATUS_KEYS = ["ok", "error", "rate_limited", "forbidden", "insufficient_scope"] as const;

function buildQuery(filters: {
  range: Range;
  workspaceId: string;
  vendor: string;
  userId: string;
}): string {
  const p = new URLSearchParams();
  p.set("range", filters.range);
  if (filters.workspaceId) p.set("workspaceId", filters.workspaceId);
  if (filters.vendor) p.set("vendor", filters.vendor);
  if (filters.userId) p.set("userId", filters.userId);
  return p.toString();
}

function relativeTime(from: number): string {
  const diffMs = Date.now() - from;
  const s = Math.floor(diffMs / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

function formatBucketLabel(iso: string, unit: "hour" | "6hour" | "day"): string {
  const d = new Date(iso);
  if (unit === "day") {
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
  });
}

export default function McpStatsPage() {
  const [filters, setFilters] = useState<{
    range: Range;
    workspaceId: string;
    vendor: string;
    userId: string;
  }>({
    range: "24h",
    workspaceId: "",
    vendor: "",
    userId: "",
  });

  const [overview, setOverview] = useState<StatsOverviewResponse | null>(null);
  const [timeseries, setTimeseries] = useState<TimeseriesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number>(Date.now());
  const [, forceTick] = useState(0);

  const queryString = useMemo(() => buildQuery(filters), [filters]);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, ts] = await Promise.all([
        api.get<StatsOverviewResponse>(`/admin/mcp/stats/overview?${queryString}`),
        api.get<TimeseriesResponse>(`/admin/mcp/stats/timeseries?${queryString}`),
      ]);
      setOverview(ov);
      setTimeseries(ts);
      setLastRefreshedAt(Date.now());
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  // Tick for "last refreshed N seconds ago" label
  useEffect(() => {
    const id = setInterval(() => forceTick((n) => n + 1), 5_000);
    return () => clearInterval(id);
  }, []);

  const vendorOptions = useMemo(
    () =>
      Array.from(new Set((overview?.topVendors ?? []).map((v) => v.vendor))).filter(
        Boolean,
      ),
    [overview],
  );

  const chartData = useMemo(() => {
    if (!timeseries) return [];
    return timeseries.buckets.map((b) => ({
      label: formatBucketLabel(b.bucket, timeseries.bucketUnit),
      bucket: b.bucket,
      ok: b.ok,
      error: b.error,
      rate_limited: b.rate_limited,
      forbidden: b.forbidden,
      insufficient_scope: b.insufficient_scope,
    }));
  }, [timeseries]);

  const errorRateHigh = (overview?.counters.errorRatePct ?? 0) > 10;

  return (
    <div className="p-8 max-w-7xl">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-semibold text-text flex items-center gap-2">
            <Bot size={20} className="text-accent" /> MCP Stats
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Aggregated usage for the TellZM MCP connector. Updated {relativeTime(lastRefreshedAt)}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchAll()}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors disabled:opacity-50"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-2 mb-6 p-3 border border-border rounded-lg bg-surface">
        <div className="inline-flex rounded-md border border-border overflow-hidden">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setFilters((f) => ({ ...f, range: r }))}
              className={`px-3 py-1.5 text-sm ${
                filters.range === r
                  ? "bg-accent text-white"
                  : "bg-bg text-text-muted hover:text-text"
              }`}
            >
              {r}
            </button>
          ))}
        </div>

        <select
          value={filters.vendor}
          onChange={(e) => setFilters((f) => ({ ...f, vendor: e.target.value }))}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent"
        >
          <option value="">All vendors</option>
          {vendorOptions.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>

        <input
          type="text"
          placeholder="Workspace ID"
          value={filters.workspaceId}
          onChange={(e) => setFilters((f) => ({ ...f, workspaceId: e.target.value }))}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent w-[180px]"
        />
        <input
          type="text"
          placeholder="User ID"
          value={filters.userId}
          onChange={(e) => setFilters((f) => ({ ...f, userId: e.target.value }))}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent w-[180px]"
        />
        {(filters.workspaceId || filters.vendor || filters.userId) && (
          <button
            type="button"
            onClick={() =>
              setFilters((f) => ({ ...f, workspaceId: "", vendor: "", userId: "" }))
            }
            className="px-2 py-1.5 text-xs text-text-muted hover:text-text"
          >
            Clear
          </button>
        )}
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
        <StatCard
          icon={PlugZap}
          label="Active connections"
          value={overview?.counters.activeConnections ?? 0}
        />
        <StatCard
          icon={Activity}
          label="Total calls"
          value={overview?.counters.totalCalls ?? 0}
          trend={overview?.trends.totalCalls.deltaPct}
        />
        <StatCard
          icon={AlertCircle}
          label="Error rate"
          value={`${overview?.counters.errorRatePct ?? 0}%`}
          highlight={errorRateHigh}
          subtitle={`${overview?.counters.errorCalls ?? 0} errors`}
        />
        <StatCard
          icon={Gauge}
          label="p95 latency"
          value={`${overview?.counters.p95LatencyMs ?? 0}ms`}
          trend={overview?.trends.p95LatencyMs.deltaPct}
          trendInverted
        />
        <StatCard
          icon={Zap}
          label="Rate-limited"
          value={overview?.counters.rateLimitedCalls ?? 0}
        />
        <StatCard
          icon={Bot}
          label="New connections"
          value={overview?.counters.newConnections ?? 0}
        />
      </div>

      {/* Time series chart */}
      <div className="border border-border rounded-xl p-4 bg-surface mb-6">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-semibold text-text">Call volume by status</h2>
          <div className="text-xs text-text-muted">
            {timeseries?.bucketUnit === "hour"
              ? "Hourly buckets"
              : timeseries?.bucketUnit === "day"
                ? "Daily buckets"
                : "6-hour buckets"}
          </div>
        </div>
        <div className="h-[240px]">
          {chartData.length === 0 && !loading ? (
            <div className="h-full flex items-center justify-center text-sm text-text-muted">
              No activity in this range.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#2E2E2E" />
                <XAxis dataKey="label" stroke="#888884" fontSize={11} tickLine={false} />
                <YAxis stroke="#888884" fontSize={11} tickLine={false} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#1A1A1A",
                    border: "1px solid #2E2E2E",
                    borderRadius: "8px",
                    fontSize: "12px",
                  }}
                  labelStyle={{ color: "#F2F2F0" }}
                />
                {STATUS_KEYS.map((status) => (
                  <Area
                    key={status}
                    type="monotone"
                    dataKey={status}
                    stackId="1"
                    stroke={STATUS_COLORS[status]}
                    fill={STATUS_COLORS[status]}
                    fillOpacity={0.7}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Top breakdowns */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <BreakdownCard
          title="Top vendors"
          items={
            overview?.topVendors.map((v) => ({
              label: v.vendor,
              count: v.count,
              href: `/admin/mcp/audit?vendor=${encodeURIComponent(v.vendor)}`,
            })) ?? []
          }
        />
        <BreakdownCard
          title="Top tools"
          items={
            overview?.topTools.map((t) => ({
              label: t.toolName,
              count: t.count,
              href: `/admin/mcp/audit?toolName=${encodeURIComponent(t.toolName)}`,
            })) ?? []
          }
        />
        <BreakdownCard
          title="Top users"
          items={
            overview?.topUsers.map((u) => ({
              label: u.name ?? u.email ?? u.userId,
              muted: !u.name && !u.email,
              count: u.count,
              href: `/admin/mcp/audit?userId=${encodeURIComponent(u.userId)}`,
            })) ?? []
          }
        />
        <BreakdownCard
          title="Top workspaces"
          items={
            overview?.topWorkspaces.map((w) => ({
              label: w.name ?? w.slug ?? w.workspaceId,
              muted: !w.name && !w.slug,
              count: w.count,
              href: `/admin/mcp/audit?workspaceId=${encodeURIComponent(w.workspaceId)}`,
            })) ?? []
          }
        />
      </div>

      {/* Latency table */}
      <div className="border border-border rounded-xl overflow-hidden bg-surface mb-6">
        <div className="px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold text-text">Latency by tool</h2>
          <p className="text-xs text-text-muted mt-0.5">
            Percentiles computed across the most recent 500 calls per tool.
          </p>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
              <th className="px-4 py-2">Tool</th>
              <th className="px-4 py-2 text-right">Calls</th>
              <th className="px-4 py-2 text-right">p50</th>
              <th className="px-4 py-2 text-right">p95</th>
              <th className="px-4 py-2 text-right">p99</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {(overview?.latencyByTool ?? []).length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-xs text-text-muted">
                  No call data yet.
                </td>
              </tr>
            ) : (
              overview?.latencyByTool.map((row) => {
                const slow = row.p95Ms > 2000;
                return (
                  <tr
                    key={row.toolName}
                    className="border-t border-border hover:bg-surface-2/30"
                  >
                    <td className="px-4 py-2">
                      <code className="text-xs font-mono text-accent">{row.toolName}</code>
                    </td>
                    <td className="px-4 py-2 text-right text-xs text-text tabular-nums">
                      {row.count.toLocaleString()}
                    </td>
                    <td className="px-4 py-2 text-right text-xs text-text tabular-nums">
                      {row.p50Ms}ms
                    </td>
                    <td
                      className={`px-4 py-2 text-right text-xs tabular-nums ${slow ? "text-danger font-semibold" : "text-text"}`}
                    >
                      {row.p95Ms}ms
                    </td>
                    <td className="px-4 py-2 text-right text-xs text-text tabular-nums">
                      {row.p99Ms}ms
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Link
                        href={`/admin/mcp/audit?toolName=${encodeURIComponent(row.toolName)}`}
                        className="text-accent hover:text-accent-hover"
                      >
                        <ArrowRight size={14} />
                      </Link>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Error breakdown */}
      <div className="border border-border rounded-xl overflow-hidden bg-surface">
        <div className="px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold text-text">Error breakdown</h2>
          <p className="text-xs text-text-muted mt-0.5">
            Grouped by error code. Click through to the audit log pre-filtered to errors.
          </p>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
              <th className="px-4 py-2">Error code</th>
              <th className="px-4 py-2 text-right">Count</th>
              <th className="px-4 py-2 text-right">% of errors</th>
              <th className="px-4 py-2">Last seen</th>
              <th className="px-4 py-2">Sample tool</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {(overview?.errorBreakdown ?? []).length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-xs text-text-muted">
                  No errors in this range.
                </td>
              </tr>
            ) : (
              overview?.errorBreakdown.map((row) => (
                <tr
                  key={row.errorCode}
                  className="border-t border-border hover:bg-surface-2/30"
                >
                  <td className="px-4 py-2">
                    <code className="text-xs font-mono text-danger">{row.errorCode}</code>
                  </td>
                  <td className="px-4 py-2 text-right text-xs text-text tabular-nums">
                    {row.count.toLocaleString()}
                  </td>
                  <td className="px-4 py-2 text-right text-xs text-text-muted tabular-nums">
                    {row.pctOfErrors}%
                  </td>
                  <td className="px-4 py-2 text-xs text-text-muted whitespace-nowrap">
                    {new Date(row.lastSeenAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-2">
                    <code className="text-xs font-mono text-text-muted">
                      {row.sampleToolName || "—"}
                    </code>
                  </td>
                  <td className="px-4 py-2 text-right">
                    <Link
                      href={`/admin/mcp/audit?resultStatus=error`}
                      className="text-accent hover:text-accent-hover"
                    >
                      <ArrowRight size={14} />
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {loading && !overview && (
        <div className="mt-6 flex justify-center">
          <Loader2 size={24} className="animate-spin text-text-muted" />
        </div>
      )}
    </div>
  );
}

// ─── components ────────────────────────────────────────

function StatCard({
  icon: Icon,
  label,
  value,
  subtitle,
  trend,
  trendInverted,
  highlight,
}: {
  icon: typeof Bot;
  label: string;
  value: number | string;
  subtitle?: string;
  trend?: number;
  trendInverted?: boolean;
  highlight?: boolean;
}) {
  const trendUp = (trend ?? 0) > 0;
  const trendBad = trendInverted ? trendUp : !trendUp && (trend ?? 0) !== 0;
  const showTrend = trend !== undefined && trend !== 0;
  return (
    <div
      className={`border rounded-xl p-3 bg-surface ${
        highlight ? "border-danger/50 bg-danger/5" : "border-border"
      }`}
    >
      <div className="flex items-center gap-1.5 text-xs text-text-muted uppercase tracking-wider">
        <Icon size={12} className={highlight ? "text-danger" : ""} />
        {label}
      </div>
      <div
        className={`text-2xl font-semibold mt-1 tabular-nums ${
          highlight ? "text-danger" : "text-text"
        }`}
      >
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
      <div className="flex items-center gap-1 mt-0.5 min-h-[14px]">
        {showTrend && (
          <span
            className={`text-[11px] flex items-center gap-0.5 ${
              trendBad ? "text-danger" : "text-success"
            }`}
          >
            {trendUp ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
            {Math.abs(trend ?? 0).toFixed(1)}%
          </span>
        )}
        {subtitle && (
          <span className="text-[11px] text-text-muted truncate">{subtitle}</span>
        )}
      </div>
    </div>
  );
}

function BreakdownCard({
  title,
  items,
}: {
  title: string;
  items: Array<{ label: string; count: number; href: string; muted?: boolean }>;
}) {
  const max = Math.max(1, ...items.map((i) => i.count));
  return (
    <div className="border border-border rounded-xl p-4 bg-surface">
      <h3 className="text-sm font-semibold text-text mb-3">{title}</h3>
      {items.length === 0 ? (
        <div className="text-xs text-text-muted py-4 text-center">No data.</div>
      ) : (
        <div className="h-[200px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={items}
              layout="vertical"
              margin={{ top: 0, right: 30, left: 0, bottom: 0 }}
            >
              <XAxis type="number" hide />
              <YAxis
                type="category"
                dataKey="label"
                width={120}
                stroke="#888884"
                fontSize={11}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#1A1A1A",
                  border: "1px solid #2E2E2E",
                  borderRadius: "8px",
                  fontSize: "12px",
                }}
              />
              <Bar dataKey="count" radius={[0, 4, 4, 0]}>
                {items.map((item, idx) => (
                  <Cell
                    key={idx}
                    fill={item.muted ? "#888884" : "#7C6FF7"}
                    opacity={0.4 + (0.6 * item.count) / max}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="mt-2 space-y-1 max-h-[140px] overflow-auto">
        {items.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`flex items-center justify-between text-xs no-underline hover:bg-surface-2 px-2 py-1 rounded ${
              item.muted ? "text-text-muted" : "text-text"
            }`}
          >
            <span className="truncate max-w-[180px]">{item.label}</span>
            <span className="tabular-nums">{item.count.toLocaleString()}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
