"use client";

import { useMemo, useEffect } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Pencil, RefreshCw } from "lucide-react";
import { useReport } from "../../../../../src/hooks/useReports";
import { useMayChange } from "../../../../../src/hooks/useCapabilities";
import { useReportData, useRefreshReportData } from "../../../../../src/hooks/useReportData";
import { useReportEditorStore } from "../../../../../src/stores/report-editor.store";
import { ReportCanvas } from "../../../../../src/components/reports/ReportCanvas";
import { DrillDownBar } from "../../../../../src/components/reports/DrillDownBar";
import type { WidgetConfig } from "@axon/shared-types";

export default function ReportViewPage() {
  const params = useParams<{ workspaceSlug: string; reportId: string }>();
  const { data: report, isLoading } = useReport(params?.reportId);
  const hydrateFromReport = useReportEditorStore((s) => s.hydrateFromReport);
  const refresh = useRefreshReportData(params?.reportId);
  const mayEdit = useMayChange(report?.workspaceId, "manage_reports", report?.createdBy?.id);

  useEffect(() => {
    if (report) {
      try {
        hydrateFromReport(report as Parameters<typeof hydrateFromReport>[0]);
      } catch (e) {
        console.error("[ReportViewPage] hydration error:", e);
      }
    }
  }, [report, hydrateFromReport]);

  const widgetConfigs = useMemo(() => {
    if (!report?.widgets) return [];
    return (report.widgets as Array<{ id: string; config: Record<string, unknown> }>).map((w) => ({
      widgetId: w.id,
      config: w.config as unknown as WidgetConfig,
    }));
  }, [report]);

  const drillDown = useReportEditorStore((s) => s.drillDown);
  const { data: reportData, isLoading: isDataLoading } = useReportData(
    params?.reportId,
    widgetConfigs,
    drillDown,
  );

  const widgetDataMap = useMemo(() => {
    const map = new Map<string, { widgetId: string; status: "ok" | "error"; data?: unknown; error?: string }>();
    if (reportData?.widgets) {
      for (const w of reportData.widgets) map.set(w.widgetId, w);
    }
    return map;
  }, [reportData]);

  if (isLoading || !report) {
    return <div className="flex items-center justify-center h-full text-sm text-text-muted">Loading report…</div>;
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-surface">
        <div className="flex items-center gap-3">
          <Link
            href={`/${params!.workspaceSlug}/reports`}
            className="text-text-muted hover:text-text"
          >
            <ArrowLeft size={16} />
          </Link>
          <h1 className="text-lg font-semibold text-text">{report.name}</h1>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={refresh}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
          >
            <RefreshCw size={12} />
            Refresh
          </button>
          {mayEdit && (
            <Link
              href={`/${params!.workspaceSlug}/reports/${report.id}/edit`}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover"
            >
              <Pencil size={12} />
              Edit
            </Link>
          )}
        </div>
      </div>

      <DrillDownBar />
      <ReportCanvas
        editable={false}
        widgetData={widgetDataMap}
        isDataLoading={isDataLoading}
        onConfigureWidget={() => {}}
      />
    </div>
  );
}
