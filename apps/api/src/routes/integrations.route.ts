import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { requireCapability } from "../lib/require-capability.js";
import * as integrationService from "../services/integration.service.js";

export default async function integrationsRoute(fastify: FastifyInstance) {
  // ─── INTEGRATION CRUD ──────────────────────────────────────────

  // GET /workspaces/:workspaceId/integrations
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { includeArchived?: string };
  }>(
    "/workspaces/:workspaceId/integrations",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const includeArchived = request.query.includeArchived === "true";
      const result = await integrationService.listIntegrations(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        { includeArchived },
      );
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /workspaces/:workspaceId/integrations
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/integrations",
    { preHandler: [fastify.requirePermission("INTEGRATION", "VIEW"), requireCapability("manage_integrations")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        provider: string;
        name: string;
        config: Record<string, unknown>;
        credentials: Record<string, unknown>;
      };

      if (!body.provider) return reply.status(400).send(error("VALIDATION_ERROR", "provider is required"));
      if (!body.name) return reply.status(400).send(error("VALIDATION_ERROR", "name is required"));
      if (!body.config) return reply.status(400).send(error("VALIDATION_ERROR", "config is required"));
      if (!body.credentials) return reply.status(400).send(error("VALIDATION_ERROR", "credentials is required"));

      const result = await integrationService.createIntegration(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        body,
      );
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result)) {
        // Spec 078 T218 — a save-time URL refusal is a client mistake: 400.
        const status =
          result.error === "VALIDATION_ERROR" ? 400 : result.error === "FORBIDDEN" ? 403 : 500;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // PATCH /integrations/:integrationId
  fastify.patch<{ Params: { integrationId: string } }>(
    "/integrations/:integrationId",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        name?: string;
        config?: Record<string, unknown>;
        credentials?: Record<string, unknown>;
        isActive?: boolean;
        archivedAt?: string | null;
      };

      const result = await integrationService.updateIntegration(
        fastify.prisma,
        request.params.integrationId,
        request.user.id,
        body,
      );
      if (isServiceError(result)) {
        // Spec 078 T218 — a save-time URL refusal is a client mistake: 400.
        const status =
          result.error === "VALIDATION_ERROR" ? 400 : result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /integrations/:integrationId
  fastify.delete<{ Params: { integrationId: string } }>(
    "/integrations/:integrationId",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await integrationService.deleteIntegration(
        fastify.prisma,
        request.params.integrationId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /integrations/:integrationId/test
  fastify.post<{ Params: { integrationId: string } }>(
    "/integrations/:integrationId/test",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await integrationService.testConnection(
        fastify.prisma,
        request.params.integrationId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 500;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /integrations/:integrationId/sync
  fastify.post<{ Params: { integrationId: string } }>(
    "/integrations/:integrationId/sync",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await integrationService.syncIntegration(
        fastify.prisma,
        request.params.integrationId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 500;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /integrations/:integrationId/logs
  fastify.get<{ Params: { integrationId: string }; Querystring: { limit?: string } }>(
    "/integrations/:integrationId/logs",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const limit = request.query.limit ? Number(request.query.limit) : 50;
      const result = await integrationService.getSyncLogs(
        fastify.prisma,
        request.params.integrationId,
        request.user.id,
        limit,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── MAPPING CRUD ──────────────────────────────────────────────

  // GET /integrations/:integrationId/mappings
  fastify.get<{ Params: { integrationId: string } }>(
    "/integrations/:integrationId/mappings",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await integrationService.listMappings(
        fastify.prisma,
        request.params.integrationId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /integrations/:integrationId/mappings
  fastify.post<{ Params: { integrationId: string } }>(
    "/integrations/:integrationId/mappings",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        direction: string;
        sourceEntity: string;
        targetEntity: string;
        fieldMap: Record<string, string>;
        filterConditions?: unknown;
        transformRules?: unknown;
        config?: Record<string, unknown>;
      };

      if (!body.direction) return reply.status(400).send(error("VALIDATION_ERROR", "direction is required"));
      if (!body.sourceEntity) return reply.status(400).send(error("VALIDATION_ERROR", "sourceEntity is required"));
      if (!body.targetEntity) return reply.status(400).send(error("VALIDATION_ERROR", "targetEntity is required"));
      if (!body.fieldMap) return reply.status(400).send(error("VALIDATION_ERROR", "fieldMap is required"));

      const result = await integrationService.createMapping(
        fastify.prisma,
        request.params.integrationId,
        request.user.id,
        body,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // PATCH /integrations/:integrationId/mappings/:mappingId
  fastify.patch<{ Params: { integrationId: string; mappingId: string } }>(
    "/integrations/:integrationId/mappings/:mappingId",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        direction?: string;
        sourceEntity?: string;
        targetEntity?: string;
        fieldMap?: Record<string, string>;
        filterConditions?: unknown;
        transformRules?: unknown;
        config?: Record<string, unknown> | null;
        isActive?: boolean;
      };

      const result = await integrationService.updateMapping(
        fastify.prisma,
        request.params.integrationId,
        request.params.mappingId,
        request.user.id,
        body,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /integrations/:integrationId/mappings/:mappingId
  fastify.delete<{ Params: { integrationId: string; mappingId: string } }>(
    "/integrations/:integrationId/mappings/:mappingId",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW", (req) => (req.params as Record<string, string>)["integrationId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await integrationService.deleteMapping(
        fastify.prisma,
        request.params.integrationId,
        request.params.mappingId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── WEBHOOK ENDPOINTS ────────────────────────────────────────

  // GET /workspaces/:workspaceId/webhook-endpoints
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/webhook-endpoints",
    { preHandler: fastify.requirePermission("INTEGRATION", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await integrationService.listWebhookEndpoints(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
      );
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      // Envelope sent directly (not via success()): the service's meta here is
      // { signatureCutoverDate }, which the success() helper cannot carry —
      // its meta parameter is typed PaginationMeta in packages/shared-types.
      return reply.send({ success: true, data: result.data, meta: result.meta });
    },
  );

  // POST /workspaces/:workspaceId/webhook-endpoints
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/webhook-endpoints",
    { preHandler: [fastify.requirePermission("INTEGRATION", "VIEW"), requireCapability("manage_integrations")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        name: string;
        events: string[];
        url?: string;
        isInbound?: boolean;
      };

      if (!body.name) return reply.status(400).send(error("VALIDATION_ERROR", "name is required"));
      if (!body.events || !Array.isArray(body.events))
        return reply.status(400).send(error("VALIDATION_ERROR", "events is required"));

      const result = await integrationService.createWebhookEndpoint(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        body,
      );
      if (isServiceError(result)) {
        // Spec 078 T165/R25 — a plan refusal answers 403 through the standard
        // envelope (D2: refusals are 403, never 400/500).
        if (isPlanError(result)) return sendPlanError(reply, result);
        // Spec 078 T218 — a save-time URL refusal is a client mistake: 400.
        const status =
          result.error === "VALIDATION_ERROR" ? 400 : result.error === "FORBIDDEN" ? 403 : 500;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // PATCH /webhook-endpoints/:endpointId
  fastify.patch<{ Params: { endpointId: string } }>(
    "/webhook-endpoints/:endpointId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body as {
        name?: string;
        url?: string;
        events?: string[];
        isActive?: boolean;
      };

      const result = await integrationService.updateWebhookEndpoint(
        fastify.prisma,
        request.params.endpointId,
        request.user.id,
        body,
      );
      if (isServiceError(result)) {
        const status =
          result.error === "NOT_FOUND" ? 404 : result.error === "VALIDATION_ERROR" ? 400 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /webhook-endpoints/:endpointId
  fastify.delete<{ Params: { endpointId: string } }>(
    "/webhook-endpoints/:endpointId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await integrationService.deleteWebhookEndpoint(
        fastify.prisma,
        request.params.endpointId,
        request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /webhook-endpoints/:endpointId/deliveries
  fastify.get<{ Params: { endpointId: string }; Querystring: { limit?: string } }>(
    "/webhook-endpoints/:endpointId/deliveries",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const limit = request.query.limit ? Number(request.query.limit) : 50;
      const result = await integrationService.getWebhookDeliveries(
        fastify.prisma,
        request.params.endpointId,
        request.user.id,
        limit,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
