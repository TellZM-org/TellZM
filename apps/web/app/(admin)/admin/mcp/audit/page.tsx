"use client";

import { useState, useEffect, useMemo, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, Bot, Activity, AlertCircle, Zap, RefreshCw } from "lucide-react";
import { api } from "../../../../../src/lib/api-client";

type StatsResponse = {
  totals: {
    totalConnections: number;
    activeConnections: number;
    last24hCalls: number;
    last24hErrors: number;
    last7dCalls: number;
  };
  byVendor: Array<{ vendor: string; count: number }>;
  byTool: Array<{ toolName: string; count: number }>;
  byStatus: Array<{ status: string; count: number }>;
};

type AuditRow = {
  id: string;
  connectionId: string;
  user: { id: string; name: string | null; email: string | null };
  workspace: { id: string; name: string | null; slug: string | null };
  assistantVendor: string;
  toolName: string;
  paramsSummary: unknown;
  resultStatus: string;
  errorCode: string | null;
  durationMs: number;
  createdAt: string;
};

type AuditResponse = {
  items: AuditRow[];
  nextCursor: string | null;
};

const STATUS_COLORS: Record<string, string> = {
  ok: "text-success bg-success/10 border-success/30",
  error: "text-danger bg-danger/10 border-danger/30",
  forbidden: "text-warning bg-warning/10 border-warning/30",
  rate_limited: "text-warning bg-warning/10 border-warning/30",
  insufficient_scope: "text-warning bg-warning/10 border-warning/30",
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString();
}

