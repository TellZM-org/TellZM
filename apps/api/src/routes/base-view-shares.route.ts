// 058 US 13: mint and revoke routes for view shares. The service lets administrators only.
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

export default async function baseViewSharesRoute(fastify: FastifyInstance) {
  // GET /base-views/:viewId/share — current share state (preview only)
  fastify.get<{ Params: { viewId: string } }>(
    "/base-views/:viewId/share",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await svc.getShareForView(fastify.prisma, request.params.viewId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /base-views/:viewId/share — mint, returns full token ONCE
  fastify.post<{ Params: { viewId: string }; Body: { acknowledged?: boolean; expiresAt?: string } }>(
    "/base-views/:viewId/share",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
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
      const result = await svc.revokeShare(fastify.prisma, request.params.viewId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
