"use client";

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from "recharts";
import { ChartBox } from "./ChartBox";

type Stack = {
  key: string;
  label: string;
  color?: string;
  values: number[];
};

type StackedBarWidgetProps = {
  categories: string[];
  stacks: Stack[];
};

const PALETTE = [
  "var(--color-accent)",
  "var(--color-success)",
  "var(--color-warning)",
  "var(--color-danger)",
  "var(--color-info)",
  "#A78BFA",
  "#F472B6",
];

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: 6,
  fontSize: 12,
};

function buildData(categories: string[], stacks: Stack[]) {
  return categories.map((name, i) => {
    const row: Record<string, unknown> = { name };
    for (const stack of stacks) {
      row[stack.key] = stack.values[i] ?? 0;
    }
    return row;
  });
}

function CustomTooltip({ active, payload, label }: any) {
  if (!active || !payload || payload.length === 0) return null;

  const total = payload.reduce(
    (sum: number, entry: any) => sum + (entry.value ?? 0),
    0,
  );

  return (
    <div
      style={{
        ...TOOLTIP_STYLE,
        padding: "8px 12px",
        color: "var(--color-text)",
      }}
    >
      <div style={{ fontWeight: 500, marginBottom: 4 }}>{label}</div>
      {payload.map((entry: any, i: number) => {
        const pct = total > 0 ? ((entry.value / total) * 100).toFixed(1) : "0.0";
        return (
          <div key={i} className="flex items-center gap-2 text-xs">
            <span
              className="inline-block w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: entry.color }}
            />
            <span className="text-text-muted">{entry.name}:</span>
            <span className="text-text font-medium">
              {entry.value} ({pct}%)
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function StackedBarWidget({ categories, stacks }: StackedBarWidgetProps) {
  if (categories.length === 0 || stacks.length === 0) {
    return (
      <div className="h-[260px] flex items-center justify-center text-xs text-text-muted">
        No data available.
      </div>
    );
  }

  const data = buildData(categories, stacks);

  return (
    <ChartBox>
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
        <XAxis
          dataKey="name"
          tick={{ fill: "var(--color-text-muted)", fontSize: 11 }}
          stroke="var(--color-border)"
        />
        <YAxis
          tick={{ fill: "var(--color-text-muted)", fontSize: 11 }}
          stroke="var(--color-border)"
        />
        <Tooltip content={<CustomTooltip />} cursor={{ fill: "rgba(255,255,255,0.04)" }} />
        <Legend wrapperStyle={{ fontSize: 11, color: "var(--color-text-muted)" }} />
        {stacks.map((stack, i) => (
          <Bar
            key={stack.key}
            dataKey={stack.key}
            name={stack.label}
            stackId="a"
            fill={stack.color ?? PALETTE[i % PALETTE.length]}
            radius={i === stacks.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]}
          />
        ))}
      </BarChart>
    </ChartBox>
  );
}
