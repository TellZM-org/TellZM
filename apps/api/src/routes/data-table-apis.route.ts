// Feature 069 — User-Managed Data Table APIs: management API (Clerk-authenticated).
//
// CRUD for DataTableApi configs + API key issuance/revocation. US1 (this
// unit) ships create + get, following the thin-route pattern used by
// base-view-shares.route.ts — validate + delegate to
// services/data-table-api/, no Prisma or business logic here.

import type { FastifyInstance } from "fastify";
import { CreateDataTableApiSchema, UpdateDataTableApiSchema, IssueKeyInput } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import * as svc from "../services/data-table-api/data-table-api.service.js";
import * as keySvc from "../services/data-table-api/data-table-api-key.service.js";
import * as insightsSvc from "../services/data-table-api/data-table-api-insights.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "VALIDATION_ERROR") return 400;
  return 400;
}

export default async function dataTableApisRoute(fastify: FastifyInstance) {
  // GET /base-tables/:tableId/apis — discovery: every endpoint exposing this
  // table, from any creator (US3, FR-008). Refuses non-accessors with 403.
  fastify.get<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/apis",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const result = await svc.listDataTableApisForTable(
        fastify.prisma,
        request.user.id,
        request.params.tableId,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /base-tables/:tableId/apis — create an endpoint from an accessible table.
  fastify.post<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/apis",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const parsed = CreateDataTableApiSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(error("VALIDATION_ERROR", "Invalid request body", parsed.error.flatten()));
      }

      const result = await svc.createDataTableApi(
        fastify.prisma,
        request.user.id,
        request.params.tableId,
        parsed.data,
      );
      if (isServiceError(result)) {
        // Spec 078 R25/T165 — the dataApis plan refusal answers 403 through
        // the standard envelope, never the generic 400 mapping.
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /data-table-apis/:id — fetch one endpoint's config.
  fastify.get<{ Params: { id: string } }>(
    "/data-table-apis/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const result = await svc.getDataTableApi(fastify.prisma, request.user.id, request.params.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PATCH /data-table-apis/:id — edit config/status/accessMode (owner or
  // workspace admin — VR-6).
  fastify.patch<{ Params: { id: string } }>(
    "/data-table-apis/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const parsed = UpdateDataTableApiSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(error("VALIDATION_ERROR", "Invalid request body", parsed.error.flatten()));
      }

      const result = await svc.updateDataTableApi(
        fastify.prisma,
        request.user.id,
        request.params.id,
        parsed.data,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /data-table-apis/:id — soft-delete (owner or workspace admin).
  fastify.delete<{ Params: { id: string } }>(
    "/data-table-apis/:id",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const result = await svc.deleteDataTableApi(fastify.prisma, request.user.id, request.params.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /data-table-apis/:id/keys — issue an ADDITIONAL API key (owner or
  // workspace admin), feature 070. Does not revoke any existing key — an
  // endpoint may have any number of simultaneously active keys. Accepts an
  // optional `{ name }` label. The plaintext secret is returned exactly once.
  fastify.post<{ Params: { id: string }; Body: unknown }>(
    "/data-table-apis/:id/keys",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const parsed = IssueKeyInput.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send(error("VALIDATION_ERROR", parsed.error.message));
      }

      const result = await keySvc.issueKey(
        fastify.prisma,
        request.user.id,
        request.params.id,
        parsed.data.name,
      );
      if (isServiceError(result)) {
        // Same gate as creating an endpoint (dataApis plan capability).
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /data-table-apis/:id/keys — list the endpoint's active keys as
  // display metadata (owner or admin), feature 070. Never returns a
  // secret/hash.
  fastify.get<{ Params: { id: string } }>(
    "/data-table-apis/:id/keys",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const result = await keySvc.listKeys(fastify.prisma, request.user.id, request.params.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /data-table-apis/:id/keys/:keyId — revoke a key (owner or admin).
  fastify.delete<{ Params: { id: string; keyId: string } }>(
    "/data-table-apis/:id/keys/:keyId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const result = await keySvc.revokeKey(
        fastify.prisma,
        request.user.id,
        request.params.id,
        request.params.keyId,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /data-table-apis/:id/usage — read + write usage (069 US5 / 071 US4). Visible to
  // any table-accessor, not just owner/admin.
  fastify.get<{ Params: { id: string } }>(
    "/data-table-apis/:id/usage",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const result = await svc.getUsage(fastify.prisma, request.user.id, request.params.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /data-table-apis/:id/insights — aggregated access-log insights (owner/admin).
  fastify.get<{ Params: { id: string }; Querystring: { window?: string } }>(
    "/data-table-apis/:id/insights",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const windowRaw = request.query.window ?? "24h";
      if (windowRaw !== "1h" && windowRaw !== "24h" && windowRaw !== "7d") {
        return reply.status(400).send(error("VALIDATION_ERROR", "window must be 1h, 24h, or 7d"));
      }

      const result = await insightsSvc.getDataTableApiInsights(
        fastify.prisma,
        request.user.id,
        request.params.id,
        windowRaw,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /data-table-apis/:id/cache/purge — manually invalidate the endpoint's
  // cached read responses (owner or admin). Bumps cachePurgedAt.
  fastify.post<{ Params: { id: string } }>(
    "/data-table-apis/:id/cache/purge",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await svc.purgeDataTableApiCache(fastify.prisma, request.user.id, request.params.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /data-table-apis/:id/take-over — an owner or admin becomes the person it writes for (spec 088).
  fastify.post<{ Params: { id: string } }>(
    "/data-table-apis/:id/take-over",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await svc.takeOverDataTableApi(fastify.prisma, request.user.id, request.params.id);
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/data-table-apis — admin-wide listing
  // (FR-011). Workspace admins only.
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/data-table-apis",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const result = await svc.listWorkspaceDataTableApis(
        fastify.prisma,
        request.user.id,
        request.params.workspaceId,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
