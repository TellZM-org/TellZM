import type { FastifyInstance } from "fastify";
import * as osService from "../services/option-source.service.js";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import type { RouteRight } from "../lib/workspace-guard.js";
import { mayResolveOptionSource } from "../services/form-process/step-holder-access.js";

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "UNAUTHORIZED": return 401;
    case "VALIDATION": case "BAD_REQUEST": return 400;
    default: return 500;
  }
}

// The right each member-class route needs beyond membership (§2a): reads are
// view_forms, create/update edit_forms, delete delete_forms. sourceId →
// workspace via the resolver in option-source.service.ts.
const SOURCE_RIGHTS: Record<string, RouteRight> = {
  "GET /workspaces/:workspaceId/option-sources": { capability: "view_forms" },
  "GET /option-sources/:sourceId": { capability: "view_forms" },
  "POST /workspaces/:workspaceId/option-sources": { capability: "edit_forms", anyReach: "makes something new" },
  "PATCH /option-sources/:sourceId": { capability: "edit_forms", ofOwner: true },
  "DELETE /option-sources/:sourceId": { capability: "delete_forms", ofOwner: true },
  // GET /option-sources/:sourceId/resolve is not listed: membership here, then view_forms or holding a
  // process step whose form uses this list (services/form-process/step-holder-access.ts) in the handler.
};

export default async function optionSourcesRoutes(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before EVERY route in this plugin ────────────────
  //
  // Authenticating the caller is not authorising the request (spec 078 §2):
  // source → workspace. Routes addressed only by :workspaceId resolve through
  // the guard's identity fallback for that URL param.
  fastify.addHook("preHandler", workspaceGuard({
    resolvers: { sourceId: osService.resolveOptionSource },
    rights: SOURCE_RIGHTS,
  }));

  // List
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/option-sources",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await osService.listOptionSources(fastify.prisma, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Get
  fastify.get<{ Params: { sourceId: string } }>(
    "/option-sources/:sourceId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await osService.getOptionSource(fastify.prisma, request.params.sourceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Create
  fastify.post<{ Params: { workspaceId: string }; Body: Record<string, unknown> }>(
    "/workspaces/:workspaceId/option-sources",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await osService.createOptionSource(
        fastify.prisma, request.params.workspaceId, request.user.id, request.body as any,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // Update
  fastify.patch<{ Params: { sourceId: string }; Body: Record<string, unknown> }>(
    "/option-sources/:sourceId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await osService.updateOptionSource(fastify.prisma, request.params.sourceId, request.body);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Delete
  fastify.delete<{ Params: { sourceId: string } }>(
    "/option-sources/:sourceId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await osService.deleteOptionSource(fastify.prisma, request.params.sourceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Resolve options (returns the actual dropdown items)
  fastify.get<{ Params: { sourceId: string }; Querystring: Record<string, string | undefined> }>(
    "/option-sources/:sourceId/resolve",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      // Parse cascade filters from query: ?filter.department=E-Business&filter.active=true
      const filters: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(q)) {
        if (k.startsWith("filter.") && v) filters[k.slice(7)] = v;
      }
      // Need workspaceId for entity_list resolution — get from source
      const source = await fastify.prisma.optionSource.findUnique({ where: { id: request.params.sourceId }, select: { workspaceId: true } });
      if (!source) return reply.status(404).send(error("NOT_FOUND", "Option source not found"));
      if (!(await mayResolveOptionSource(fastify.prisma, request.user.id, source.workspaceId, request.params.sourceId))) {
        return reply.status(403).send(error("FORBIDDEN", "You do not have permission to do this"));
      }
      const result = await osService.resolveOptions(
        fastify.prisma, request.params.sourceId, source.workspaceId, request.user.id,
        Object.keys(filters).length > 0 ? filters : undefined,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
