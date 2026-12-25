import type { FastifyInstance } from "fastify";
import {
  PutReportScheduleSchema,
  ReportSnapshotDayParamSchema,
  ReportSnapshotDaysQuerySchema,
  ReportTileHistoryQuerySchema,
  SaveReportNowSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isPlanError, isServiceError, sendPlanError } from "../lib/service-result.js";
import { socketIdFrom } from "../lib/socket-id.js";
import { workspaceGuard, resolveReport } from "../lib/workspace-guard.js";
import { getDay, getTileHistory, listDays } from "../services/reports/snapshots/read.service.js";
import { deleteSchedule, getScheduleState, putSchedule, saveNow } from "../services/reports/snapshots/schedule.service.js";

type ReportParams = { Params: { reportId: string } };

/** Saved figures of reports (spec 084, contracts/api.md). */
export default async function reportSnapshotsRoute(fastify: FastifyInstance) {
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { reportId: resolveReport },
      rights: {
        "GET /reports/:reportId/schedule": { capability: "view_reports" },
        "PUT /reports/:reportId/schedule": { capability: "manage_reports", ofOwner: true },
        "DELETE /reports/:reportId/schedule": { capability: "manage_reports", ofOwner: true },
        "GET /reports/:reportId/snapshots": { capability: "view_reports" },
        "POST /reports/:reportId/snapshots": { capability: "manage_reports", ofOwner: true },
        "GET /reports/:reportId/snapshots/:day": { capability: "view_reports" },
        "GET /reports/:reportId/history/:widgetId": { capability: "view_reports" },
      },
    }),
  );

  // ─── Saving on, changed, off ─────────────────────────────

  fastify.get<ReportParams>("/reports/:reportId/schedule", async (request, reply) => {
    return reply.send(success(await getScheduleState(fastify.prisma, request.params.reportId)));
  });

  fastify.put<ReportParams>("/reports/:reportId/schedule", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const input = validate(PutReportScheduleSchema, request.body);
    const result = await putSchedule(fastify.prisma, request.params.reportId, request.user.id, input, socketIdFrom(request));
    if (isServiceError(result)) {
      if (isPlanError(result)) return sendPlanError(reply, result);
      return reply.status(404).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  fastify.delete<ReportParams>("/reports/:reportId/schedule", async (request, reply) => {
    return reply.send(success(await deleteSchedule(fastify.prisma, request.params.reportId, socketIdFrom(request))));
  });

  // ─── Saved figures ───────────────────────────────────────

  fastify.get<ReportParams>("/reports/:reportId/snapshots", async (request, reply) => {
    const query = validate(ReportSnapshotDaysQuerySchema, request.query);
    return reply.send(success(await listDays(fastify.prisma, request.params.reportId, query)));
  });

  fastify.post<ReportParams>("/reports/:reportId/snapshots", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const { timeZone } = validate(SaveReportNowSchema, request.body ?? {});
    const result = await saveNow(fastify.prisma, request.params.reportId, request.user.id, timeZone);
    if (isServiceError(result)) {
      return reply.status(result.error === "NOT_FOUND" ? 404 : 422).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  fastify.get<{ Params: { reportId: string; day: string } }>("/reports/:reportId/snapshots/:day", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const day = validate(ReportSnapshotDayParamSchema, request.params.day);
    const result = await getDay(fastify.prisma, request.params.reportId, day, request.user.id);
    if (isServiceError(result)) return reply.status(404).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.get<{ Params: { reportId: string; widgetId: string } }>(
    "/reports/:reportId/history/:widgetId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const query = validate(ReportTileHistoryQuerySchema, request.query);
      const { reportId, widgetId } = request.params;
      const result = await getTileHistory(fastify.prisma, reportId, widgetId, query, request.user.id);
      if (isServiceError(result)) return reply.status(404).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
