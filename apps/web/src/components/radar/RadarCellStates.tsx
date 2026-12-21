"use client";

import { CheckCircle, Circle, AlertTriangle, Minus, Archive } from "lucide-react";
import type { DailyCellState, RoutineRunCell, RoutineRunCellState } from "@axon/shared-types";

type Props = {
  state: DailyCellState;
  isToday?: boolean;
  onClick?: () => void;
};

const STATE_CONFIG: Record<
  DailyCellState,
  {
    bg: string;
    icon: typeof CheckCircle | null;
    iconColor: string;
    label: string;
  }
> = {
  completed: {
    bg: "bg-success/15",
    icon: CheckCircle,
    iconColor: "text-success",
    label: "Completed",
  },
  incomplete: {
    bg: "bg-warning/15",
    icon: Circle,
    iconColor: "text-warning",
    label: "Incomplete",
  },
  overdue: {
    bg: "bg-danger/15",
    icon: AlertTriangle,
    iconColor: "text-danger",
    label: "Overdue",
  },
  not_scheduled: {
    bg: "bg-surface-2",
    icon: null,
    iconColor: "text-text-muted",
    label: "Not scheduled",
  },
  archived: {
    bg: "bg-surface-2",
    icon: Archive,
    iconColor: "text-text-muted",
    label: "Archived",
  },
};

// Compact tracking-strip cell for the "last 6 runs" column on Weekly /
// Monthly / Quarterly rows. Same colour palette as the daily grid but
// rendered as small filled squares so 6 fit in a tight 80px column.
const RUN_CELL_CONFIG: Record<
  RoutineRunCellState,
  { bg: string; ring: string; label: string }
> = {
  completed: { bg: "bg-success", ring: "ring-success/30", label: "Completed" },
  incomplete: { bg: "bg-warning/70", ring: "ring-warning/30", label: "Pending" },
  missed: { bg: "bg-danger", ring: "ring-danger/30", label: "Missed" },
  skipped: { bg: "bg-text-muted/40", ring: "ring-text-muted/20", label: "Skipped" },
  empty: { bg: "bg-white", ring: "", label: "No run yet" },
};

export function RecentRunsStrip({
  cells,
  className,
}: {
  cells: RoutineRunCell[];
  className?: string;
}) {
  return (
    <div className={`inline-flex items-center gap-0.5 ${className ?? ""}`}>
      {cells.map((c, i) => {
        const cfg = RUN_CELL_CONFIG[c.state];
        const tooltip =
          c.date && c.state !== "empty" ? `${cfg.label} · ${c.date}` : cfg.label;
        return (
          <span
            key={i}
            title={tooltip}
            className={`block w-2.5 h-3 rounded-sm ${cfg.bg}`}
            aria-label={tooltip}
          />
        );
      })}
    </div>
  );
}

export function RadarCellStates({ state, isToday, onClick }: Props) {
  const config = STATE_CONFIG[state];
  const Icon = config.icon;
  const isInteractive = !!onClick;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!isInteractive}
      className={`
        flex items-center justify-center w-9 h-9 rounded-md transition-colors
        ${config.bg}
        ${isToday ? "ring-2 ring-accent/40" : ""}
        ${isInteractive ? "cursor-pointer hover:ring-2 hover:ring-accent/30" : "cursor-default"}
        ${state === "archived" ? "line-through" : ""}
        disabled:opacity-100
      `}
      title={config.label}
      aria-label={config.label}
    >
      {Icon ? (
        <Icon size={16} className={config.iconColor} aria-hidden="true" />
      ) : (
        <Minus size={14} className="text-text-muted/40" aria-hidden="true" />
      )}
    </button>
  );
}
