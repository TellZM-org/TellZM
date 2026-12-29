import type { FastifyInstance } from "fastify";
import {
  RadarToggleSchema,
  CreateRadarPresetSchema,
  UpdateRadarPresetSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as radarService from "../services/radar.service.js";

export default async function radarRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before EVERY route in this plugin (spec 078 T056)
  //
  // Authenticating the caller is not authorising the request: these routes
  // answered any signed-in caller. The URL's workspace id (or the preset's
  // owning workspace) decides tenancy; a :workspaceId that disagrees with the
  // resolved preset 404s. Rights per contract §2a: reads view_routines,
  // writes manage_routines. Every refusal before the right check is the same
  // 404 as a missing id.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { presetId: radarService.resolveRadarPreset },
      rights: {
        "GET /workspaces/:workspaceId/radar": { capability: "view_routines" },
        "POST /workspaces/:workspaceId/radar/toggle": { capability: "manage_routines", anyReach: "ticking off a day is work other people are invited to; toggleDailyCompletion refuses the routine of somebody else" },
        "GET /workspaces/:workspaceId/radar/presets": { capability: "view_routines" },
        "POST /workspaces/:workspaceId/radar/presets": { capability: "manage_routines", anyReach: "makes something new" },
        "PATCH /workspaces/:workspaceId/radar/presets/:presetId": { capability: "manage_routines", ofOwner: true },
        "DELETE /workspaces/:workspaceId/radar/presets/:presetId": { capability: "manage_routines", ofOwner: true },
      },
    }),
  );

  // ─── GET /workspaces/:workspaceId/radar ──────────────────────
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { weekStart?: string; showArchived?: string };
  }>(
    "/workspaces/:workspaceId/radar",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }
      const { workspaceId } = request.params;
      const { weekStart, showArchived } = request.query;

      const result = await radarService.getRadarData(
        fastify.prisma,
        workspaceId,
        request.user.id,
        weekStart,
        showArchived === "true",
      );

      if (isServiceError(result)) {
        return reply.status(400).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── POST /workspaces/:workspaceId/radar/toggle ──────────────
  fastify.post<{
    Params: { workspaceId: string };
  }>(
    "/workspaces/:workspaceId/radar/toggle",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const input = validate(RadarToggleSchema, request.body);

      const result = await radarService.toggleDailyCompletion(
        fastify.prisma,
        request.user.id,
        input,
        // The routineId arrives in the body — the guard cannot see it, so the
        // service ties it to the workspace the URL names (spec 078 §2 item 5).
        request.params.workspaceId,
      );

      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── GET /workspaces/:workspaceId/radar/presets ──────────────
  fastify.get<{
    Params: { workspaceId: string };
  }>(
    "/workspaces/:workspaceId/radar/presets",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await radarService.listPresets(
        fastify.prisma,
        request.params.workspaceId,
      );

      if (isServiceError(result)) {
        return reply.status(400).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── POST /workspaces/:workspaceId/radar/presets ─────────────
  fastify.post<{
    Params: { workspaceId: string };
  }>(
    "/workspaces/:workspaceId/radar/presets",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const input = validate(CreateRadarPresetSchema, request.body);

      const result = await radarService.createPreset(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        input,
      );

      if (isServiceError(result)) {
        const status = result.error === "CONFLICT" ? 409 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // ─── PATCH /workspaces/:workspaceId/radar/presets/:presetId ──
  fastify.patch<{
    Params: { workspaceId: string; presetId: string };
  }>(
    "/workspaces/:workspaceId/radar/presets/:presetId",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const input = validate(UpdateRadarPresetSchema, request.body);

      const result = await radarService.updatePreset(
        fastify.prisma,
        request.params.presetId,
        request.user.id,
        input,
      );

      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── DELETE /workspaces/:workspaceId/radar/presets/:presetId ──
  fastify.delete<{
    Params: { workspaceId: string; presetId: string };
  }>(
    "/workspaces/:workspaceId/radar/presets/:presetId",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await radarService.deletePreset(
        fastify.prisma,
        request.params.presetId,
        request.user.id,
      );

      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
