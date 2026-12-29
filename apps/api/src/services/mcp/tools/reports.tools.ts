import * as reportService from "../../reports/report.service.js";
import * as widgetService from "../../reports/widget.service.js";
import { executeReportQueries } from "../../reports/query-engine.js";
import type { ToolDefinition } from "./types.js";
import { stringArg, numberArg } from "./types.js";
import { assertReportInWorkspace, assertReportWidgetInWorkspace } from "./tenancy.js";
import { toolError } from "../errors.js";

export function getReportsTools(): ToolDefinition[] {
  return [
    {
      name: "list_reports",
      description:
        "List all reports/dashboards in the connected workspace. Returns report name, creator, widget count, and timestamps.",
      requiredScope: "reports.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const result = await reportService.listReports(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId);
        if ("error" in result) throw toolError(result);
        return { items: result.data };
      },
    },
    {
      name: "get_report",
      description:
        "Get a single report with all its widgets and their configurations. Use this to understand what a dashboard shows before fetching live data.",
      requiredScope: "reports.read",
      inputSchema: {
        type: "object",
        properties: { reportId: { type: "string" } },
        required: ["reportId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reportId = stringArg(args, "reportId");
        if (!reportId) throw new Error("reportId is required");
        await assertReportInWorkspace(ctx, reportId);
        const result = await reportService.getReport(ctx.prisma, reportId, ctx.connection.userId);
        if ("error" in result) throw toolError(result);
        return result.data;
      },
    },
    {
      name: "get_report_data",
      description:
        "Fetch live data for all widgets in a report. Returns per-widget data blobs that power the visualizations. Use this to read the actual metrics a dashboard displays.",
      requiredScope: "reports.read",
      inputSchema: {
        type: "object",
        properties: { reportId: { type: "string" } },
        required: ["reportId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reportId = stringArg(args, "reportId");
        if (!reportId) throw new Error("reportId is required");
        await assertReportInWorkspace(ctx, reportId);
        const report = await ctx.prisma.report.findUnique({
          where: { id: reportId },
          include: { widgets: true },
        });
        if (!report) throw new Error("Report not found");
        const widgetConfigs = report.widgets.map((w) => ({
          widgetId: w.id,
          config: w.config as Record<string, unknown>,
        }));
        return executeReportQueries(ctx.prisma, report.workspaceId, ctx.connection.userId, widgetConfigs as never);
      },
    },
    {
      name: "create_report",
      description:
        "Create a new empty report/dashboard. After creating, use add_report_widget to add visualizations.",
      requiredScope: "reports.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Report name" },
          description: { type: "string", description: "Optional description" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const name = stringArg(args, "name");
        if (!name) throw new Error("name is required");
        const result = await reportService.createReport(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId, {
          name,
          description: stringArg(args, "description"),
        });
        if ("error" in result) throw toolError(result);
        return { reportId: result.data.id, name: result.data.name };
      },
    },
    {
      name: "add_report_widget",
      description:
        "Add a visualization widget to a report. Widget types: NUMBER_TILE, BAR_CHART, LINE_CHART, PIE_CHART, DATA_TABLE, PROGRESS_BAR, PIVOT_TABLE, CALCULATION_TREND. Configure with sourceKind (projects/routines/processes), metric, timeRange, and optional grouping/filters.",
      requiredScope: "reports.write",
      inputSchema: {
        type: "object",
        properties: {
          reportId: { type: "string" },
          title: { type: "string" },
          widgetType: {
            type: "string",
            enum: ["NUMBER_TILE", "BAR_CHART", "LINE_CHART", "PIE_CHART", "DATA_TABLE", "PROGRESS_BAR", "PIVOT_TABLE", "CALCULATION_TREND"],
          },
          config: {
            type: "object",
            description: "Widget data config: { sourceKind, metric, timeRange: { preset }, routineStepId?, pivotColumns?, pivotGroupBy?, targetLine? }",
          },
          gridX: { type: "number", description: "Grid column position (0-11)" },
          gridY: { type: "number", description: "Grid row position" },
          gridW: { type: "number", description: "Width in grid columns (1-12)" },
          gridH: { type: "number", description: "Height in grid rows (1-20)" },
        },
        required: ["reportId", "title", "widgetType", "config"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reportId = stringArg(args, "reportId");
        if (!reportId) throw new Error("reportId is required");
        await assertReportInWorkspace(ctx, reportId);
        const result = await widgetService.addWidget(ctx.prisma, reportId, ctx.connection.userId, {
          title: stringArg(args, "title") ?? "Widget",
          widgetType: stringArg(args, "widgetType") as "NUMBER_TILE",
          config: args["config"] as Record<string, unknown>,
          gridX: numberArg(args, "gridX") ?? 0,
          gridY: numberArg(args, "gridY") ?? 0,
          gridW: numberArg(args, "gridW") ?? 6,
          gridH: numberArg(args, "gridH") ?? 4,
        } as never);
        if ("error" in result) throw toolError(result);
        return { widgetId: result.data.id };
      },
    },
    {
      name: "delete_report",
      description: "Delete a report. Only the creator or a workspace admin can delete.",
      requiredScope: "reports.write",
      inputSchema: {
        type: "object",
        properties: { reportId: { type: "string" } },
        required: ["reportId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reportId = stringArg(args, "reportId");
        if (!reportId) throw new Error("reportId is required");
        await assertReportInWorkspace(ctx, reportId);
        const result = await reportService.deleteReport(ctx.prisma, reportId, ctx.connection.userId);
        if ("error" in result) throw toolError(result);
        return { deleted: true };
      },
    },

    {
      name: "update_report",
      description: "Update a report's name or description.",
      requiredScope: "reports.write",
      inputSchema: {
        type: "object",
        properties: {
          reportId: { type: "string" },
          name: { type: "string" },
          description: { type: "string" },
        },
        required: ["reportId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reportId = stringArg(args, "reportId");
        if (!reportId) throw new Error("reportId is required");
        const patch: Record<string, unknown> = {};
        if (args["name"]) patch.name = args["name"];
        if (args["description"] !== undefined) patch.description = args["description"];
        await assertReportInWorkspace(ctx, reportId);
        const report = await ctx.prisma.report.update({ where: { id: reportId }, data: patch });
        return { id: report.id, name: report.name };
      },
    },

    {
      name: "update_report_widget",
      description: "Update an existing report widget's title or config.",
      requiredScope: "reports.write",
      inputSchema: {
        type: "object",
        properties: {
          reportId: { type: "string" },
          widgetId: { type: "string" },
          title: { type: "string" },
          config: { type: "object" },
        },
        required: ["reportId", "widgetId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const reportId = stringArg(args, "reportId");
        const widgetId = stringArg(args, "widgetId");
        if (!reportId || !widgetId) throw new Error("reportId and widgetId are required");
        await assertReportWidgetInWorkspace(ctx, reportId, widgetId);
        const result = await widgetService.updateWidget(ctx.prisma, reportId, widgetId, ctx.connection.userId, {
          ...(args["title"] ? { title: args["title"] } : {}),
          ...(args["config"] ? { config: args["config"] } : {}),
        } as Parameters<typeof widgetService.updateWidget>[4]);
        if ("error" in result) throw toolError(result);
        const widget = result.data;
        return { id: widget.id, title: widget.title };
      },
    },
  ];
}
