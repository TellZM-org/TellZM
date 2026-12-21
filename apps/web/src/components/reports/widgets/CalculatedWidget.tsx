"use client";

import { AlertTriangle } from "lucide-react";

type CalculatedWidgetProps = {
  value: number | null;
  label: string;
  error?: string;
};

export function CalculatedWidget({ value, label, error }: CalculatedWidgetProps) {
  return (
    <div className="border border-border rounded-lg p-4 bg-surface">
      {error ? (
        <div className="flex items-center gap-2 text-danger">
          <AlertTriangle size={16} />
          <span className="text-sm">{error}</span>
        </div>
      ) : value === null ? (
        <div className="text-3xl font-mono font-bold text-text-muted">N/A</div>
      ) : (
        <div className="text-3xl font-mono font-bold tabular-nums text-text">
          {value.toLocaleString()}
        </div>
      )}
      <div className="text-xs text-text-muted mt-1">{label}</div>
    </div>
  );
}
