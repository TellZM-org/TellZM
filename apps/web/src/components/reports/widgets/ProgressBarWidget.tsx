"use client";

type ProgressBarWidgetProps = {
  value: number;
  max: number;
  label: string;
};

export function ProgressBarWidget({ value, max, label }: ProgressBarWidgetProps) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const barColor = pct >= 80 ? "bg-success" : "bg-accent";

  return (
    <div className="border border-border rounded-lg p-4 bg-surface">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm text-text">{label}</span>
        <span className="text-xs text-text-muted tabular-nums">
          {value.toLocaleString()} / {max.toLocaleString()} ({pct}%)
        </span>
      </div>
      <div className="h-3 rounded-full bg-bg overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
