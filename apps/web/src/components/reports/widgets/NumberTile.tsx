"use client";

import { ArrowUp, ArrowDown, Minus } from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
} from "recharts";

type NumberTileProps = {
  value: number;
  label: string;
  trend?: { direction: "up" | "down" | "flat"; pct: number };
  sparkline?: number[];
  deltaPercent?: number | null;
  direction?: "up" | "down" | "flat" | "new";
};

export function NumberTile({
  value,
  label,
  trend,
  sparkline,
  deltaPercent,
  direction,
}: NumberTileProps) {
  const trendColor =
    trend?.direction === "up"
      ? "text-success"
      : trend?.direction === "down"
        ? "text-danger"
        : "text-text-muted";

  const TrendIcon =
    trend?.direction === "up"
      ? ArrowUp
      : trend?.direction === "down"
        ? ArrowDown
        : Minus;

  const deltaColor =
    direction === "up"
      ? "text-success"
      : direction === "down"
        ? "text-danger"
        : direction === "new"
          ? "text-info"
          : "text-text-muted";

  const DeltaIcon =
    direction === "up"
      ? ArrowUp
      : direction === "down"
        ? ArrowDown
        : direction === "new"
          ? null
          : Minus;

  const sparklineData = sparkline?.map((v, i) => ({ i, v }));

  return (
    <div className="border border-border rounded-lg p-4 bg-surface relative overflow-hidden">
      {/* Sparkline background */}
      {sparklineData && sparklineData.length > 1 && (
        <div className="absolute inset-0 opacity-20 pointer-events-none">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={sparklineData}>
              <Area
                type="monotone"
                dataKey="v"
                stroke="var(--color-accent)"
                fill="var(--color-accent)"
                fillOpacity={0.3}
                strokeWidth={1.5}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="relative">
        <div className="text-3xl font-bold tabular-nums text-text">
          {value.toLocaleString()}
        </div>
        <div className="text-sm text-text-muted mt-1">{label}</div>

        {/* Legacy trend prop */}
        {trend && (
          <div className={`flex items-center gap-1 mt-2 text-xs font-medium ${trendColor}`}>
            <TrendIcon size={12} />
            <span>{trend.pct.toFixed(1)}%</span>
          </div>
        )}

        {/* New delta badge */}
        {direction && (
          <div className={`flex items-center gap-1 mt-2 text-xs font-medium ${deltaColor}`}>
            {direction === "new" ? (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-info/20 text-info">
                New
              </span>
            ) : (
              <>
                {DeltaIcon && <DeltaIcon size={12} />}
                {deltaPercent != null && (
                  <span>
                    {deltaPercent >= 0 ? "+" : ""}
                    {deltaPercent.toFixed(1)}%
                  </span>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
