import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard, resolveIntegrationMapping } from "../lib/workspace-guard.js";
import { notConfigured } from "../lib/optional-services.js";
import { getOAuth2Client } from "../services/google-sheets/client.js";
import { findOwnActiveIntegration } from "../services/google-sheets/oauth.service.js";
import { listSpreadsheets } from "../services/google-sheets/google-drive.service.js";
import { listTabs, readTab } from "../services/google-sheets/google-sheets.service.js";
import { inferColumnType } from "../services/google-sheets/type-infer.js";
import * as mappingService from "../services/google-sheets/mapping.service.js";
import type { PullMappingConfig } from "@axon/shared-types";

// Review R3 (spec 078 T076, F4): the rule lives in the oauth service — the
// caller must be an ACTIVE member of the named workspace AND the creator of
// its active GOOGLE_SHEETS integration. A deactivated member (or a member of
// a soft-deleted workspace) gets null, the same as "not connected".
function requireIntegration(
  prisma: FastifyInstance["prisma"],
  workspaceId: string,
  userId: string,
): Promise<string | null> {
  return findOwnActiveIntegration(prisma, workspaceId, userId);
}

function gate<T>(
  reply: T & { status: (n: number) => { send: (b: unknown) => unknown } },
): boolean {
  const refusal = notConfigured("googleSheets", "Google Sheets");
  if (refusal) reply.status(409).send(refusal);
  return refusal === null;
}

const CreateMappingSchema = z.object({
  workspaceId: z.string().min(1),
  direction: z.enum(["pull", "push"]),
  config: z.record(z.string(), z.unknown()),
});

const UpdateMappingSchema = z.object({
  intervalMinutes: z.number().int().optional(),
  onMissing: z.enum(["keep", "soft_delete"]).optional(),
  columnMap: z.array(z.record(z.string(), z.unknown())).optional(),
  keyColumnIndex: z.number().int().optional(),
});

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "NO_INTEGRATION") return 403;
  if (code === "MAPPING_CONFLICT") return 409;
  if (code === "DUPLICATE_INTEGRATION") return 409;
  if (code === "NOT_IMPLEMENTED") return 501;
  return 400;
}

