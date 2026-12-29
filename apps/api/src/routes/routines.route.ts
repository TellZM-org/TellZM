import type { FastifyInstance } from "fastify";
import {
  CreateRoutineSchema,
  UpdateRoutineSchema,
  CreateRoutineTaskSchema,
  UpdateRoutineTaskSchema,
  InviteParticipantSchema,
  AddDependencySchema,
  CompleteRoutineTaskSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as routineService from "../services/routine.service.js";

export default async function routinesRoute(fastify: FastifyInstance) {
  // Plugin-level tenancy + capability guard (spec 078 T057 & T223): the
  // routine in the URL (or :workspaceId) decides the owning workspace; :runId
  // and :runTaskId must belong to that routine (runBelongsToRoutine). Rights
  // per contract §2a: reads view_routines, create create_routines, writes
  // manage_routines. requirePermission after it only refuses a
  // guest without a grant (spec 088).
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { routineId: routineService.resolveRoutine },
      belongs: routineService.runBelongsToRoutine,
      rights: {
        "GET /workspaces/:workspaceId/routines": { capability: "view_routines" },
        "GET /routines/:routineId": { capability: "view_routines" },
        "POST /workspaces/:workspaceId/routines": { capability: "create_routines" },
        "PATCH /routines/:routineId": { capability: "manage_routines", ofOwner: true },
        "DELETE /routines/:routineId": { capability: "manage_routines", ofOwner: true },
        "POST /routines/:routineId/tasks": { capability: "manage_routines", ofOwner: true },
        "PATCH /routines/:routineId/tasks/:taskId": { capability: "manage_routines", ofOwner: true },
        "DELETE /routines/:routineId/tasks/:taskId": { capability: "manage_routines", ofOwner: true },
        "POST /routines/:routineId/tasks/reorder": { capability: "manage_routines", ofOwner: true },
        "POST /routines/:routineId/participants": { capability: "manage_routines", ofOwner: true },
        "DELETE /routines/:routineId/participants/:participantId": { capability: "manage_routines", ofOwner: true },
        "POST /routines/:routineId/runs": { capability: "manage_routines", ofOwner: true },
        "GET /routines/:routineId/runs": { capability: "view_routines" },
        "PATCH /routines/:routineId/runs/:runId/tasks/:runTaskId": { capability: "manage_routines", anyReach: "ticking off steps is work other people are invited to; toggleRunTask protects the step of somebody else" },
        "DELETE /routines/:routineId/runs/:runId/tasks/:runTaskId": { capability: "manage_routines", ofOwner: true },
        "DELETE /routines/:routineId/runs/:runId": { capability: "manage_routines", ofOwner: true },
        "POST /routines/:routineId/runs/:runId/skip": { capability: "manage_routines", ofOwner: true },
        "GET /routines/:routineId/metrics": { capability: "view_routines" },
        "POST /routines/:routineId/tasks/:taskId/dependencies": { capability: "manage_routines", ofOwner: true },
        "DELETE /routines/:routineId/tasks/:taskId/dependencies/:dependsOnId": { capability: "manage_routines", ofOwner: true },
      },
    }),
  );
  // ─── Routines CRUD ────────────────────────────────────────────

  // GET /workspaces/:workspaceId/routines
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/routines",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.listRoutines(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /routines/:routineId
  fastify.get<{ Params: { routineId: string } }>(
    "/routines/:routineId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.getRoutine(fastify.prisma, request.params.routineId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /workspaces/:workspaceId/routines
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/routines",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateRoutineSchema, request.body);
      const result = await routineService.createRoutine(fastify.prisma, request.params.workspaceId, request.user.id, data);
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // PATCH /routines/:routineId
  fastify.patch<{ Params: { routineId: string } }>(
    "/routines/:routineId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateRoutineSchema, request.body);
      const result = await routineService.updateRoutine(fastify.prisma, request.params.routineId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /routines/:routineId
  fastify.delete<{ Params: { routineId: string } }>(
    "/routines/:routineId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.deleteRoutine(fastify.prisma, request.params.routineId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Routine Tasks ────────────────────────────────────────────

  // POST /routines/:routineId/tasks
  fastify.post<{ Params: { routineId: string } }>(
    "/routines/:routineId/tasks",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateRoutineTaskSchema, request.body);
      const result = await routineService.addTask(fastify.prisma, request.params.routineId, request.user.id, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // PATCH /routines/:routineId/tasks/:taskId
  fastify.patch<{ Params: { routineId: string; taskId: string } }>(
    "/routines/:routineId/tasks/:taskId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateRoutineTaskSchema, request.body);
      const result = await routineService.updateTask(
        fastify.prisma, request.params.routineId, request.params.taskId, request.user.id, data,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /routines/:routineId/tasks/:taskId
  fastify.delete<{ Params: { routineId: string; taskId: string } }>(
    "/routines/:routineId/tasks/:taskId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.deleteTask(
        fastify.prisma, request.params.routineId, request.params.taskId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /routines/:routineId/tasks/reorder
  fastify.post<{ Params: { routineId: string }; Body: { items: Array<{ id: string; parentId: string | null }> } }>(
    "/routines/:routineId/tasks/reorder",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      if (
        !body ||
        !Array.isArray(body.items) ||
        !body.items.every(
          (it) =>
            it &&
            typeof it === "object" &&
            typeof it.id === "string" &&
            (it.parentId === null || typeof it.parentId === "string"),
        )
      ) {
        return reply
          .status(400)
          .send(error("VALIDATION", "items must be an array of { id: string; parentId: string | null }"));
      }
      const result = await routineService.reorderTasks(
        fastify.prisma, request.params.routineId, request.user.id, body.items,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "VALIDATION" ? 400 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Participants ─────────────────────────────────────────────

  // POST /routines/:routineId/participants
  fastify.post<{ Params: { routineId: string } }>(
    "/routines/:routineId/participants",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(InviteParticipantSchema, request.body);
      const result = await routineService.inviteParticipant(
        fastify.prisma, request.params.routineId, request.user.id, data,
      );
      if (isServiceError(result)) {
        const status = result.error === "CONFLICT" ? 409 : result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /routines/:routineId/participants/:participantId
  fastify.delete<{ Params: { routineId: string; participantId: string } }>(
    "/routines/:routineId/participants/:participantId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.removeParticipant(
        fastify.prisma, request.params.routineId, request.params.participantId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Runs ─────────────────────────────────────────────────────

  // POST /routines/:routineId/runs — start a new run
  fastify.post<{ Params: { routineId: string } }>(
    "/routines/:routineId/runs",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.createRun(fastify.prisma, request.params.routineId, request.user.id);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /routines/:routineId/runs — list runs
  fastify.get<{ Params: { routineId: string }; Querystring: { limit?: string } }>(
    "/routines/:routineId/runs",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const limit = request.query.limit ? parseInt(request.query.limit, 10) : 20;
      const result = await routineService.listRuns(fastify.prisma, request.params.routineId, request.user.id, limit);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // PATCH /routines/:routineId/runs/:runId/tasks/:runTaskId — toggle task completion
  fastify.patch<{ Params: { routineId: string; runId: string; runTaskId: string } }>(
    "/routines/:routineId/runs/:runId/tasks/:runTaskId",
    {
      preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CompleteRoutineTaskSchema, request.body);
      const result = await routineService.toggleRunTask(
        fastify.prisma, request.params.routineId, request.params.runId,
        request.params.runTaskId, request.user.id, data,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "FORBIDDEN" ? 403 : result.error === "VALIDATION" ? 400 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /routines/:routineId/runs/:runId/tasks/:runTaskId — delete one step
  fastify.delete<{ Params: { routineId: string; runId: string; runTaskId: string } }>(
    "/routines/:routineId/runs/:runId/tasks/:runTaskId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.deleteRunTask(
        fastify.prisma, request.params.routineId, request.params.runId,
        request.params.runTaskId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /routines/:routineId/runs/:runId — soft-delete a run with audit
  fastify.delete<{ Params: { routineId: string; runId: string } }>(
    "/routines/:routineId/runs/:runId",
    {
      preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const run = await fastify.prisma.routineRun.findUnique({ where: { id: request.params.runId } });
      if (!run || run.routineId !== request.params.routineId) {
        return reply.status(404).send(error("NOT_FOUND", "Run not found"));
      }
      if (run.deletedAt) {
        return reply.status(404).send(error("NOT_FOUND", "Run already deleted"));
      }

      await fastify.prisma.routineRun.update({
        where: { id: request.params.runId },
        // Mark the run "not done" on deletion so metrics can distinguish a
        // user-discarded run from a system-missed one (soft-delete still hides
        // it from the normal run list).
        data: { deletedAt: new Date(), deletedById: request.user.id, status: "NOT_DONE" },
      });

      // Log the deletion
      fastify.log.info({
        action: "routine_run_deleted",
        routineId: request.params.routineId,
        runId: request.params.runId,
        deletedBy: request.user.id,
        deletedByEmail: request.user.email,
        deletedAt: new Date().toISOString(),
        runStatus: run.status,
        runScheduledAt: run.scheduledAt?.toISOString(),
      });

      return reply.send(success({
        deleted: true,
        runId: request.params.runId,
        deletedBy: request.user.id,
        deletedAt: new Date().toISOString(),
      }));
    },
  );

  // POST /routines/:routineId/runs/:runId/skip — skip a run
  fastify.post<{ Params: { routineId: string; runId: string } }>(
    "/routines/:routineId/runs/:runId/skip",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.skipRun(
        fastify.prisma, request.params.routineId, request.params.runId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Metrics ───────────────────────────────────────────────────

  // GET /routines/:routineId/metrics
  fastify.get<{ Params: { routineId: string }; Querystring: { taskId?: string; range?: string } }>(
    "/routines/:routineId/metrics",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.getRoutineMetrics(
        fastify.prisma,
        request.params.routineId,
        request.user.id,
        request.query.taskId,
        request.query.range,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── Task Dependencies ────────────────────────────────────────

  // POST /routines/:routineId/tasks/:taskId/dependencies
  fastify.post<{ Params: { routineId: string; taskId: string } }>(
    "/routines/:routineId/tasks/:taskId/dependencies",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(AddDependencySchema, request.body);
      const result = await routineService.addDependency(
        fastify.prisma, request.params.routineId, request.params.taskId, data.dependsOnId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "VALIDATION" ? 400 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // DELETE /routines/:routineId/tasks/:taskId/dependencies/:dependsOnId
  fastify.delete<{ Params: { routineId: string; taskId: string; dependsOnId: string } }>(
    "/routines/:routineId/tasks/:taskId/dependencies/:dependsOnId",
    { preHandler: fastify.requirePermission("ROUTINE", "VIEW", (req) => (req.params as Record<string, string>)["routineId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await routineService.removeDependency(
        fastify.prisma, request.params.routineId, request.params.taskId, request.params.dependsOnId, request.user.id,
      );
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