function McpAuditContent() {
  const searchParams = useSearchParams();
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [filters, setFilters] = useState({
    vendor: searchParams.get("vendor") ?? "",
    toolName: searchParams.get("toolName") ?? "",
    resultStatus: searchParams.get("resultStatus") ?? "",
    userId: searchParams.get("userId") ?? "",
    workspaceId: searchParams.get("workspaceId") ?? "",
  });

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    if (filters.vendor) p.set("vendor", filters.vendor);
    if (filters.toolName) p.set("toolName", filters.toolName);
    if (filters.resultStatus) p.set("resultStatus", filters.resultStatus);
    if (filters.userId) p.set("userId", filters.userId);
    if (filters.workspaceId) p.set("workspaceId", filters.workspaceId);
    p.set("limit", "100");
    return p.toString();
  }, [filters]);

  const fetchAll = async () => {
    setLoading(true);
    try {
      const [statsData, auditData] = await Promise.all([
        api.get<StatsResponse>("/admin/mcp/stats"),
        api.get<AuditResponse>(`/admin/mcp/audit?${queryString}`),
      ]);
      setStats(statsData);
      setRows(auditData.items);
      setNextCursor(auditData.nextCursor);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const data = await api.get<AuditResponse>(
        `/admin/mcp/audit?${queryString}&cursor=${encodeURIComponent(nextCursor)}`,
      );
      setRows((prev) => [...prev, ...data.items]);
      setNextCursor(data.nextCursor);
    } catch {
      // ignore
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryString]);

  const vendorOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...(stats?.byVendor.map((v) => v.vendor) ?? []),
          ...rows.map((r) => r.assistantVendor),
        ]),
      ).filter(Boolean),
    [stats, rows],
  );
  const toolOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...(stats?.byTool.map((t) => t.toolName) ?? []),
          ...rows.map((r) => r.toolName),
        ]),
      ).filter(Boolean),
    [stats, rows],
  );

  const activeFilterCount =
    (filters.vendor ? 1 : 0) +
    (filters.toolName ? 1 : 0) +
    (filters.resultStatus ? 1 : 0) +
    (filters.userId ? 1 : 0) +
    (filters.workspaceId ? 1 : 0);

  return (
    <div className="p-8 max-w-6xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-semibold text-text flex items-center gap-2">
            <Bot size={20} className="text-accent" /> MCP Audit log
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Every tool call every AI assistant has made through the TellZM MCP surface.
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

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-6">
        <StatCard
          icon={Bot}
          label="Active connections"
          value={stats?.totals.activeConnections ?? 0}
          subtitle={`${stats?.totals.totalConnections ?? 0} total`}
        />
        <StatCard
          icon={Activity}
          label="Calls (24h)"
          value={stats?.totals.last24hCalls ?? 0}
          subtitle={`${stats?.totals.last7dCalls ?? 0} this week`}
        />
        <StatCard
          icon={AlertCircle}
          label="Errors (24h)"
          value={stats?.totals.last24hErrors ?? 0}
          color="text-danger"
          subtitle={
            stats && stats.totals.last24hCalls > 0
              ? `${Math.round((stats.totals.last24hErrors / stats.totals.last24hCalls) * 100)}% error rate`
              : undefined
          }
        />
        <StatCard
          icon={Zap}
          label="Top assistant"
          value={stats?.byVendor[0]?.count ?? 0}
          subtitle={stats?.byVendor[0]?.vendor ?? "—"}
        />
        <StatCard
          icon={Bot}
          label="Top tool"
          value={stats?.byTool[0]?.count ?? 0}
          subtitle={stats?.byTool[0]?.toolName ?? "—"}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-4 p-3 border border-border rounded-lg bg-surface">
        <select
          value={filters.vendor}
          onChange={(e) => setFilters((f) => ({ ...f, vendor: e.target.value }))}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent"
        >
          <option value="">Any vendor</option>
          {vendorOptions.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <select
          value={filters.toolName}
          onChange={(e) => setFilters((f) => ({ ...f, toolName: e.target.value }))}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent max-w-[220px]"
        >
          <option value="">Any tool</option>
          {toolOptions.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select
          value={filters.resultStatus}
          onChange={(e) => setFilters((f) => ({ ...f, resultStatus: e.target.value }))}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent"
        >
          <option value="">Any status</option>
          <option value="ok">ok</option>
          <option value="error">error</option>
          <option value="forbidden">forbidden</option>
          <option value="rate_limited">rate_limited</option>
          <option value="insufficient_scope">insufficient_scope</option>
        </select>
        {filters.userId && (
          <span className="px-2 py-1.5 text-xs bg-accent/10 text-accent rounded-md border border-accent/30">
            user: {filters.userId.slice(0, 10)}…
          </span>
        )}
        {filters.workspaceId && (
          <span className="px-2 py-1.5 text-xs bg-accent/10 text-accent rounded-md border border-accent/30">
            workspace: {filters.workspaceId.slice(0, 10)}…
          </span>
        )}
        {activeFilterCount > 0 && (
          <button
            type="button"
            onClick={() =>
              setFilters({
                vendor: "",
                toolName: "",
                resultStatus: "",
                userId: "",
                workspaceId: "",
              })
            }
            className="px-2 py-1.5 text-xs text-text-muted hover:text-text"
          >
            Clear filters
          </button>
        )}
        <div className="ml-auto text-xs text-text-muted">{rows.length} rows</div>
      </div>

      <div className="border border-border rounded-xl overflow-hidden bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
              <th className="px-3 py-2.5">When</th>
              <th className="px-3 py-2.5">Vendor</th>
              <th className="px-3 py-2.5">Tool</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">User</th>
              <th className="px-3 py-2.5">Workspace</th>
              <th className="px-3 py-2.5 text-right">Duration</th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center">
                  <Loader2 size={24} className="inline animate-spin text-text-muted" />
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-sm text-text-muted">
                  No tool invocations match the current filters.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="border-t border-border hover:bg-surface-2/30">
                  <td className="px-3 py-2 text-xs text-text-muted whitespace-nowrap">
                    {formatDate(r.createdAt)}
                  </td>
                  <td className="px-3 py-2 text-xs text-text capitalize">
                    {r.assistantVendor}
                  </td>
                  <td className="px-3 py-2">
                    <code className="text-xs font-mono text-accent">{r.toolName}</code>
                    {r.errorCode && (
                      <div className="text-[10px] text-danger mt-0.5">{r.errorCode}</div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase border ${
                        STATUS_COLORS[r.resultStatus] ??
                        "text-text-muted bg-surface-2 border-border"
                      }`}
                    >
                      {r.resultStatus}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-xs text-text min-w-0">
                    <div className="truncate max-w-[160px]">
                      {r.user.name ?? r.user.email ?? r.user.id}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-xs text-text-muted">
                    <div className="truncate max-w-[140px]">
                      {r.workspace.name ?? r.workspace.id}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-xs text-text-muted text-right tabular-nums">
                    {r.durationMs}ms
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        {nextCursor && !loading && (
          <div className="border-t border-border p-3 text-center">
            <button
              type="button"
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className="text-sm text-accent hover:text-accent-hover disabled:opacity-50"
            >
              {loadingMore ? "Loading..." : "Load more"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function McpAuditPage() {
  return (
    <Suspense
      fallback={
        <div className="p-8">
          <Loader2 size={24} className="inline animate-spin text-text-muted" />
        </div>
      }
    >
      <McpAuditContent />
    </Suspense>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  subtitle,
  color,
}: {
  icon: typeof Bot;
  label: string;
  value: number | string;
  subtitle?: string;
  color?: string;
}) {
  return (
    <div className="border border-border rounded-xl p-3 bg-surface">
      <div className="flex items-center gap-1.5 text-xs text-text-muted uppercase tracking-wider">
        <Icon size={12} className={color} />
        {label}
      </div>
      <div className={`text-2xl font-semibold mt-1 tabular-nums ${color ?? "text-text"}`}>
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
      {subtitle && <div className="text-[11px] text-text-muted mt-0.5 truncate">{subtitle}</div>}
    </div>
  );
}
