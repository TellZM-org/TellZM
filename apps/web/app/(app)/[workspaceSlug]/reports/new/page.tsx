"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { Save, ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { WidgetType, WidgetConfig } from "@axon/shared-types";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useCreateReport, useAddWidget } from "../../../../../src/hooks/useReports";
import { useReportData } from "../../../../../src/hooks/useReportData";
import { useReportEditorStore } from "../../../../../src/stores/report-editor.store";
import { ReportCanvas } from "../../../../../src/components/reports/ReportCanvas";
import { WidgetPalette } from "../../../../../src/components/reports/WidgetPalette";
import { WidgetConfigPanel } from "../../../../../src/components/reports/WidgetConfigPanel";

export default function NewReportPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const store = useReportEditorStore();
  const createReport = useCreateReport(workspaceId);
  const addWidgetMutation = useAddWidget();

  const [configWidgetId, setConfigWidgetId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    useReportEditorStore.getState().init(null, "");
  }, []);

  const widgetConfigs = useMemo(() => store.getWidgetConfigs(), [store.widgets]);
  const { data: reportData } = useReportData(
    undefined, // no report ID yet — data fetch disabled until saved
    [],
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
      const id = store.addWidget(type, type.replace(/_/g, " ").toLowerCase());
      setConfigWidgetId(id);
    },
    [store],
  );

  const handleSave = async () => {
    setSaving(true);
    try {
      const name = store.reportName.trim() || "Untitled Report";
      const report = await createReport.mutateAsync({ name });
      // Add all widgets to the saved report
      for (const [id, widget] of Object.entries(store.widgets)) {
        const layoutItem = store.layout.find((l) => l.i === id);
        if (!layoutItem) continue;
        await addWidgetMutation.mutateAsync({
          reportId: report.id,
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
      router.push(`/${params!.workspaceSlug}/reports/${report.id}`);
    } catch {
      setSaving(false);
    }
  };

  const configWidget = configWidgetId ? store.widgets[configWidgetId!] : null;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-surface">
        <div className="flex items-center gap-3">
          <Link
            href={`/${params!.workspaceSlug}/reports`}
            className="text-text-muted hover:text-text"
          >
            <ArrowLeft size={16} />
          </Link>
          <input
            value={store.reportName}
            onChange={(e) => store.setReportName(e.target.value)}
            className="text-lg font-semibold bg-transparent text-text border-b border-transparent hover:border-border focus:border-accent outline-none"
            placeholder="Untitled Report"
            aria-label="Report name"
          />
        </div>
        <button
          onClick={() => void handleSave()}
          disabled={saving || Object.keys(store.widgets).length === 0}
          className="flex items-center gap-1.5 px-4 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
        >
          <Save size={14} />
          {saving ? "Saving…" : "Save report"}
        </button>
      </div>

      {/* Canvas + palette */}
      <div className="flex flex-1 min-h-0">
        <WidgetPalette onAddWidget={handleAddWidget} />
        <ReportCanvas
          editable
          widgetData={widgetDataMap}
          isDataLoading={false}
          onConfigureWidget={setConfigWidgetId}
        />
      </div>

      {/* Config panel */}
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
