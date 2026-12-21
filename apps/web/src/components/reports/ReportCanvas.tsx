"use client";

import { useState, useEffect } from "react";
import { Trash2 } from "lucide-react";
import type { WidgetDataResult } from "@axon/shared-types";
import { useReportEditorStore } from "../../stores/report-editor.store";
import { WidgetRenderer } from "./WidgetRenderer";

type Props = {
  editable: boolean;
  widgetData: Map<string, WidgetDataResult>;
  isDataLoading: boolean;
  onConfigureWidget: (widgetId: string) => void;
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

export function ReportCanvas({ editable, widgetData, isDataLoading, onConfigureWidget }: Props) {
  const layout = useReportEditorStore((s) => s.layout);
  const widgets = useReportEditorStore((s) => s.widgets);
  const removeWidget = useReportEditorStore((s) => s.removeWidget);
  const selectWidget = useReportEditorStore((s) => s.selectWidget);

  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia("(max-width: 767px)");
    const handler = (e: MediaQueryListEvent | MediaQueryList) => setIsMobile(e.matches);
    handler(mql);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  if (layout.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-text-muted">
        <p className="text-sm">{editable ? "Click widgets from the palette to add them" : "This report has no widgets yet"}</p>
      </div>
    );
  }

  const sortedLayout = [...layout].sort((a, b) => a.y - b.y || a.x - b.x);

  // Mobile: stack full-width
  if (isMobile) {
    return (
      <div className="flex-1 overflow-auto p-3">
        <div className="space-y-3">
          {sortedLayout.map((item) => {
            const widget = widgets[item.i];
            if (!widget) return null;
            const dataResult = widgetData.get(item.i);
            return (
              <div key={item.i}
                className="bg-surface border border-border rounded-lg overflow-hidden relative"
                style={{ minHeight: Math.max(item.h * 50, 180) }}
                onClick={() => selectWidget(item.i)}
              >
                <WidgetRenderer widgetId={item.i} widgetType={widget.widgetType} title={widget.title}
                  isConfigured={!!widget.config.metric} goal={widget.config.targetValue} dataResult={dataResult}
                  isLoading={isDataLoading && !dataResult} onConfigure={() => onConfigureWidget(item.i)} />
                <WidgetActions editable={editable} widgetId={item.i} mobile
                  onConfigure={() => onConfigureWidget(item.i)} onRemove={() => removeWidget(item.i)} />
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Desktop: CSS grid
  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(12, 1fr)", gridAutoRows: "60px" }}>
        {layout.map((item) => {
          const widget = widgets[item.i];
          if (!widget) return null;
          const dataResult = widgetData.get(item.i);
          return (
            <div key={item.i}
              className="bg-surface border border-border rounded-lg overflow-hidden relative group"
              style={{ gridColumn: `${item.x + 1} / span ${item.w}`, gridRow: `${item.y + 1} / span ${item.h}` }}
              onClick={() => selectWidget(item.i)}
            >
              <WidgetRenderer widgetId={item.i} widgetType={widget.widgetType} title={widget.title}
                isConfigured={!!widget.config.metric} goal={widget.config.targetValue} dataResult={dataResult}
                isLoading={isDataLoading && !dataResult} onConfigure={() => onConfigureWidget(item.i)} />
              <WidgetActions editable={editable} widgetId={item.i} mobile={false}
                onConfigure={() => onConfigureWidget(item.i)} onRemove={() => removeWidget(item.i)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
