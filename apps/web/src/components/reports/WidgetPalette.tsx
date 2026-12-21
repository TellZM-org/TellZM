"use client";

import {
  Hash,
  BarChart3,
  TrendingUp,
  PieChart as PieIcon,
  Table2,
  Gauge,
  Grid3x3,
  Calculator,
  Layers,
  Flame,
  Target,
  Trophy,
  Sigma,
} from "lucide-react";
import type { WidgetType } from "@axon/shared-types";

type PaletteItem = {
  type: WidgetType;
  label: string;
  icon: typeof Hash;
};

export const PALETTE: PaletteItem[] = [
  { type: "NUMBER_TILE", label: "Number", icon: Hash },
  { type: "BAR_CHART", label: "Bar Chart", icon: BarChart3 },
  { type: "LINE_CHART", label: "Trend Line", icon: TrendingUp },
  { type: "PIE_CHART", label: "Pie Chart", icon: PieIcon },
  { type: "DATA_TABLE", label: "Table", icon: Table2 },
  { type: "PROGRESS_BAR", label: "Progress", icon: Gauge },
  { type: "PIVOT_TABLE", label: "Pivot Table", icon: Grid3x3 },
  { type: "CALCULATION_TREND", label: "Calc Trend", icon: Calculator },
  { type: "STACKED_BAR", label: "Stacked Bar", icon: Layers },
  { type: "HEATMAP", label: "Heatmap", icon: Flame },
  { type: "BURNDOWN", label: "Burndown", icon: TrendingUp },
  { type: "GOAL_TRACKER", label: "Goal Tracker", icon: Target },
  { type: "LEADERBOARD", label: "Leaderboard", icon: Trophy },
  { type: "CALCULATED", label: "Calculated", icon: Sigma },
];

export function defaultWidgetTitle(type: WidgetType): string {
  return PALETTE.find((p) => p.type === type)?.label ?? "Widget";
}

type Props = {
  onAddWidget: (type: WidgetType) => void;
};

export function WidgetPalette({ onAddWidget }: Props) {
  return (
    <div className="w-48 shrink-0 border-r border-border bg-surface p-3 overflow-y-auto">
      <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium mb-3">
        Widgets
      </div>
      <div className="space-y-1">
        {PALETTE.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.type}
              onClick={() => onAddWidget(item.type)}
              className="flex items-center gap-2 w-full px-2 py-2 rounded-md text-sm text-text hover:bg-surface-2 transition-colors group"
            >
              <Icon size={14} className="text-text-muted group-hover:text-accent transition-colors" />
              {item.label}
            </button>
          );
        })}
      </div>
      <div className="mt-4 pt-3 border-t border-border">
        <p className="text-[10px] text-text-muted leading-relaxed">
          Click a widget to add it to the canvas. Configure its data source after placement.
        </p>
      </div>
    </div>
  );
}
