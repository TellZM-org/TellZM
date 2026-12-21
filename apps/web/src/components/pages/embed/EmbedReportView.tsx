"use client";

import dynamic from "next/dynamic";
import type { WidgetConfig, WidgetDataResult } from "@axon/shared-types";
import { useReportData } from "../../../hooks/useReportData";

const WidgetRenderer = dynamic(
  () => import("../../reports/WidgetRenderer").then((m) => ({ default: m.WidgetRenderer })),
  { ssr: false },
);

type Widget = {
  id: string;
  title: string;
  widgetType: string;
  config: WidgetConfig;
};

type Props = {
  records: Array<Record<string, unknown>>;
  report: Record<string, unknown> | null;
};

export function EmbedReportView({ records, report }: Props) {
  const reportName = report ? String(report.name ?? "Report") : "Report";
  const widgets = records as unknown as Widget[];
  const { data, isLoading, error } = useReportData(
    typeof report?.id === "string" ? report.id : undefined,
    widgets.map((widget) => ({ widgetId: widget.id, config: widget.config })),
  );
  const resultOf = (widgetId: string): WidgetDataResult | undefined =>
    error
      ? { widgetId, status: "error", error: error.message }
      : data?.widgets.find((result) => result.widgetId === widgetId);

  if (widgets.length === 0) {
    return (
      <p className="text-sm text-text-muted text-center py-6">
        No widgets to display
      </p>
    );
  }

  return (
    <div className="space-y-4 max-h-[400px] overflow-y-auto">
      <h3 className="text-sm font-semibold text-text">{reportName}</h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {widgets.map((widget) => (
          <div
            key={widget.id}
            className="border border-border rounded-lg overflow-hidden"
          >
            <WidgetRenderer
              widgetId={widget.id}
              widgetType={widget.widgetType}
              title={widget.title}
              isConfigured={true}
              dataResult={resultOf(widget.id)}
              goal={widget.config.targetValue}
              isLoading={isLoading}
              onConfigure={() => {}}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
