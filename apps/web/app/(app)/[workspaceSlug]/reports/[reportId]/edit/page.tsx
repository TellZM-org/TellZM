"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Save } from "lucide-react";
import type { WidgetType, WidgetConfig } from "@axon/shared-types";
import { useReport, useUpdateReport, useAddWidget, useUpdateWidget, useDeleteWidget, useBatchUpdateLayout } from "../../../../../../src/hooks/useReports";
import { useReportData } from "../../../../../../src/hooks/useReportData";
import { useReportEditorStore } from "../../../../../../src/stores/report-editor.store";
import { ReportCanvas } from "../../../../../../src/components/reports/ReportCanvas";
import { WidgetPalette, defaultWidgetTitle } from "../../../../../../src/components/reports/WidgetPalette";
import { WidgetConfigPanel } from "../../../../../../src/components/reports/WidgetConfigPanel";
import { ViewOnlyNotice } from "../../../../../../src/components/ui/ViewOnlyNotice";
import { useReach } from "../../../../../../src/hooks/useCapabilities";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";

export default function EditReportPage() {
  const companySlug = useCompanySlug();
  const params = useParams<{ workspaceSlug: string; reportId: string }>();
  const router = useRouter();
  const { data: report } = useReport(params?.reportId);
  const refusal = useReach(report?.workspaceId, "manage_reports", "reports")(report?.createdBy?.id);
  const store = useReportEditorStore();
  const hydrateFromReport = useReportEditorStore((s) => s.hydrateFromReport);
  const updateReportMutation = useUpdateReport();
  const addWidgetMutation = useAddWidget();
  const updateWidgetMutation = useUpdateWidget();
  const deleteWidgetMutation = useDeleteWidget();
  const batchLayoutMutation = useBatchUpdateLayout();

  const [configWidgetId, setConfigWidgetId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  // Hydrate store from report data ONLY on first load — never re-hydrate during editing
  useEffect(() => {
    if (report && !hydrated) {
      hydrateFromReport(report as Parameters<typeof hydrateFromReport>[0]);
      setHydrated(true);
    }
  }, [report, hydrated, hydrateFromReport]);

  const widgetConfigs = useMemo(() => store.getWidgetConfigs(), [store.widgets]);
  const { data: reportData, isLoading: isDataLoading } = useReportData(
    params?.reportId,
    widgetConfigs.filter((wc) => !!wc.config.metric),
  );

  const widgetDataMap = useMemo(() => {
    const map = new Map<string, { widgetId: string; status: "ok" | "error"; data?: unknown; error?: string }>();
    if (reportData?.widgets) {
      for (const w of reportData.widgets) map.set(w.widgetId, w);
    }
    return map;
  }, [reportData]);

  const handleAddWidget = useCallback(
    (type: WidgetType) => {
      const id = store.addWidget(type, defaultWidgetTitle(type));
      setConfigWidgetId(id);
    },
    [store],
  );

  const handleSave = async () => {
    if (!report || !params?.reportId) return;
    setSaving(true);
    try {
      // Update report name if changed
      if (store.reportName && store.reportName !== report.name) {
        await updateReportMutation.mutateAsync({ reportId: params.reportId, data: { name: store.reportName } });
      }

      // Batch update layout positions
      const layoutItems = store.layout
        .filter((l) => !l.i.startsWith("widget_")) // only existing (server) widgets
        .map((l) => ({ widgetId: l.i, gridX: l.x, gridY: l.y, gridW: l.w, gridH: l.h }));
      if (layoutItems.length > 0) {
        await batchLayoutMutation.mutateAsync({ reportId: params.reportId, items: layoutItems });
      }

      // Update existing widget configs/titles
      for (const [id, widget] of Object.entries(store.widgets)) {
        if (id.startsWith("widget_")) continue; // skip new widgets, handled below
        await updateWidgetMutation.mutateAsync({
          reportId: params.reportId,
          widgetId: id,
          data: {
            title: widget.title,
            config: widget.config as unknown as Record<string, unknown>,
          },
        });
      }

      // Add new widgets (temp IDs start with "widget_")
      for (const [id, widget] of Object.entries(store.widgets)) {
        if (!id.startsWith("widget_")) continue;
        const layoutItem = store.layout.find((l) => l.i === id);
        if (!layoutItem) continue;
        await addWidgetMutation.mutateAsync({
          reportId: params.reportId,
          data: {
            title: widget.title,
            widgetType: widget.widgetType,
            config: widget.config as unknown as Record<string, unknown>,
            gridX: layoutItem.x,
            gridY: layoutItem.y,
            gridW: layoutItem.w,
            gridH: layoutItem.h,
          },
        });
      }

      router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/reports/${params.reportId}`);
    } catch (err) {
      console.error("Save report error:", err);
      alert(`Failed to save: ${err instanceof Error ? err.message : "Unknown error"}`);
      setSaving(false);
    }
  };

  const configWidget = configWidgetId ? store.widgets[configWidgetId!] : null;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-surface">
        <div className="flex items-center gap-3">
          <Link
            href={`/${params!.workspaceSlug}/reports/${params!.reportId}`}
            className="text-text-muted hover:text-text"
          >
            <ArrowLeft size={16} />
          </Link>
          <input
            value={store.reportName}
            onChange={(e) => store.setReportName(e.target.value)}
            className="text-lg font-semibold bg-transparent text-text border-b border-transparent hover:border-border focus:border-accent outline-none"
          />
        </div>
        <button
          onClick={() => void handleSave()}
          title={refusal}
          disabled={saving || refusal !== undefined}
          className="flex items-center gap-1.5 px-4 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
        >
          <Save size={14} />
          {saving ? "Saving…" : "Save changes"}
        </button>
      </div>
      {refusal !== undefined && <ViewOnlyNotice what="report" reason={refusal} />}

      <div className="flex flex-1 min-h-0">
        <WidgetPalette onAddWidget={handleAddWidget} />
        <ReportCanvas
          editable
          widgetData={widgetDataMap}
          isDataLoading={isDataLoading}
          onConfigureWidget={setConfigWidgetId}
        />
      </div>

      {configWidget && (
        <WidgetConfigPanel
          open
          widgetType={configWidget.widgetType}
          config={configWidget.config}
          title={configWidget.title}
          onClose={() => setConfigWidgetId(null)}
          onSave={(config, title) => {
            store.updateWidgetConfig(configWidgetId!, config);
            store.updateWidgetTitle(configWidgetId!, title);
          }}
        />
      )}
    </div>
  );
}
