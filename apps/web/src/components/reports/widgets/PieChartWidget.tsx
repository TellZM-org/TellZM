"use client";

import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  Legend,
} from "recharts";
import { ChartBox } from "./ChartBox";

type PieChartWidgetProps = {
  series: Array<{ label: string; value: number; color?: string }>;
};

const PALETTE = [
  "var(--color-accent)",
  "var(--color-success)",
  "var(--color-warning)",
  "var(--color-danger)",
  "var(--color-info)",
  "#A78BFA",
  "#F472B6",
  "#34D399",
];

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  fontSize: 12,
};

export function PieChartWidget({ series }: PieChartWidgetProps) {
  if (series.length === 0) {
    return (
      <div className="h-[280px] flex items-center justify-center text-xs text-text-muted">
        No data available.
      </div>
    );
  }

  const total = series.reduce((sum, s) => sum + s.value, 0);

  return (
    <ChartBox>
      <PieChart>
        <Pie
          data={series}
          dataKey="value"
          nameKey="label"
          cx="50%"
          cy="50%"
          outerRadius="70%"
          innerRadius="35%"
          strokeWidth={1}
          stroke="var(--color-bg)"
          label={({ label, value }: { label: string; value: number }) =>
            `${label} (${total > 0 ? Math.round((value / total) * 100) : 0}%)`
          }
          labelLine={{ stroke: "var(--color-text-muted)" }}
        >
          {series.map((entry, i) => (
            <Cell key={i} fill={entry.color ?? PALETTE[i % PALETTE.length]} />
          ))}
        </Pie>
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        <Legend
          wrapperStyle={{ fontSize: 11, color: "var(--color-text-muted)" }}
        />
      </PieChart>
    </ChartBox>
  );
}
