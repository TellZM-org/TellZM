import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CreateProcessTemplateSchema,
  UpdateProcessTemplateSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { requireCapability } from "../lib/require-capability.js";
import * as templateService from "../services/process/template.service.js";
import * as matrixService from "../services/process/matrix.service.js";
import * as dashboardService from "../services/process/dashboard.service.js";
import * as errorLogService from "../services/process/error-log.service.js";

const CloneBodySchema = z.object({ name: z.string().min(1).max(200).optional() });

export default async function processTemplatesRoute(fastify: FastifyInstance) {
  // POST /workspaces/:workspaceId/process-templates — mark a project as a process
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/process-templates",
    { preHandler: [requireCapability("manage_processes")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateProcessTemplateSchema, request.body);
      const result = await templateService.createTemplate(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        data,
      );
      if (isServiceError(result)) {
        const status =
          result.error === "FORBIDDEN" ? 403 :
          result.error === "CONFLICT" ? 409 :
          result.error === "VALIDATION_ERROR" ? 400 :
          404;
        return reply.status(status).send(error(result.error, result.message));
      }
      fastify.socketService?.emitToWorkspace(
        request.params.workspaceId,
        "process:template_created",
        { processTemplateId: result.data.id, projectId: result.data.projectId },
      );
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/process-templates — list process library
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { archived?: string; teamId?: string; cadence?: string; sort?: string; order?: string };
  }>(
    "/workspaces/:workspaceId/process-templates",
    { preHandler: [requireCapability("view_processes")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const filters = {
        archived: q.archived === "true" || q.archived === "1",
        teamId: q.teamId,
        cadence: q.cadence,
        sort: q.sort as "name" | "updatedAt" | "createdAt" | undefined,
        order: q.order as "asc" | "desc" | undefined,
      };
      const result = await templateService.listTemplates(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        filters,
      );
      if (isServiceError(result)) {
        return reply.status(403).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /process-templates/:id
  fastify.get<{ Params: { id: string } }>(
    "/process-templates/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.getTemplate(fastify.prisma, request.params.id, request.user.id);
      if (isServiceError(result)) {
        return reply.status(404).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PATCH /process-templates/:id
  fastify.patch<{ Params: { id: string } }>(
    "/process-templates/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateProcessTemplateSchema, request.body);
      const result = await templateService.updateTemplate(
        fastify.prisma,
        request.params.id,
        request.user.id,
        data,
      );
      if (isServiceError(result)) {
        const status =
          result.error === "FORBIDDEN" ? 403 :
          result.error === "VALIDATION_ERROR" ? 400 :
          404;
        return reply.status(status).send(error(result.error, result.message));
      }
      fastify.socketService?.emitToWorkspace(
        result.data.workspaceId,
        "process:template_updated",
        { processTemplateId: result.data.id },
      );
      return reply.send(success(result.data));
    },
  );

  // DELETE /process-templates/:id — unmark
  fastify.delete<{ Params: { id: string } }>(
    "/process-templates/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.deleteTemplate(fastify.prisma, request.params.id, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /process-templates/:id/owner-history
  fastify.get<{ Params: { id: string } }>(
    "/process-templates/:id/owner-history",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.listOwnerHistory(
        fastify.prisma,
        request.params.id,
        request.user.id,
      );
      if (isServiceError(result)) {
        return reply.status(404).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/responsibility-matrix
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/responsibility-matrix",
    { preHandler: [requireCapability("view_processes")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await matrixService.getResponsibilityMatrix(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /process-templates/:id/dashboard
  fastify.get<{ Params: { id: string }; Querystring: { days?: string } }>(
    "/process-templates/:id/dashboard",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const days = request.query.days ? Number(request.query.days) : 30;
      const result = await dashboardService.getDashboard(
        fastify.prisma,
        request.params.id,
        request.user.id,
        Number.isFinite(days) ? days : 30,
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /process-templates/:id/queue
  fastify.get<{ Params: { id: string }; Querystring: { status?: string } }>(
    "/process-templates/:id/queue",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const status = (request.query.status === "overdue" || request.query.status === "all"
        ? request.query.status
        : "active") as "active" | "overdue" | "all";
      const result = await dashboardService.getQueue(
        fastify.prisma,
        request.params.id,
        request.user.id,
        status,
      );
      if (isServiceError(result)) {
        const httpStatus = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(httpStatus).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /process-templates/:id/changelog
  fastify.get<{ Params: { id: string }; Querystring: { limit?: string; offset?: string } }>(
    "/process-templates/:id/changelog",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const limit = request.query.limit ? Number(request.query.limit) : 50;
      const offset = request.query.offset ? Number(request.query.offset) : 0;

      // Inline membership check via the existing template fetch
      const template = await fastify.prisma.processTemplate.findUnique({
        where: { id: request.params.id },
        select: { id: true, workspaceId: true },
      });
      if (!template) return reply.status(404).send(error("NOT_FOUND", "Process template not found"));
      const member = await fastify.prisma.workspaceMember.findUnique({
        where: {
          workspaceId_userId: { workspaceId: template.workspaceId, userId: request.user.id },
          isActive: true,
          workspace: { deletedAt: null },
          user: { deletedAt: null },
        },
      });
      if (!member) return reply.status(404).send(error("NOT_FOUND", "Process template not found"));

      const rows = await fastify.prisma.processChangelog.findMany({
        where: { processTemplateId: request.params.id },
        include: {
          changedBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
        },
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
      });
      return reply.send(success(rows));
    },
  );

  // GET /process-templates/:id/error-logs
  fastify.get<{
    Params: { id: string };
    Querystring: { since?: string; until?: string; category?: string; limit?: string; offset?: string };
  }>(
    "/process-templates/:id/error-logs",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const result = await errorLogService.listErrorLogs(
        fastify.prisma,
        request.params.id,
        request.user.id,
        {
          since: q.since ? new Date(q.since) : undefined,
          until: q.until ? new Date(q.until) : undefined,
          category: q.category as errorLogService.ErrorReasonCategory | undefined,
          limit: q.limit ? Number(q.limit) : undefined,
          offset: q.offset ? Number(q.offset) : undefined,
        },
      );
      if (isServiceError(result)) {
        return reply.status(404).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /process-templates/:id/clone — create a new running instance
  fastify.post<{ Params: { id: string } }>(
    "/process-templates/:id/clone",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body ? validate(CloneBodySchema, request.body) : { name: undefined };
      const result = await templateService.cloneTemplate(
        fastify.prisma,
        request.params.id,
        request.user.id,
        body.name,
      );
      if (isPlanError(result)) {
        return sendPlanError(reply, result);
      }
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );
}
