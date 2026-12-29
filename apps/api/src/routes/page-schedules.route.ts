import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { createPageScheduleSchema, updatePageScheduleSchema } from "@axon/shared-types";
import { validate } from "../lib/validate.js";
import { workspaceGuard, resolvePageSchedule } from "../lib/workspace-guard.js";
import * as scheduleService from "../services/page/page-schedule.service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "CONFLICT") return 409;
  return 400;
}

export default async function pageSchedulesRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // The scheduleId resolver carries parentId = the schedule's templateId, so
  // the belongs rule below pins a schedule's template to the schedule's own
  // workspace (or lets a global library template through) — without it a
  // member of workspace B could trigger a schedule that instantiates ANOTHER
  // workspace's template into that other workspace. The lookup itself lives in
  // the schedule service; routes must not call Prisma. Writes are §2a "member
  // other than guest" (minRole MEMBER), and the service lets only its maker, an
  // owner or an admin change or delete one (spec 088); reading the list stays on the
  // active-member floor. The body's templateId on create is a destination id
  // the guard cannot see — createSchedule verifies it in the service.
  //
  // DELETE /page-schedules/:scheduleId is in `except` with its own route-level
  // guard (the restore-route pattern): a schedule must stay deletable by its
  // maker and by owners even when its template row is missing or belongs to another
  // workspace — deleting a bad schedule harms nobody and is how such data gets
  // cleaned up, and `belongs` cannot see the method.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { scheduleId: resolvePageSchedule },
      rights: {
        "POST /workspaces/:workspaceId/page-schedules": { minRole: "MEMBER" },
        "PATCH /page-schedules/:scheduleId": { minRole: "MEMBER" },
        "POST /page-schedules/:scheduleId/trigger": { minRole: "MEMBER" },
      },
      belongs: async (prisma, scope) => {
        if (!scope.parentId) return true;
        return scheduleService.scheduleTemplateBelongsToWorkspace(prisma, scope.parentId, scope.workspaceId);
      },
      opens: scheduleService.scheduleInUrlOpens,
      except: ["DELETE /page-schedules/:scheduleId"],
    }),
  );

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/page-schedules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await scheduleService.createSchedule(fastify.prisma, request.params.workspaceId, request.user.id, validate(createPageScheduleSchema, request.body));
      if (isServiceError(result)) {
        // Spec 078 R25/T165 — the pageAutomations plan refusal answers 403
        // through the standard envelope, never the generic 400 mapping.
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/page-schedules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await scheduleService.listSchedules(fastify.prisma, request.params.workspaceId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { scheduleId: string } }>(
    "/page-schedules/:scheduleId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await scheduleService.updateSchedule(fastify.prisma, request.params.scheduleId, request.user.id, validate(updatePageScheduleSchema, request.body));
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { scheduleId: string } }>(
    "/page-schedules/:scheduleId",
    {
      // Route-level guard (the plugin guard's except skips this route):
      // membership, an open destination and the §2a write right — no belongs, so a schedule
      // whose template is missing or foreign stays deletable.
      preHandler: workspaceGuard({
        resolvers: { scheduleId: resolvePageSchedule },
        opens: scheduleService.scheduleInUrlOpens,
        rights: { "DELETE /page-schedules/:scheduleId": { minRole: "MEMBER" } },
      }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await scheduleService.deleteSchedule(fastify.prisma, request.params.scheduleId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { scheduleId: string } }>(
    "/page-schedules/:scheduleId/trigger",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await scheduleService.triggerSchedule(fastify.prisma, request.params.scheduleId, request.user.id);
      if (isServiceError(result)) {
        // Spec 078 R25/T165 — a plan refusal (numeric page limit or the
        // pageAutomations capability) answers 403 through the standard
        // envelope, never the generic 400 mapping.
        if (isPlanError(result)) return sendPlanError(reply, result);
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
