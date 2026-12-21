"use client";

import { useState } from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from "recharts";
import type { DataTableApiInsights, DataTableApiInsightsWindow } from "@axon/shared-types";
import { useDataTableApiInsights } from "../../hooks/useDataTableApis";

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  fontSize: 12,
};

type ApiInsightsSectionProps = {
  apiId: string;
};

const WINDOWS: DataTableApiInsightsWindow[] = ["1h", "24h", "7d"];

function formatBucketLabel(iso: string, window: DataTableApiInsightsWindow): string {
  const d = new Date(iso);
  if (window === "1h") {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit" });
}

/** Best-effort URL-decode for display; falls back to the raw string. */
function decodeQuery(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function InsightsBody({ data }: { data: DataTableApiInsights }) {
  const chartData = data.timeseries.map((row) => ({
    t: formatBucketLabel(row.t, data.window),
    ok: row.ok,
    denied: row.denied,
    throttled: row.throttled,
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 text-xs">
        <span className="text-text-muted">
          Total <span className="text-text font-medium">{data.totals.total.toLocaleString()}</span>
        </span>
        <span className="text-text-muted">
          OK <span className="text-success font-medium">{data.totals.ok.toLocaleString()}</span>
        </span>
        <span className="text-text-muted">
          Denied{" "}
          <span className="text-warning font-medium">{data.totals.denied.toLocaleString()}</span>
        </span>
        <span className="text-text-muted">
          Throttled{" "}
          <span className="text-danger font-medium">{data.totals.throttled.toLocaleString()}</span>
        </span>
        <span className="text-text-muted">
          Not found{" "}
          <span className="text-text font-medium">{data.totals.not_found.toLocaleString()}</span>
        </span>
      </div>

      {data.scanCapped ? (
        <p className="text-xs text-text-muted">
          Showing the most recent 50,000 log rows in this window; totals may be understated.
        </p>
      ) : null}

      <div className="border border-border rounded-md p-3 bg-surface" role="img" aria-label="Request outcomes over time">
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
            <XAxis
              dataKey="t"
              tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
              stroke="var(--color-border)"
              interval="preserveStartEnd"
            />
            <YAxis
              allowDecimals={false}
              tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
              stroke="var(--color-border)"
            />
            <Tooltip contentStyle={TOOLTIP_STYLE} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Area
              type="monotone"
              dataKey="ok"
              name="OK"
              stackId="1"
              stroke="var(--color-success)"
              fill="var(--color-success)"
              fillOpacity={0.35}
            />
            <Area
              type="monotone"
              dataKey="denied"
              name="Denied"
              stackId="1"
              stroke="var(--color-warning)"
              fill="var(--color-warning)"
              fillOpacity={0.35}
            />
            <Area
              type="monotone"
              dataKey="throttled"
              name="Throttled"
              stackId="1"
              stroke="var(--color-danger)"
              fill="var(--color-danger)"
              fillOpacity={0.35}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h4 className="text-xs font-medium text-text mb-2">Top IPs</h4>
          <div className="border border-border rounded-md overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-surface-2 text-text-muted">
                <tr>
                  <th scope="col" className="text-left px-2 py-1.5 font-medium">
                    IP
                  </th>
                  <th scope="col" className="text-left px-2 py-1.5 font-medium">
                    Count
                  </th>
                  <th scope="col" className="text-left px-2 py-1.5 font-medium">
                    Outcomes
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.byIp.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-2 py-2 text-text-muted">
                      No requests in this window.
                    </td>
                  </tr>
                ) : (
                  data.byIp.map((row) => (
                    <tr key={row.ip}>
                      <td className="px-2 py-1.5 font-mono text-text">{row.ip}</td>
                      <td className="px-2 py-1.5 text-text">{row.count}</td>
                      <td className="px-2 py-1.5 text-text-muted">
                        ok {row.outcomes.ok}, denied {row.outcomes.denied}, throttled{" "}
                        {row.outcomes.throttled}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <h4 className="text-xs font-medium text-text mb-2">Top user agents</h4>
          <div className="border border-border rounded-md overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-surface-2 text-text-muted">
                <tr>
                  <th scope="col" className="text-left px-2 py-1.5 font-medium">
                    User agent
                  </th>
                  <th scope="col" className="text-left px-2 py-1.5 font-medium">
                    Count
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.byUserAgent.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-2 py-2 text-text-muted">
                      No requests in this window.
                    </td>
                  </tr>
                ) : (
                  data.byUserAgent.map((row) => (
                    <tr key={row.userAgent}>
                      <td className="px-2 py-1.5 text-text break-all">{row.userAgent}</td>
                      <td className="px-2 py-1.5 text-text whitespace-nowrap">{row.count}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div>
        <h4 className="text-xs font-medium text-text mb-2">Top filters (query)</h4>
        <div className="border border-border rounded-md overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-surface-2 text-text-muted">
              <tr>
                <th scope="col" className="text-left px-2 py-1.5 font-medium">
                  Query
                </th>
                <th scope="col" className="text-left px-2 py-1.5 font-medium whitespace-nowrap">
                  Count
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.byQuery.length === 0 ? (
                <tr>
                  <td colSpan={2} className="px-2 py-2 text-text-muted">
                    No filtered reads in this window.
                  </td>
                </tr>
              ) : (
                data.byQuery.map((row) => (
                  <tr key={row.query}>
                    <td className="px-2 py-1.5 font-mono text-text break-all">
                      {decodeQuery(row.query)}
                    </td>
                    <td className="px-2 py-1.5 text-text whitespace-nowrap">{row.count}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function ApiInsightsSection({ apiId }: ApiInsightsSectionProps) {
  const [window, setWindow] = useState<DataTableApiInsightsWindow>("24h");
  const insights = useDataTableApiInsights(apiId, window);

  return (
    <div className="border-t border-border pt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-text">Request insights</h3>
        <div
          className="inline-flex rounded-md border border-border overflow-hidden"
          role="group"
          aria-label="Insights time window"
        >
          {WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={window === w}
              onClick={() => setWindow(w)}
              className={`px-2.5 py-1 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                window === w
                  ? "bg-accent text-white"
                  : "bg-surface text-text-muted hover:text-text hover:bg-surface-2"
              }`}
            >
              {w}
            </button>
          ))}
        </div>
      </div>

      {insights.isLoading ? (
        <p className="text-xs text-text-muted">Loading insights…</p>
      ) : insights.isError ? (
        <p className="text-xs text-danger">Insights unavailable — owner or workspace admin only.</p>
      ) : insights.data ? (
        <InsightsBody data={insights.data} />
      ) : null}
    </div>
  );
}
