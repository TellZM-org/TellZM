"use client";

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
  ReferenceLine,
} from "recharts";
import { ChartBox } from "./ChartBox";

type SeriesInput = {
  name: string;
  data: Array<{ x: string; y: number }>;
};

type LineChartWidgetProps = {
  series: SeriesInput[];
  targetLine?: number;
};

const PALETTE = [
  "var(--color-accent)",
  "var(--color-success)",
  "var(--color-warning)",
  "var(--color-danger)",
  "var(--color-info)",
  "#A78BFA",
  "#F472B6",
  "#FBBF24",
];

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  fontSize: 12,
};

function mergeSeriesData(series: SeriesInput[]): Array<Record<string, unknown>> {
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

export function LineChartWidget({ series, targetLine }: LineChartWidgetProps) {
  if (series.length === 0) {
    return (
      <div className="h-[260px] flex items-center justify-center text-xs text-text-muted">
        No data available.
      </div>
    );
  }

  const merged = mergeSeriesData(series);
  const hasRightAxis = series.length > 1;

  return (
    <ChartBox>
      <LineChart data={merged}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
        <XAxis
          dataKey="x"
          tick={{ fill: "var(--color-text-muted)", fontSize: 10 }}
          stroke="var(--color-border)"
          angle={-35}
          textAnchor="end"
          height={50}
          interval={0}
          tickFormatter={(val: string) => {
            if (!val || val.length < 10) return val;
            const d = new Date(val);
            if (isNaN(d.getTime())) return val;
            return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
          }}
        />
        {/* Left Y-axis for first series */}
        <YAxis
          yAxisId="left"
          tick={{ fill: PALETTE[0], fontSize: 10 }}
          stroke="var(--color-border)"
          tickFormatter={(val: number) => val >= 1000000 ? `${(val / 1000000).toFixed(1)}M` : val >= 1000 ? `${(val / 1000).toFixed(0)}K` : String(val)}
        />
        {/* Right Y-axis for second series */}
        {hasRightAxis && (
          <YAxis
            yAxisId="right"
            orientation="right"
            tick={{ fill: PALETTE[1], fontSize: 10 }}
            stroke="var(--color-border)"
            tickFormatter={(val: number) => val >= 1000000 ? `${(val / 1000000).toFixed(1)}M` : val >= 1000 ? `${(val / 1000).toFixed(0)}K` : String(val)}
          />
        )}
        <Tooltip
          contentStyle={TOOLTIP_STYLE}
          formatter={(value: number, name: string) => [
            value >= 1000000 ? `${(value / 1000000).toFixed(2)}M` : value.toLocaleString(),
            name,
          ]}
        />
        <Legend wrapperStyle={{ fontSize: 11, color: "var(--color-text-muted)" }} />
        {targetLine !== undefined && (
          <ReferenceLine
            yAxisId="left"
            y={targetLine}
            stroke="var(--color-warning)"
            strokeDasharray="6 3"
            label={{
              value: `Target: ${targetLine}`,
              fill: "var(--color-warning)",
              fontSize: 10,
              position: "insideTopRight",
            }}
          />
        )}
        {series.map((s, i) => (
          <Line
            key={s.name}
            type="monotone"
            dataKey={s.name}
            yAxisId={i === 0 || !hasRightAxis ? "left" : "right"}
            stroke={PALETTE[i % PALETTE.length]}
            strokeWidth={2}
            dot={{ r: 2, fill: PALETTE[i % PALETTE.length] }}
            activeDot={{ r: 4 }}
            connectNulls
          />
        ))}
      </LineChart>
    </ChartBox>
  );
}
