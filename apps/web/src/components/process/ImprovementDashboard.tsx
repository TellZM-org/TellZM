"use client";

import {
  Activity,
  AlertTriangle,
  Clock,
  CheckCircle2,
  RotateCcw,
  TrendingUp,
} from "lucide-react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import type { ProcessDashboardData } from "../../hooks/useProcessTemplates";

const CATEGORY_LABELS: Record<string, string> = {
  MISSING_STEP: "Missing step",
  UNCLEAR_GUIDANCE: "Unclear guidance",
  WRONG_TEMPLATE: "Wrong template",
  DEPENDENCY_FAILED: "Dependency failed",
  EXTERNAL_DELAY: "External delay",
};

function formatDuration(seconds: number): string {
  if (seconds === 0) return "—";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  const hours = seconds / 3600;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

export function ImprovementDashboard({ data }: { data: ProcessDashboardData }) {
  const { current, trend, topFailureCategories, flaggedChecklistItems } = data;

  return (
    <div className="space-y-6">
      {/* Top tile row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Tile
          icon={<Activity size={14} />}
          label="Queue depth"
          value={current.queueDepth.toString()}
          accent="text-text"
        />
        <Tile
          icon={<AlertTriangle size={14} />}
          label="Overdue"
          value={current.overdueCount.toString()}
          accent={current.overdueCount > 0 ? "text-danger" : "text-text"}
        />
        <Tile
          icon={<CheckCircle2 size={14} />}
          label="SLA compliance"
          value={`${current.slaCompliancePct}%`}
          accent={
            current.slaCompliancePct >= 80
              ? "text-success"
              : current.slaCompliancePct >= 50
                ? "text-warning"
                : "text-danger"
          }
        />
        <Tile
          icon={<Clock size={14} />}
          label="Avg cycle time"
          value={formatDuration(current.avgCycleTimeSec)}
          accent="text-text"
        />
        <Tile
          icon={<RotateCcw size={14} />}
          label="Rework rate"
          value={`${Math.round(current.reworkRate * 100)}%`}
          accent={current.reworkRate < 0.1 ? "text-success" : current.reworkRate < 0.25 ? "text-warning" : "text-danger"}
        />
        <Tile
          icon={<AlertTriangle size={14} />}
          label="Error rate"
          value={`${Math.round(current.errorRate * 100)}%`}
          accent={current.errorRate < 0.05 ? "text-success" : current.errorRate < 0.15 ? "text-warning" : "text-danger"}
        />
        <Tile
          icon={<TrendingUp size={14} />}
          label="Process health"
          value={`${current.healthPct}%`}
          accent={current.healthPct >= 67 ? "text-success" : current.healthPct >= 34 ? "text-warning" : "text-danger"}
        />
      </div>

      {/* Trend charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <ChartCard title="Cycle time (avg seconds, last 30d)">
          {trend.length === 0 ? (
            <EmptyChart message="No completed instances yet — snapshots populate after the first daily rollup." />
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={trend}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                <XAxis
                  dataKey="date"
                  tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
                  stroke="var(--color-border)"
                />
                <YAxis
                  tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
                  stroke="var(--color-border)"
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--color-surface)",
                    border: "1px solid var(--color-border)",
                    borderRadius: 6,
                    fontSize: 12,
                  }}
                  formatter={(v: number) => formatDuration(v)}
                />
                <Line
                  type="monotone"
                  dataKey="avgCycleTimeSec"
                  stroke="var(--color-accent)"
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard title="Errors logged per day">
          {trend.length === 0 ? (
            <EmptyChart message="No errors logged yet." />
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={trend}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                <XAxis
                  dataKey="date"
                  tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
                  stroke="var(--color-border)"
                />
                <YAxis
                  tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
                  stroke="var(--color-border)"
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--color-surface)",
                    border: "1px solid var(--color-border)",
                    borderRadius: 6,
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="errorsLogged"
                  stroke="var(--color-danger)"
                  fill="var(--color-danger)"
                  fillOpacity={0.2}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard title="Top failure categories (last 30d)">
          {topFailureCategories.length === 0 ? (
            <EmptyChart message="No errors logged yet." />
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <BarChart
                data={topFailureCategories.map((c) => ({
                  ...c,
                  label: CATEGORY_LABELS[c.category] ?? c.category,
                }))}
                layout="vertical"
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                <XAxis
                  type="number"
                  tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
                  stroke="var(--color-border)"
                />
                <YAxis
                  dataKey="label"
                  type="category"
                  tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
                  width={120}
                  stroke="var(--color-border)"
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--color-surface)",
                    border: "1px solid var(--color-border)",
                    borderRadius: 6,
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="count" fill="var(--color-warning)" radius={[0, 3, 3, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard title="Flagged checklist items">
          {flaggedChecklistItems.length === 0 ? (
            <EmptyChart message="No items flagged as confusing." />
          ) : (
            <ul className="space-y-2 px-2">
              {flaggedChecklistItems.map((item) => (
                <li
                  key={item.itemId}
                  className="flex items-center justify-between gap-3 px-2 py-1.5 rounded border border-border bg-bg"
                >
                  <span className="text-sm text-text truncate flex-1">{item.text}</span>
                  <span className="text-xs text-warning font-medium tabular-nums shrink-0">
                    {item.flagCount} flag{item.flagCount === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </ChartCard>
      </div>
    </div>
  );
}

function Tile({
  icon,
  label,
  value,
  accent,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  accent: string;
}) {
  return (
    <div className="border border-border rounded p-3 bg-surface">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-text-muted mb-1.5">
        {icon}
        {label}
      </div>
      <div className={`text-xl font-semibold tabular-nums ${accent}`}>{value}</div>
    </div>
  );
}

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border border-border rounded p-4 bg-surface">
      <div className="text-xs font-medium text-text-muted uppercase tracking-wide mb-3">{title}</div>
      {children}
    </div>
  );
}

function EmptyChart({ message }: { message: string }) {
  return (
    <div className="h-[200px] flex items-center justify-center text-xs text-text-muted text-center px-4">
      {message}
    </div>
  );
}
