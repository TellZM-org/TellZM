import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PROJECT_METRICS_BY_WIDGET, projectMetricLabel } from "@axon/shared-types";
import { api } from "../../../lib/api-client";
import { EmbedReportView } from "../../pages/embed/EmbedReportView";
import { useReportEditorStore } from "../../../stores/report-editor.store";
import { WidgetConfigPanel } from "../WidgetConfigPanel";
import { WidgetRenderer } from "../WidgetRenderer";

vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "ws" }) }));

const config = { sourceKind: "projects", metric: "completion_rate", timeRange: { preset: "30d" } } as const;

function show(widgetType: string, data: unknown, goal?: number) {
  render(
    <WidgetRenderer widgetId="w" widgetType={widgetType} title="T" isConfigured isLoading={false}
      dataResult={{ widgetId: "w", status: "ok", data }} goal={goal} onConfigure={() => {}} />,
  );
}

afterEach(cleanup);

describe("widgets on project data", () => {
  it("a goal tracker measures the number against the goal of the widget", async () => {
    show("GOAL_TRACKER", { value: 40, label: "Completion rate" }, 80);
    expect(await screen.findByText("50%")).toBeInTheDocument();
    expect(screen.getByText("80")).toBeInTheDocument();
  });

  it.each(["DATA_TABLE", "PIVOT_TABLE"])("a %s lists a breakdown line by line", async (type) => {
    show(type, { series: [{ label: "Unassigned", value: 7 }] });
    expect(await screen.findByRole("cell", { name: "Unassigned" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "7" })).toBeInTheDocument();
  });

  it("the settings offer only metrics the widget can draw, and a new widget starts with one of them", () => {
    const id = useReportEditorStore.getState().addWidget("HEATMAP", "Heat");
    const widget = useReportEditorStore.getState().widgets[id]!;
    expect(PROJECT_METRICS_BY_WIDGET.HEATMAP).toContain(widget.config.metric);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <WidgetConfigPanel open widgetType="HEATMAP" config={widget.config} title="Heat" onClose={() => {}} onSave={() => {}} />
      </QueryClientProvider>,
    );
    const names = [...screen.getByDisplayValue(projectMetricLabel("activity_heatmap")).querySelectorAll("option")].map((o) => o.textContent);
    expect(names).toEqual(["Select metric…", projectMetricLabel("activity_heatmap")]);
  });

  it("a report inside a page asks for its data and shows it", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue({
      widgets: [{ widgetId: "w1", status: "ok", data: { value: 12, label: "Tasks completed" } }],
    } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EmbedReportView report={{ id: "r1", name: "Weekly" }} records={[{ id: "w1", title: "Done", widgetType: "NUMBER_TILE", config }]} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("12")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/reports/r1/data", { widgetConfigs: [{ widgetId: "w1", config }] });
  });
});
