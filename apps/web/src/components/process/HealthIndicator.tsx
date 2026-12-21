"use client";

type HealthIndicatorProps = {
  pct: number;
  totalTasks: number;
};

export function HealthIndicator({ pct, totalTasks }: HealthIndicatorProps) {
  if (totalTasks === 0) {
    return <span className="text-xs text-text-muted italic">No tasks</span>;
  }

  const tier = pct >= 67 ? "healthy" : pct >= 34 ? "partial" : "needy";
  const colors: Record<string, { bar: string; text: string; label: string }> = {
    healthy: { bar: "bg-success", text: "text-success", label: "Healthy" },
    partial: { bar: "bg-warning", text: "text-warning", label: "Partial" },
    needy: { bar: "bg-danger", text: "text-danger", label: "Needy" },
  };
  const c = colors[tier]!;

  return (
    <div className="flex items-center gap-2 min-w-[120px]">
      <div className="flex-1 h-1.5 bg-surface-2 rounded-full overflow-hidden">
        <div className={`h-full ${c.bar} transition-all`} style={{ width: `${pct}%` }} />
      </div>
      <span className={`text-xs font-medium tabular-nums ${c.text}`}>{pct}%</span>
      <span className={`text-[10px] uppercase tracking-wide ${c.text}`}>{c.label}</span>
    </div>
  );
}
