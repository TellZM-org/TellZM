/**
 * Process Review Document routes (feature 052).
 *
 * Two endpoints:
 *   GET /workspaces/:workspaceId/templates/:templateId/review-document  — blueprint mode (on-demand)
 *   GET /process-review-documents/:instanceId                           — instance mode (stored)
 */
import type { FastifyInstance } from "fastify";
import { requireInstanceReader } from "../services/form-process/engine.service.js";
import { hasCapability } from "../services/permission-resolver.service.js";
import * as svc from "../services/form-process/review-document.service.js";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "BAD_REQUEST":
    case "VALIDATION": return 400;
    case "FORBIDDEN": return 403;
    default: return 500;
  }
}

export default async function processReviewDocumentsRoute(fastify: FastifyInstance) {
  // ─── Blueprint mode: render from a template ────────────────────────────

  fastify.get<{
    Params: { workspaceId: string; templateId: string };
  }>(
    "/workspaces/:workspaceId/templates/:templateId/review-document",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const { workspaceId, templateId } = request.params;

      // Workspace ACL + cross-workspace template check (T216): non-members, people
      // without "View Processes", missing and foreign templates answer the same 404.
      const [mayView, tplWs] = await Promise.all([
        hasCapability(fastify.prisma, request.user.id, workspaceId, "view_processes"),
        fastify.prisma.formProcessTemplate.findUnique({
          where: { id: templateId },
          select: { workspaceId: true },
        }),
      ]);
      if (!mayView || !tplWs || tplWs.workspaceId !== workspaceId) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }

      const result = await svc.renderBlueprintFromTemplate(fastify.prisma, templateId);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }

      return reply.send(success(result.data));
    },
  );

  // ─── Instance mode: read stored ProcessReviewDocument ──────────────────

  fastify.get<{
    Params: { instanceId: string };
  }>(
    "/process-review-documents/:instanceId",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const { instanceId } = request.params;

      // As open as its run: "View Processes", or a step of it that the caller holds.
      if (await requireInstanceReader(fastify.prisma, instanceId, request.user.id)) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }

      const result = await svc.getReviewDocumentByInstance(fastify.prisma, instanceId, request.user.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      if (!result.data) {
        return reply.status(404).send(error("NOT_FOUND", "Review document not yet created for this instance"));
      }

      const row = result.data;
      return reply.send(
        success({
          mode: "instance" as const,
          documentId: row.id,
          status: row.status,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          frozenAt: row.frozenAt ? row.frozenAt.toISOString() : null,
          templateSnapshot: row.templateSnapshot,
          currentState: row.currentState,
        }),
      );
    },
  );
}
