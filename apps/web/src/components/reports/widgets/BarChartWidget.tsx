"use client";

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Cell,
} from "recharts";
import { ChartBox } from "./ChartBox";

type BarChartWidgetProps = {
  series: Array<{ label: string; value: number; color?: string }>;
};

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  fontSize: 12,
};

export function BarChartWidget({ series }: BarChartWidgetProps) {
  if (series.length === 0) {
    return (
      <div className="h-[260px] flex items-center justify-center text-xs text-text-muted">
        No data available.
      </div>
    );
  }

  return (
    <ChartBox>
      <BarChart data={series}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
        <XAxis
          dataKey="label"
          interval={0}
          angle={-28}
          textAnchor="end"
          height={56}
          tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
          stroke="var(--color-border)"
          tickFormatter={(val: string) => (val.length > 14 ? `${val.slice(0, 13)}…` : val)}
        />
        <YAxis
          tick={{ fill: "var(--color-text-muted)", fontSize: 11 }}
          stroke="var(--color-border)"
        />
        <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "rgba(255,255,255,0.04)" }} />
        <Bar dataKey="value" radius={[4, 4, 0, 0]}>
          {series.map((entry, i) => (
            <Cell key={i} fill={entry.color ?? "var(--color-accent)"} />
          ))}
        </Bar>
      </BarChart>
    </ChartBox>
  );
}
