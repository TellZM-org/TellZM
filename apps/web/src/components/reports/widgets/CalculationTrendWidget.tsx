"use client";

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from "recharts";
import { ChartBox } from "./ChartBox";

type CalculationTrendWidgetProps = {
  series: Array<{
    name: string;
    data: Array<{ x: string; y: number }>;
  }>;
  targetLine?: number;
};

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  fontSize: 12,
};

export function CalculationTrendWidget({ series, targetLine }: CalculationTrendWidgetProps) {
  const primary = series[0];

  if (!primary || primary.data.length === 0) {
    return (
      <div className="h-[260px] flex items-center justify-center text-xs text-text-muted">
        No calculation data available.
      </div>
    );
  }

  return (
    <ChartBox
      heading={<div className="mb-1 text-xs font-medium uppercase tracking-wide text-text-muted">{primary.name}</div>}
    >
      <LineChart data={primary.data}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
        <XAxis
          dataKey="x"
          tick={{ fill: "var(--color-text-muted)", fontSize: 11 }}
          stroke="var(--color-border)"
        />
        <YAxis
          tick={{ fill: "var(--color-text-muted)", fontSize: 11 }}
          stroke="var(--color-border)"
        />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        {targetLine !== undefined && (
          <ReferenceLine
            y={targetLine}
            stroke="var(--color-danger)"
            strokeDasharray="8 4"
            label={{
              value: `Target: ${targetLine}`,
              fill: "var(--color-danger)",
              fontSize: 10,
              position: "insideTopRight",
            }}
          />
        )}
        <Line
          type="monotone"
          dataKey="y"
          name={primary.name}
          stroke="var(--color-accent)"
          strokeWidth={2}
          dot={{ r: 3, fill: "var(--color-accent)", stroke: "var(--color-surface)", strokeWidth: 2 }}
          connectNulls
        />
      </LineChart>
    </ChartBox>
  );
}
