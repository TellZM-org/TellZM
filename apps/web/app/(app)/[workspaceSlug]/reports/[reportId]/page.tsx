"use client";

import { useMemo, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CalendarDays, History, Pencil, RefreshCw } from "lucide-react";
import { useReport } from "../../../../../src/hooks/useReports";
import { useMayChange } from "../../../../../src/hooks/useCapabilities";
import { useReportData, useRefreshReportData } from "../../../../../src/hooks/useReportData";
import { useReportEditorStore } from "../../../../../src/stores/report-editor.store";
import { ReportCanvas } from "../../../../../src/components/reports/ReportCanvas";
import { DrillDownBar } from "../../../../../src/components/reports/DrillDownBar";
import { SaveHistoryPanel } from "../../../../../src/components/reports/history/SaveHistoryPanel";
import { TileHistoryPanel } from "../../../../../src/components/reports/history/TileHistoryPanel";
import { PastDays } from "../../../../../src/components/reports/history/PastDays";
import { PastDayView } from "../../../../../src/components/reports/history/PastDayView";
import { useReportSchedule } from "../../../../../src/hooks/useReportHistory";
import type { WidgetConfig } from "@axon/shared-types";

const HEADER_BUTTON =
  "flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text";

type OpenWindow = { kind: "save" } | { kind: "days" } | { kind: "tile"; id: string; title: string };

export default function ReportViewPage() {
  const params = useParams<{ workspaceSlug: string; reportId: string }>();
  // A past day stands in the address, so that it can be shared and "back" leaves it.
  const day = useSearchParams()?.get("day") ?? null;
  const [openWindow, setOpenWindow] = useState<OpenWindow | null>(null);
  const { data: schedule } = useReportSchedule(params?.reportId);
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
    day ? undefined : params?.reportId,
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

  const reportHref = `/${params!.workspaceSlug}/reports/${report.id}`;
  const savingText = !schedule?.on ? "Save history" : schedule.state === "paused" ? "Saving paused" : "Saving on";

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border bg-surface">
        <div className="flex items-center gap-3">
          <Link
            href={`/${params!.workspaceSlug}/reports`}
            className="text-text-muted hover:text-text"
          >
            <ArrowLeft size={16} />
          </Link>
          <h1 className="text-lg font-semibold text-text">{report.name}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setOpenWindow({ kind: "save" })} className={HEADER_BUTTON}>
            <History size={12} aria-hidden />
            {savingText}
          </button>
          <button type="button" onClick={() => setOpenWindow({ kind: "days" })} className={HEADER_BUTTON}>
            <CalendarDays size={12} aria-hidden />
            Past days
          </button>
          {!day && (
            <button type="button" onClick={refresh} className={HEADER_BUTTON}>
              <RefreshCw size={12} aria-hidden />
              Refresh
            </button>
          )}
          {!day && mayEdit && (
            <Link
              href={`${reportHref}/edit`}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover"
            >
              <Pencil size={12} />
              Edit
            </Link>
          )}
        </div>
      </div>

      {day ? (
        <PastDayView reportId={report.id} day={day} todayHref={reportHref} />
      ) : (
        <>
          <DrillDownBar />
          <ReportCanvas
            editable={false}
            widgetData={widgetDataMap}
            isDataLoading={isDataLoading}
            onConfigureWidget={() => {}}
            onShowHistory={(widget) => setOpenWindow({ kind: "tile", ...widget })}
          />
        </>
      )}

      {openWindow?.kind === "save" && (
        <SaveHistoryPanel reportId={report.id} mayManage={mayEdit} onClose={() => setOpenWindow(null)} />
      )}
      {openWindow?.kind === "days" && (
        <PastDays reportId={report.id} hrefOf={(d) => `${reportHref}?day=${d}`} onClose={() => setOpenWindow(null)} />
      )}
      {openWindow?.kind === "tile" && (
        <TileHistoryPanel reportId={report.id} widgetId={openWindow.id} title={openWindow.title} onClose={() => setOpenWindow(null)} />
      )}
    </div>
  );
}