export default async function integrationsGoogleRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before every member-class route in this plugin ────
  //
  // Authenticating the caller is not authorising the request (spec 078,
  // contracts/access-control.md §2): the mapping routes are addressed by
  // :mappingId, which resolves mapping → integration → workspace, so without
  // this a signed-in stranger could read, pause, trigger, edit or delete
  // another workspace's sheet-sync mappings by id. One plugin-level
  // preHandler resolves the owning workspace, requires an ACTIVE membership
  // (404 to strangers — the same body as a missing id), then checks the
  // route's right from §2a: read AND write are both `manage_integrations`
  // (the built-in Member role holds none, so a plain member is refused 403).
  //
  // `except` — routes with no URL id to resolve or outside this task:
  //   - the four wizard/integration routes each resolve the caller's OWN
  //     integration (createdById filter) and are not part of this family;
  //   - the mapping LIST and CREATE carry their workspaceId / target table in
  //     the QUERY / BODY, which the URL guard cannot see — mapping.service
  //     enforces membership + `manage_integrations` there.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { mappingId: resolveIntegrationMapping },
      rights: {
        "GET /integrations/google/mappings/:mappingId": { capability: "manage_integrations" },
        "PATCH /integrations/google/mappings/:mappingId": { capability: "manage_integrations" },
        "POST /integrations/google/mappings/:mappingId/pause": { capability: "manage_integrations" },
        "POST /integrations/google/mappings/:mappingId/resume": { capability: "manage_integrations" },
        "POST /integrations/google/mappings/:mappingId/sync-now": { capability: "manage_integrations" },
        "DELETE /integrations/google/mappings/:mappingId": { capability: "manage_integrations" },
        "GET /integrations/google/mappings/:mappingId/runs": { capability: "manage_integrations" },
      },
      except: [
        "GET /integrations/google/spreadsheets",
        "GET /integrations/google/tabs",
        "POST /integrations/google/preview-pull",
        "GET /integrations/google/integration",
        "GET /integrations/google/mappings",
        "POST /integrations/google/mappings",
      ],
    }),
  );

  // ─── Wizard helpers ──────────────────────────────────────

  fastify.get<{ Querystring: { workspaceId?: string; q?: string; pageToken?: string } }>(
    "/integrations/google/spreadsheets",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const { workspaceId } = request.query;
      if (!workspaceId) return reply.status(400).send(error("VALIDATION", "workspaceId required"));
      const integrationId = await requireIntegration(fastify.prisma, workspaceId, request.user.id);
      if (!integrationId) {
        return reply.status(403).send(error("NO_INTEGRATION", "Connect Google Sheets first"));
      }
      try {
        const oauth2Client = await getOAuth2Client(fastify.prisma, integrationId);
        const result = await listSpreadsheets(oauth2Client, {
          q: request.query.q,
          pageToken: request.query.pageToken,
        });
        return reply.send(success(result));
      } catch (e) {
        const message = e instanceof Error ? e.message : "Google API error";
        return reply.status(502).send(error("GOOGLE_API_ERROR", message));
      }
    },
  );

  fastify.get<{ Querystring: { workspaceId?: string; spreadsheetId?: string } }>(
    "/integrations/google/tabs",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const { workspaceId, spreadsheetId } = request.query;
      if (!workspaceId || !spreadsheetId) {
        return reply.status(400).send(error("VALIDATION", "workspaceId and spreadsheetId required"));
      }
      const integrationId = await requireIntegration(fastify.prisma, workspaceId, request.user.id);
      if (!integrationId) return reply.status(403).send(error("NO_INTEGRATION", "Connect first"));
      try {
        const oauth2Client = await getOAuth2Client(fastify.prisma, integrationId);
        const result = await listTabs(oauth2Client, spreadsheetId);
        return reply.send(success(result));
      } catch (e) {
        const message = e instanceof Error ? e.message : "Google API error";
        return reply.status(502).send(error("GOOGLE_API_ERROR", message));
      }
    },
  );

  fastify.post<{ Body: { workspaceId: string; spreadsheetId: string; sheetId: number; sheetTitle: string } }>(
    "/integrations/google/preview-pull",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const { workspaceId, spreadsheetId, sheetTitle } = request.body;
      if (!workspaceId || !spreadsheetId || !sheetTitle) {
        return reply.status(400).send(error("VALIDATION", "workspaceId, spreadsheetId, sheetTitle required"));
      }
      const integrationId = await requireIntegration(fastify.prisma, workspaceId, request.user.id);
      if (!integrationId) return reply.status(403).send(error("NO_INTEGRATION", "Connect first"));
      try {
        const oauth2Client = await getOAuth2Client(fastify.prisma, integrationId);
        const { headers, rows } = await readTab(oauth2Client, spreadsheetId, sheetTitle, 100);
        const inferredTypes = headers.map((header, columnIndex) => {
          const columnValues = rows.map((r) => (r[columnIndex] ?? "").toString()).filter((v) => v.length > 0);
          return {
            columnIndex,
            header,
            inferredType: inferColumnType(columnValues),
          };
        });
        return reply.send(
          success({
            headers,
            sampleRows: rows.slice(0, 10),
            inferredTypes,
            totalRowCount: rows.length,
          }),
        );
      } catch (e) {
        const message = e instanceof Error ? e.message : "Google API error";
        return reply.status(502).send(error("GOOGLE_API_ERROR", message));
      }
    },
  );

  // ─── Integration + mapping CRUD ──────────────────────────

  fastify.get<{ Querystring: { workspaceId?: string } }>(
    "/integrations/google/integration",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const { workspaceId } = request.query;
      if (!workspaceId) return reply.status(400).send(error("VALIDATION", "workspaceId required"));
      // Review R3 (F4) — the creator must ALSO be an active member of the
      // live workspace; the check lives in findOwnActiveIntegration (oauth
      // service), shared with the other wizard routes.
      const integrationId = await findOwnActiveIntegration(fastify.prisma, workspaceId, request.user.id);
      if (!integrationId) return reply.status(404).send(error("NOT_FOUND", "No integration"));
      const integration = await fastify.prisma.integration.findUnique({
        where: { id: integrationId },
        include: { _count: { select: { mappings: true } } },
      });
      if (!integration) return reply.status(404).send(error("NOT_FOUND", "No integration"));
      const creds = integration.credentials as unknown as {
        googleAccountEmail?: string;
        grantedScopes?: string[];
      };
      const cfg = (integration.config ?? {}) as Record<string, unknown>;
      return reply.send(
        success({
          id: integration.id,
          workspaceId: integration.workspaceId,
          createdById: integration.createdById,
          googleAccountEmail: creds.googleAccountEmail ?? "",
          grantedScopes: creds.grantedScopes ?? [],
          authStatus: (cfg["authStatus"] as string) ?? "ok",
          lastSyncAt: integration.lastSyncAt ? integration.lastSyncAt.toISOString() : null,
          createdAt: integration.createdAt.toISOString(),
          updatedAt: integration.updatedAt.toISOString(),
          mappingCount: integration._count.mappings,
        }),
      );
    },
  );

  fastify.get<{ Querystring: { workspaceId?: string } }>(
    "/integrations/google/mappings",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const { workspaceId } = request.query;
      if (!workspaceId) return reply.status(400).send(error("VALIDATION", "workspaceId required"));
      // workspaceId rides the QUERY — membership + the §2a right are enforced
      // inside the service (see the plugin guard's `except` note).
      const result = await mappingService.listMappings(fastify.prisma, workspaceId, request.user.id);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { mappingId: string } }>(
    "/integrations/google/mappings/:mappingId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const result = await mappingService.getMapping(fastify.prisma, request.params.mappingId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const runs = await fastify.prisma.integrationSyncLog.findMany({
        where: { mappingId: request.params.mappingId },
        orderBy: { startedAt: "desc" },
        take: 20,
      });
      return reply.send(success({ mapping: result.data, runs }));
    },
  );

  fastify.post("/integrations/google/mappings", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (!gate(reply)) return;
    const data = validate(CreateMappingSchema, request.body);
    if (data.direction === "pull") {
      const result = await mappingService.createPullMapping(fastify.prisma, {
        workspaceId: data.workspaceId,
        userId: request.user.id,
        config: data.config as unknown as PullMappingConfig,
      });
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    }
    return reply.status(501).send(error("NOT_IMPLEMENTED", "Push mappings are implemented in US2"));
  });

  fastify.patch<{ Params: { mappingId: string } }>(
    "/integrations/google/mappings/:mappingId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const data = validate(UpdateMappingSchema, request.body);
      const result = await mappingService.updateMapping(
        fastify.prisma,
        request.params.mappingId,
        data as Parameters<typeof mappingService.updateMapping>[2],
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { mappingId: string } }>(
    "/integrations/google/mappings/:mappingId/pause",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const result = await mappingService.pauseMapping(fastify.prisma, request.params.mappingId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  fastify.post<{ Params: { mappingId: string } }>(
    "/integrations/google/mappings/:mappingId/resume",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const result = await mappingService.resumeMapping(fastify.prisma, request.params.mappingId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  fastify.post<{ Params: { mappingId: string } }>(
    "/integrations/google/mappings/:mappingId/sync-now",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const result = await mappingService.syncNow(request.params.mappingId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(202).send(success(result.data));
    },
  );

  fastify.delete<{ Params: { mappingId: string } }>(
    "/integrations/google/mappings/:mappingId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const result = await mappingService.deleteMapping(fastify.prisma, request.params.mappingId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  fastify.get<{ Params: { mappingId: string }; Querystring: { limit?: string } }>(
    "/integrations/google/mappings/:mappingId/runs",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      if (!gate(reply)) return;
      const limit = Math.min(Number.parseInt(request.query.limit ?? "50", 10), 200);
      const runs = await fastify.prisma.integrationSyncLog.findMany({
        where: { mappingId: request.params.mappingId },
        orderBy: { startedAt: "desc" },
        take: limit,
      });
      return reply.send(success({ items: runs, nextCursor: null }));
    },
  );
}
