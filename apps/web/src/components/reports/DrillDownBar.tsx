"use client";

import { X, Filter } from "lucide-react";
import { useReportEditorStore } from "../../stores/report-editor.store";

export function DrillDownBar() {
  const drillDown = useReportEditorStore((s) => s.drillDown);
  const clearDrillDown = useReportEditorStore((s) => s.clearDrillDown);

  if (!drillDown) return null;

  return (
    <div className="flex items-center gap-2 px-4 py-2 bg-accent/10 border-b border-accent/20">
      <Filter size={12} className="text-accent" />
      <span className="text-xs text-text-muted">Filtered by:</span>
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium bg-accent/20 text-accent rounded">
        {drillDown.label}
        <button
          onClick={clearDrillDown}
          className="hover:bg-accent/30 rounded-sm p-0.5"
        >
          <X size={10} />
        </button>
      </span>
    </div>
  );
}
