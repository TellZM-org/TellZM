import type { FastifyInstance } from "fastify";
import {
  CreateReportSchema,
  UpdateReportSchema,
  CreateWidgetSchema,
  UpdateWidgetSchema,
  BatchLayoutSchema,
  ReportDataRequestSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard, resolveReport } from "../lib/workspace-guard.js";
import * as reportService from "../services/reports/report.service.js";
import * as widgetService from "../services/reports/widget.service.js";
import { executeReportQueries } from "../services/reports/query-engine.js";
import { seedSystemTemplates } from "../services/reports/seed-templates.js";

let _seeded = false;

export default async function reportsRoute(fastify: FastifyInstance) {
  // Seed system templates once on first request (lazy init)
  fastify.addHook("onRequest", async () => {
    if (!_seeded) {
      _seeded = true;
      try { await seedSystemTemplates(fastify.prisma); } catch { /* silent — already seeded */ }
    }
  });

  // ─── Tenancy + capability guard for all routes in this plugin (T056/T216/T223) ──
  //
  // The report in the URL (or :workspaceId) decides tenancy; a :widgetId must
  // belong to that report. Non-members and missing ids answer the same 404
  // body. Rights per contract §2a: reads view_reports, create create_reports,
  // writes and duplicate manage_reports. Service-level creator-or-admin checks
  // remain in place for edit/delete/widget mutations.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { reportId: resolveReport },
      belongs: widgetService.widgetBelongsToReport,
      rights: {
        "POST /workspaces/:workspaceId/reports": { capability: "create_reports" },
        "GET /workspaces/:workspaceId/reports": { capability: "view_reports" },
        "GET /reports/:reportId": { capability: "view_reports" },
        "PATCH /reports/:reportId": { capability: "manage_reports", ofOwner: true },
        "DELETE /reports/:reportId": { capability: "manage_reports", ofOwner: true },
        "POST /reports/:reportId/duplicate": { capability: "create_reports" },
        "POST /reports/:reportId/widgets": { capability: "manage_reports", ofOwner: true },
        "PATCH /reports/:reportId/widgets/:widgetId": { capability: "manage_reports", ofOwner: true },
        "DELETE /reports/:reportId/widgets/:widgetId": { capability: "manage_reports", ofOwner: true },
        "PUT /reports/:reportId/widgets/layout": { capability: "manage_reports", ofOwner: true },
        "POST /reports/:reportId/data": { capability: "view_reports" },
        "POST /reports/:reportId/export/csv": { capability: "view_reports" },
        "GET /workspaces/:workspaceId/report-templates": { capability: "view_reports" },
        "POST /workspaces/:workspaceId/report-templates": { capability: "manage_reports" },
        "POST /workspaces/:workspaceId/report-templates/:templateId/instantiate": { capability: "create_reports" },
        "DELETE /workspaces/:workspaceId/report-templates/:templateId": { capability: "manage_reports" },
        "GET /reports/:reportId/snapshots": { capability: "view_reports" },
        "POST /reports/:reportId/snapshots": { capability: "manage_reports", ofOwner: true },
        "GET /reports/:reportId/snapshots/:widgetId/trend": { capability: "view_reports" },
        "PUT /reports/:reportId/schedule": { capability: "manage_reports", ofOwner: true },
        "GET /reports/:reportId/schedule": { capability: "view_reports" },
        "DELETE /reports/:reportId/schedule": { capability: "manage_reports", ofOwner: true },
      },
    }),
  );
  // ─── REPORT CRUD ─────────────────────────────────���────────

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/reports",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateReportSchema, request.body);
      const result = await reportService.createReport(fastify.prisma, request.params.workspaceId, request.user.id, data);
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/reports",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await reportService.listReports(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { reportId: string } }>(
    "/reports/:reportId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await reportService.getReport(fastify.prisma, request.params.reportId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { reportId: string } }>(
    "/reports/:reportId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateReportSchema, request.body);
      const result = await reportService.updateReport(fastify.prisma, request.params.reportId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { reportId: string } }>(
    "/reports/:reportId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await reportService.deleteReport(fastify.prisma, request.params.reportId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { reportId: string } }>(
    "/reports/:reportId/duplicate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await reportService.duplicateReport(fastify.prisma, request.params.reportId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success({ reportId: result.data.id }));
    },
  );

  // ─── WIDGET CRUD ──────────────────────────────────────────

  fastify.post<{ Params: { reportId: string } }>(
    "/reports/:reportId/widgets",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateWidgetSchema, request.body);
      const result = await widgetService.addWidget(fastify.prisma, request.params.reportId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { reportId: string; widgetId: string } }>(
    "/reports/:reportId/widgets/:widgetId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateWidgetSchema, request.body);
      const result = await widgetService.updateWidget(fastify.prisma, request.params.reportId, request.params.widgetId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { reportId: string; widgetId: string } }>(
    "/reports/:reportId/widgets/:widgetId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await widgetService.deleteWidget(fastify.prisma, request.params.reportId, request.params.widgetId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.put<{ Params: { reportId: string } }>(
    "/reports/:reportId/widgets/layout",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(BatchLayoutSchema, request.body);
      const result = await widgetService.batchUpdateLayout(fastify.prisma, request.params.reportId, request.user.id, data.items);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── BATCHED DATA FETCH ───────────────────────────────────

  fastify.post<{ Params: { reportId: string } }>(
    "/reports/:reportId/data",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(ReportDataRequestSchema, request.body);

      const workspaceId = request.guardedWorkspaceId;
      if (!workspaceId) return reply.status(404).send(error("NOT_FOUND", "Not found"));

      const result = await executeReportQueries(
        fastify.prisma,
        workspaceId,
        request.user.id,
        body.widgetConfigs,
      );
      return reply.send(success(result));
    },
  );

  // ─── CSV EXPORT ───────────────────────────────────────────

  fastify.post<{ Params: { reportId: string } }>(
    "/reports/:reportId/export/csv",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { exportCsvArchive } = await import("../services/reports/export.service.js");
      const result = await exportCsvArchive(fastify.prisma, request.params.reportId, request.user.id);
      if ("error" in result && typeof result.error === "string" && result.error !== "") {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, (result as { message: string }).message));
      }
      // Return as JSON array of {name, content} — the client builds the download
      return reply.send(success((result as { data: unknown }).data));
    },
  );

  // ─── TEMPLATES ────────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/report-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { listTemplates } = await import("../services/reports/template.service.js");
      const templates = await listTemplates(fastify.prisma, request.params.workspaceId);
      return reply.send(success(templates));
    },
  );

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/report-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { CreateTemplateSchema } = await import("@axon/shared-types");
      const body = validate(CreateTemplateSchema, request.body);
      const { createTemplateFromReport } = await import("../services/reports/template.service.js");
      const result = await createTemplateFromReport(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        body.sourceReportId,
        body.name,
        body.description,
        body.category,
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.post<{ Params: { workspaceId: string; templateId: string } }>(
    "/workspaces/:workspaceId/report-templates/:templateId/instantiate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = (request.body ?? {}) as { name?: string };
      const { instantiateTemplate } = await import("../services/reports/template.service.js");
      const result = await instantiateTemplate(
        fastify.prisma,
        request.params.templateId,
        request.params.workspaceId,
        request.user.id,
        body.name,
      );
      if (isServiceError(result)) {
        return reply.status(404).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.delete<{ Params: { workspaceId: string; templateId: string } }>(
    "/workspaces/:workspaceId/report-templates/:templateId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { deleteTemplate } = await import("../services/reports/template.service.js");
      const result = await deleteTemplate(
        fastify.prisma,
        request.params.templateId,
        request.user.id,
        request.params.workspaceId,
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── SNAPSHOTS (feature 041) ─────────────────────────────

  fastify.get<{ Params: { reportId: string }; Querystring: { from?: string; to?: string; limit?: string } }>(
    "/reports/:reportId/snapshots",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { listSnapshots } = await import("../services/reports/snapshot.service.js");
      const result = await listSnapshots(fastify.prisma, request.params.reportId, request.query.from, request.query.to, Number(request.query.limit) || 90);
      return reply.send(success(result));
    },
  );

  fastify.post<{ Params: { reportId: string } }>(
    "/reports/:reportId/snapshots",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { createSnapshot } = await import("../services/reports/snapshot.service.js");
      const snap = await createSnapshot(fastify.prisma, request.params.reportId);
      return reply.status(201).send(success(snap));
    },
  );

  fastify.get<{ Params: { reportId: string; widgetId: string }; Querystring: { from?: string; to?: string } }>(
    "/reports/:reportId/snapshots/:widgetId/trend",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { getWidgetTrend } = await import("../services/reports/snapshot.service.js");
      const result = await getWidgetTrend(fastify.prisma, request.params.reportId, request.params.widgetId, request.query.from, request.query.to);
      return reply.send(success(result));
    },
  );

  // ─── Report schedules — 410 NOT_AVAILABLE (spec 078 T112, research R23) ────
  //
  // Scheduled report delivery has no real worker behind it, so the three
  // schedule routes answer 410 until it exists (contract api-changes.md §1).
  // The plugin-level workspaceGuard still runs first: an outsider gets the
  // standard 404 and a member without the capability a 403, exactly as for
  // any other route here; an entitled member gets the honest 410.
  fastify.put<{ Params: { reportId: string } }>(
    "/reports/:reportId/schedule",
    async (_request, reply) => {
      return reply.status(410).send(error("NOT_AVAILABLE", "Report schedules are not available yet"));
    },
  );

  fastify.get<{ Params: { reportId: string } }>(
    "/reports/:reportId/schedule",
    async (_request, reply) => {
      return reply.status(410).send(error("NOT_AVAILABLE", "Report schedules are not available yet"));
    },
  );

  fastify.delete<{ Params: { reportId: string } }>(
    "/reports/:reportId/schedule",
    async (_request, reply) => {
      return reply.status(410).send(error("NOT_AVAILABLE", "Report schedules are not available yet"));
    },
  );
}
