/**
 * Admin endpoints for archiving a user: nothing is ever deleted. `GET .../holdings`
 * previews per-category counts of what the user currently owns/is responsible for;
 * `POST .../archive` reassigns the categories the admin picked (any category left
 * out is orphaned by definition), revokes workspace/company access, and marks the
 * user archived (`deletedAt`). Guarded by fastify.requireAdmin.
 */

import type { FastifyInstance } from "fastify";
import { ArchiveUserSchema, ArchivalAuditQuerySchema, ReassignmentCandidatesQuerySchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as archivalService from "../services/admin/user-archival.service.js";
import * as auditService from "../services/admin/archival-audit.service.js";
import * as candidatesService from "../services/admin/reassignment-candidates.service.js";

export default async function adminUserArchivalRoute(fastify: FastifyInstance) {
  fastify.addHook("preHandler", fastify.requireAdmin);

  // GET /admin/users/:userId/holdings
  fastify.get<{ Params: { userId: string } }>(
    "/admin/users/:userId/holdings",
    async (request, reply) => {
      const holdings = await archivalService.getHoldings(fastify.prisma, request.params.userId);
      return reply.send(success(holdings));
    },
  );

  // POST /admin/users/:userId/archive
  fastify.post<{ Params: { userId: string } }>(
    "/admin/users/:userId/archive",
    async (request, reply) => {
      // Unreachable in production: the `requireAdmin` preHandler above
      // already 401s and short-circuits before this handler runs when
      // `request.user` is unset. This guard exists only to narrow
      // `User | null` for the compiler, not because the route is reachable
      // unauthenticated.
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(ArchiveUserSchema, request.body ?? {});
      const result = await archivalService.archiveUser(
        fastify.prisma,
        request.params.userId,
        data,
        { id: request.user.id, email: request.user.email, name: request.user.name },
        undefined,
        fastify.redis,
      );
      if (isServiceError(result)) {
        // NOT_FOUND -> 404, LAST_ADMIN and SOLE_OWNER -> 409 (conflicts with
        // current state: the last admin cannot go, and a sole owner of a
        // workspace/company with other active members needs an ownership
        // transfer first — the SOLE_OWNER details name the blockers),
        // everything else (INVALID_RECIPIENT, UNKNOWN_CATEGORY) -> 400: both
        // are refusals rooted in bad request input, not server state.
        const status =
          result.error === "NOT_FOUND" ? 404 :
          result.error === "LAST_ADMIN" || result.error === "SOLE_OWNER" ? 409 : 400;
        const details = "details" in result ? result.details : undefined;
        return reply.status(status).send(error(result.error, result.message, details));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /admin/users/:userId/unarchive
  fastify.post<{ Params: { userId: string } }>(
    "/admin/users/:userId/unarchive",
    async (request, reply) => {
      // Unreachable in production: the `requireAdmin` preHandler above
      // already 401s and short-circuits before this handler runs when
      // `request.user` is unset. This guard exists only to narrow
      // `User | null` for the compiler, not because the route is reachable
      // unauthenticated.
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await archivalService.unarchiveUser(
        fastify.prisma,
        request.params.userId,
        { id: request.user.id, email: request.user.email, name: request.user.name },
        fastify.redis,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /admin/audit/user-archival
  fastify.get("/admin/audit/user-archival", async (request, reply) => {
    const filters = validate(ArchivalAuditQuerySchema, request.query);
    const result = await auditService.listArchivalAudit(fastify.prisma, filters);
    return reply.send(success(result));
  });

  // GET /admin/users/:userId/reassignment-candidates
  fastify.get<{ Params: { userId: string } }>(
    "/admin/users/:userId/reassignment-candidates",
    async (request, reply) => {
      const filters = validate(ReassignmentCandidatesQuerySchema, request.query);
      const exists = await candidatesService.userExists(fastify.prisma, request.params.userId);
      if (!exists) return reply.status(404).send(error("NOT_FOUND", "User not found"));
      const result = await candidatesService.listReassignmentCandidates(
        fastify.prisma,
        request.params.userId,
        filters,
      );
      return reply.send(success(result));
    },
  );
}
