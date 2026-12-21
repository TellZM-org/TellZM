"use client";

import {
  ResponsiveContainer,
  AreaChart,
  Area,
} from "recharts";

type GoalTrackerWidgetProps = {
  current: number;
  target: number;
  percentage: number;
  burnUp: Array<{ x: string; y: number }>;
  velocity: number;
  label: string;
  projectedDate?: string;
};

export function GoalTrackerWidget({
  current,
  target,
  percentage,
  burnUp,
  velocity,
  label,
  projectedDate,
}: GoalTrackerWidgetProps) {
  const exceeded = percentage >= 100;
  const clampedPct = Math.min(percentage, 100);

  return (
    <div className="border border-border rounded-lg p-4 bg-surface">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <span className="text-sm font-medium text-text">{label}</span>
        {exceeded ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-success/20 text-success">
            Goal exceeded
          </span>
        ) : (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-accent/20 text-accent">
            {percentage.toFixed(0)}%
          </span>
        )}
      </div>

      {/* Progress bar */}
      <div className="w-full h-2 rounded-full bg-surface-2 overflow-hidden">
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: `${clampedPct}%`,
            backgroundColor: exceeded
              ? "var(--color-success)"
              : "var(--color-accent)",
          }}
        />
      </div>

      <div className="flex items-center justify-between mt-1 text-[10px] text-text-muted">
        <span>{current.toLocaleString()}</span>
        <span>{target.toLocaleString()}</span>
      </div>

      {/* Mini burn-up chart */}
      {burnUp.length > 1 && (
        <div className="mt-3 h-[40px]">
          <ResponsiveContainer width="100%" height={40}>
            <AreaChart data={burnUp}>
              <Area
                type="monotone"
                dataKey="y"
                stroke="var(--color-accent)"
                fill="var(--color-accent)"
                fillOpacity={0.15}
                strokeWidth={1.5}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Footer stats */}
      <div className="mt-2 flex flex-col gap-0.5 text-[11px] text-text-muted">
        <span>Velocity: {velocity.toFixed(1)} / day</span>
        {projectedDate && (
          <span>Projected: {projectedDate}</span>
        )}
      </div>
    </div>
  );
}
