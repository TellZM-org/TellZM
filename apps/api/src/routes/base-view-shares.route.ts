// 058 US 13 — admin-gated mint/revoke routes for view shares.
import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import * as svc from "../services/base/base-view-share.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "UNSAFE_FILTER") return 400;
  if (code === "ACKNOWLEDGEMENT_REQUIRED") return 400;
  if (code === "VALIDATION") return 400;
  if (code === "CONFLICT") return 409;
  return 400;
}

async function requireWsAdmin(
  fastify: FastifyInstance,
  workspaceId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const m = await fastify.prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!m) return { ok: false, code: "NOT_FOUND", message: "View not found" };
  if (m.role !== "OWNER" && m.role !== "ADMIN") {
    return { ok: false, code: "FORBIDDEN", message: "Workspace admin required" };
  }
  return { ok: true };
}

export default async function baseViewSharesRoute(fastify: FastifyInstance) {
  // GET /base-views/:viewId/share — current share state (preview only)
  fastify.get<{ Params: { viewId: string } }>(
    "/base-views/:viewId/share",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const view = await fastify.prisma.baseView.findFirst({
        where: { id: request.params.viewId, deletedAt: null },
      });
      if (!view) return reply.status(404).send(error("NOT_FOUND", "View not found"));
      const gate = await requireWsAdmin(fastify, view.workspaceId, request.user.id);
      if (!gate.ok) return reply.status(statusFor(gate.code)).send(error(gate.code, gate.message));
      const result = await svc.getShareForView(fastify.prisma, request.params.viewId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /base-views/:viewId/share — mint, returns full token ONCE
  fastify.post<{ Params: { viewId: string }; Body: { acknowledged?: boolean; expiresAt?: string } }>(
    "/base-views/:viewId/share",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const view = await fastify.prisma.baseView.findFirst({
        where: { id: request.params.viewId, deletedAt: null },
      });
      if (!view) return reply.status(404).send(error("NOT_FOUND", "View not found"));
      const gate = await requireWsAdmin(fastify, view.workspaceId, request.user.id);
      if (!gate.ok) return reply.status(statusFor(gate.code)).send(error(gate.code, gate.message));
      const result = await svc.mintShare(
        fastify.prisma,
        request.params.viewId,
        request.user.id,
        request.body?.expiresAt,
        request.body?.acknowledged === true,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /base-views/:viewId/share — revoke (idempotent)
  fastify.delete<{ Params: { viewId: string } }>(
    "/base-views/:viewId/share",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const view = await fastify.prisma.baseView.findFirst({
        where: { id: request.params.viewId, deletedAt: null },
      });
      if (!view) return reply.status(404).send(error("NOT_FOUND", "View not found"));
      const gate = await requireWsAdmin(fastify, view.workspaceId, request.user.id);
      if (!gate.ok) return reply.status(statusFor(gate.code)).send(error(gate.code, gate.message));
      const result = await svc.revokeShare(fastify.prisma, request.params.viewId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
