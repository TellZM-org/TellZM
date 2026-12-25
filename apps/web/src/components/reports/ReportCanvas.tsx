"use client";

import { LineChart, Trash2 } from "lucide-react";
import type { WidgetDataResult } from "@axon/shared-types";
import { useReportEditorStore } from "../../stores/report-editor.store";
import { ReportGrid } from "./ReportGrid";
import { WidgetRenderer } from "./WidgetRenderer";

type Props = {
  editable: boolean;
  widgetData: Map<string, WidgetDataResult>;
  isDataLoading: boolean;
  onConfigureWidget: (widgetId: string) => void;
  /** Offers the saved values of tiles with one number. Left out in the editor. */
  onShowHistory?: (widget: { id: string; title: string }) => void;
};

function WidgetActions({ editable, widgetId, onConfigure, onRemove, mobile }: {
  editable: boolean; widgetId: string;
  onConfigure: () => void; onRemove: () => void; mobile: boolean;
}) {
  if (!editable) return null;
  return (
    <div className={`absolute top-1 right-1 flex gap-1 ${mobile ? "" : "opacity-0 group-hover:opacity-100"} transition-opacity`}>
      <button onClick={(e) => { e.stopPropagation(); onConfigure(); }}
        className="p-1.5 bg-surface-2 rounded text-text-muted hover:text-accent text-[10px]">Configure</button>
      <button onClick={(e) => { e.stopPropagation(); onRemove(); }}
        className="p-1.5 bg-surface-2 rounded text-text-muted hover:text-danger"><Trash2 size={10} /></button>
    </div>
  );
}

/** The kinds that show one number, so that their saved values make a line (spec 084). */
const WITH_HISTORY = new Set(["NUMBER_TILE", "PROGRESS_BAR", "GOAL_TRACKER", "CALCULATED"]);

export function ReportCanvas({ editable, widgetData, isDataLoading, onConfigureWidget, onShowHistory }: Props) {
  const layout = useReportEditorStore((s) => s.layout);
  const widgets = useReportEditorStore((s) => s.widgets);
  const removeWidget = useReportEditorStore((s) => s.removeWidget);
  const selectWidget = useReportEditorStore((s) => s.selectWidget);

  if (layout.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-text-muted">
        <p className="text-sm">{editable ? "Click widgets from the palette to add them" : "This report has no widgets yet"}</p>
      </div>
    );
  }

  const readsProjects = layout.some((item) => {
    const kind = widgets[item.i]?.config.sourceKind;
    return kind === "projects" || kind === "processes";
  });

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {readsProjects && <p className="px-4 pt-3 text-xs text-text-muted">Counts the projects you can open.</p>}
      <ReportGrid
        items={layout.filter((item) => widgets[item.i])}
        onSelect={selectWidget}
        renderItem={(item, isMobile) => {
          const widget = widgets[item.i];
          if (!widget) return null;
          const dataResult = widgetData.get(item.i);
          return (
            <>
              <WidgetRenderer widgetId={item.i} widgetType={widget.widgetType} title={widget.title}
                isConfigured={!!widget.config.metric} goal={widget.config.targetValue} dataResult={dataResult}
                isLoading={isDataLoading && !dataResult} onConfigure={() => onConfigureWidget(item.i)} />
              <WidgetActions editable={editable} widgetId={item.i} mobile={isMobile}
                onConfigure={() => onConfigureWidget(item.i)} onRemove={() => removeWidget(item.i)} />
              {onShowHistory && WITH_HISTORY.has(widget.widgetType) && (
                <button type="button" aria-label={`History of ${widget.title}`} title="History"
                  onClick={() => onShowHistory({ id: item.i, title: widget.title })}
                  className="absolute right-1 top-0.5 rounded bg-surface p-[5px] text-text-muted hover:bg-surface-2 hover:text-text">
                  <LineChart size={14} aria-hidden />
                </button>
              )}
            </>
          );
        }}
      />
    </div>
  );
}
