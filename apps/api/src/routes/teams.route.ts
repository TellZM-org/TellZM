import type { FastifyInstance } from "fastify";
import {
  CreateTeamSchema,
  UpdateTeamSchema,
  AddTeamMemberSchema,
  ConfirmAccessLossSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { isAccessLoss } from "../services/project-access/index.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as teamService from "../services/team.service.js";
import * as teamDashboardService from "../services/team-dashboard.service.js";

export default async function teamsRoute(fastify: FastifyInstance) {
  // ─── Teams CRUD ──────────────────────────────────────────────

  // GET /workspaces/:workspaceId/teams
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/teams",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await teamService.listTeams(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /workspaces/:workspaceId/teams
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/teams",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateTeamSchema, request.body);
      const result = await teamService.createTeam(fastify.prisma, request.params.workspaceId, request.user.id, data);
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /teams/:teamId
  fastify.get<{ Params: { teamId: string } }>(
    "/teams/:teamId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await teamService.getTeam(fastify.prisma, request.params.teamId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PATCH /teams/:teamId
  fastify.patch<{ Params: { teamId: string } }>(
    "/teams/:teamId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateTeamSchema, request.body);
      const result = await teamService.updateTeam(fastify.prisma, request.params.teamId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /teams/:teamId
  fastify.delete<{ Params: { teamId: string } }>(
    "/teams/:teamId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { confirmAccessLoss } = validate(ConfirmAccessLossSchema, request.query);
      const result = await teamService.deleteTeam(fastify.prisma, request.params.teamId, request.user.id, confirmAccessLoss);
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Team Members ────────────────────────────────────────────

  // POST /teams/:teamId/members
  fastify.post<{ Params: { teamId: string } }>(
    "/teams/:teamId/members",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(AddTeamMemberSchema, request.body);
      const result = await teamService.addMember(fastify.prisma, request.params.teamId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "CONFLICT" ? 409 : result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /teams/:teamId/members/:userId
  fastify.delete<{ Params: { teamId: string; userId: string } }>(
    "/teams/:teamId/members/:userId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await teamService.removeMember(
        fastify.prisma, request.params.teamId, request.user.id, request.params.userId,
        validate(ConfirmAccessLossSchema, request.query).confirmAccessLoss,
      );
      if (isAccessLoss(result)) return reply.status(409).send(error(result.error, result.message, result.details));
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Team Dashboard & Analytics ─────────────────────────────

  // GET /teams/:teamId/dashboard
  fastify.get<{ Params: { teamId: string } }>(
    "/teams/:teamId/dashboard",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await teamDashboardService.getTeamDashboard(fastify.prisma, request.params.teamId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // GET /teams/:teamId/analytics
  fastify.get<{ Params: { teamId: string }; Querystring: { range?: string } }>(
    "/teams/:teamId/analytics",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const range = request.query.range ?? "30d";
      const result = await teamDashboardService.getTeamAnalytics(fastify.prisma, request.params.teamId, request.user.id, range);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /teams/:teamId/pins
  // Tenancy + right guard (spec 078 T057): the team decides the owning
  // workspace; members other than guests may pin (contract §2a "team pins"
  // row — no capability key). The body's taskId is checked in
  // teamDashboardService.pinTask, which the guard cannot see.
  fastify.post<{ Params: { teamId: string } }>(
    "/teams/:teamId/pins",
    {
      preHandler: workspaceGuard({
        resolvers: { teamId: teamDashboardService.resolveTeam },
        rights: { "POST /teams/:teamId/pins": { minRole: "MEMBER" } },
      }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { taskId } = request.body as { taskId: string };
      if (!taskId) return reply.status(400).send(error("VALIDATION", "taskId is required"));
      const result = await teamDashboardService.pinTask(fastify.prisma, request.params.teamId, taskId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "CONFLICT" ? 409 : result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /teams/:teamId/pins/:taskId
  fastify.delete<{ Params: { teamId: string; taskId: string } }>(
    "/teams/:teamId/pins/:taskId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await teamDashboardService.unpinTask(fastify.prisma, request.params.teamId, request.params.taskId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
