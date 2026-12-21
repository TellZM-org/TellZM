"use client";

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { ChartBox } from "./ChartBox";

type BurndownSeries = {
  name: string;
  data: Array<{ x: string; y: number }>;
};

type BurndownWidgetProps = {
  series: BurndownSeries[];
  totalTasks: number;
  completedTasks: number;
};

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  fontSize: 12,
};

function mergeData(series: BurndownSeries[]): Array<Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const s of series) {
    for (const pt of s.data) {
      const row = map.get(pt.x) ?? { x: pt.x };
      row[s.name] = pt.y;
      map.set(pt.x, row);
    }
  }
  return Array.from(map.values());
}

function formatDateTick(val: string): string {
  if (!val || val.length < 10) return val;
  const d = new Date(val);
  if (isNaN(d.getTime())) return val;
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return `${days[d.getDay()]} ${d.getDate()}`;
}

export function BurndownWidget({
  series,
  totalTasks,
  completedTasks,
}: BurndownWidgetProps) {
  if (series.length === 0) {
    return (
      <div className="h-[260px] flex items-center justify-center text-xs text-text-muted">
        No data available.
      </div>
    );
  }

  const merged = mergeData(series);
  const remaining = totalTasks - completedTasks;

  // First series = Remaining (solid, accent), second = Ideal (dashed, muted)
  const remainingName = series[0]?.name ?? "Remaining";
  const idealName = series[1]?.name ?? "Ideal";

  return (
    <ChartBox
      footer={
        <div className="mt-2 flex items-center gap-3 text-xs text-text-muted">
          <span>{totalTasks} total</span>
          <span className="text-border">&middot;</span>
          <span>{completedTasks} completed</span>
          <span className="text-border">&middot;</span>
          <span>{remaining} remaining</span>
        </div>
      }
    >
      <LineChart data={merged}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
        <XAxis
          dataKey="x"
          tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
          stroke="var(--color-border)"
          tickFormatter={formatDateTick}
        />
        <YAxis
          tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
          stroke="var(--color-border)"
        />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        <Line
          type="monotone"
          dataKey={remainingName}
          stroke="var(--color-accent)"
          strokeWidth={2}
          dot={{ r: 2, fill: "var(--color-accent)" }}
          activeDot={{ r: 4 }}
          connectNulls
        />
        {series.length > 1 && (
          <Line
            type="monotone"
            dataKey={idealName}
            stroke="var(--color-text-muted)"
            strokeWidth={2}
            strokeDasharray="6 3"
            dot={false}
            connectNulls
          />
        )}
      </LineChart>
    </ChartBox>
  );
}
