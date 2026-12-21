import { create } from "zustand";
import { PROJECT_METRICS_BY_WIDGET } from "@axon/shared-types";
import type { WidgetConfig, WidgetType } from "@axon/shared-types";

type LayoutItem = { i: string; x: number; y: number; w: number; h: number };

type WidgetDef = {
  id: string;
  title: string;
  widgetType: WidgetType;
  config: WidgetConfig;
};

type ReportEditorStore = {
  reportId: string | null;
  reportName: string;
  layout: LayoutItem[];
  widgets: Record<string, WidgetDef>;
  selectedWidgetId: string | null;
  isDirty: boolean;

  init: (reportId: string | null, name: string) => void;
  hydrateFromReport: (report: {
    id: string;
    name: string;
    widgets?: Array<{
      id: string;
      title: string;
      widgetType: string;
      config: Record<string, unknown>;
      gridX: number;
      gridY: number;
      gridW: number;
      gridH: number;
    }>;
  }) => void;

  addWidget: (widgetType: WidgetType, title: string) => string;
  removeWidget: (id: string) => void;
  updateWidgetConfig: (id: string, config: WidgetConfig) => void;
  updateWidgetTitle: (id: string, title: string) => void;
  updateLayout: (layout: LayoutItem[]) => void;
  selectWidget: (id: string | null) => void;
  setReportName: (name: string) => void;

  drillDown: { field: string; value: string; label: string } | null;
  setDrillDown: (drillDown: { field: string; value: string; label: string }) => void;
  clearDrillDown: () => void;

  getWidgetConfigs: () => Array<{ widgetId: string; config: WidgetConfig }>;
};

let _counter = 0;
function tempId(): string {
  return `widget_${Date.now()}_${++_counter}`;
}

const DEFAULT_CONFIG: Omit<WidgetConfig, "metric"> = {
  sourceKind: "projects",
  timeRange: { preset: "30d" },
};

export const useReportEditorStore = create<ReportEditorStore>((set, get) => ({
  reportId: null,
  reportName: "",
  layout: [],
  widgets: {},
  selectedWidgetId: null,
  isDirty: false,
  drillDown: null,

  init: (reportId, name) => {
    set({ reportId, reportName: name, layout: [], widgets: {}, selectedWidgetId: null, isDirty: false });
  },

  hydrateFromReport: (report) => {
    const layout: LayoutItem[] = [];
    const widgets: Record<string, WidgetDef> = {};
    for (const w of report.widgets ?? []) {
      layout.push({ i: w.id, x: w.gridX, y: w.gridY, w: w.gridW, h: w.gridH });
      widgets[w.id] = {
        id: w.id,
        title: w.title,
        widgetType: w.widgetType as WidgetType,
        config: w.config as unknown as WidgetConfig,
      };
    }
    set({ reportId: report.id, reportName: report.name, layout, widgets, isDirty: false, selectedWidgetId: null });
  },

  addWidget: (widgetType, title) => {
    const id = tempId();
    const { layout, widgets } = get();
    const maxY = layout.reduce((m, l) => Math.max(m, l.y + l.h), 0);
    set({
      layout: [...layout, { i: id, x: 0, y: maxY, w: 6, h: 4 }],
      widgets: {
        ...widgets,
        [id]: {
          id,
          title,
          widgetType,
          config: {
            ...DEFAULT_CONFIG,
            metric: PROJECT_METRICS_BY_WIDGET[widgetType][0]!,
            ...(widgetType === "GOAL_TRACKER" ? { targetValue: 100 } : {}),
          },
        },
      },
      isDirty: true,
      selectedWidgetId: id,
    });
    return id;
  },

  removeWidget: (id) => {
    const { layout, widgets, selectedWidgetId } = get();
    const { [id]: _, ...remaining } = widgets;
    set({
      layout: layout.filter((l) => l.i !== id),
      widgets: remaining,
      isDirty: true,
      selectedWidgetId: selectedWidgetId === id ? null : selectedWidgetId,
    });
  },

  updateWidgetConfig: (id, config) => {
    const { widgets } = get();
    const w = widgets[id];
    if (!w) return;
    set({ widgets: { ...widgets, [id]: { ...w, config } }, isDirty: true });
  },

  updateWidgetTitle: (id, title) => {
    const { widgets } = get();
    const w = widgets[id];
    if (!w) return;
    set({ widgets: { ...widgets, [id]: { ...w, title } }, isDirty: true });
  },

  updateLayout: (layout) => {
    set({ layout, isDirty: true });
  },

  selectWidget: (id) => set({ selectedWidgetId: id }),
  setReportName: (name) => set({ reportName: name, isDirty: true }),
  setDrillDown: (drillDown) => set({ drillDown }),
  clearDrillDown: () => set({ drillDown: null }),

  getWidgetConfigs: () => {
    const { widgets } = get();
    return Object.entries(widgets).map(([id, w]) => ({ widgetId: id, config: w.config }));
  },
}));
