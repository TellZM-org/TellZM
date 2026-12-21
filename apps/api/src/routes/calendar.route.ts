import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { queryRange } from "../services/calendar/master-calendar.service.js";
import * as subService from "../services/calendar/sub-calendar.service.js";
import * as eventService from "../services/calendar/calendar-event.service.js";
import * as accessService from "../services/calendar/sub-calendar-access.service.js";
import * as membershipService from "../services/calendar/sub-calendar-membership.service.js";
import { emitEvent } from "../services/outbound-events/event-bus.js";
import type {
  CalendarEntryKind,
  CreateEventInput,
  CreateSubCalendarInput,
  DeleteEventInput,
  GrantSubCalendarAccessInput,
  SubCalendarEntityType,
  UpdateEventInput,
  UpdateSubCalendarInput,
} from "@axon/shared-types";
import type { MemberRole } from "@prisma/client";

const VALID_KINDS: CalendarEntryKind[] = [
  "task",
  "project",
  "routine_run",
  "form_instance",
  "page",
  "calendar_event",
];

const MAX_RANGE_DAYS = 400;
const MS_PER_DAY = 86_400_000;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function calendarRoute(fastify: FastifyInstance) {
  // GET /workspaces/:workspaceId/calendar/range
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: {
      from?: string;
      to?: string;
      sources?: string;
      subCalendars?: string;
      subCalendarsStrict?: string;
      projectId?: string;
      userIds?: string;
      teamIds?: string;
      projectIds?: string;
      bucketIds?: string;
    };
  }>("/workspaces/:workspaceId/calendar/range", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const { workspaceId } = request.params;
    const {
      from, to, sources, subCalendars, subCalendarsStrict, projectId,
      userIds, teamIds, projectIds, bucketIds,
    } = request.query;

    // Validate from/to
    if (!from || !to || !ISO_DATE.test(from) || !ISO_DATE.test(to)) {
      return reply.status(400).send(
        error("VALIDATION_ERROR", "Both 'from' and 'to' query params are required and must be YYYY-MM-DD."),
      );
    }
    if (from > to) {
      return reply.status(400).send(error("VALIDATION_ERROR", "'from' must be <= 'to'."));
    }
    const span = (Date.parse(to) - Date.parse(from)) / MS_PER_DAY;
    if (span > MAX_RANGE_DAYS) {
      return reply.status(400).send(
        error("VALIDATION_ERROR", `Range exceeds ${MAX_RANGE_DAYS} days; narrow your window.`),
      );
    }

    // Validate sources subset
    let parsedSources: CalendarEntryKind[] | undefined;
    if (sources) {
      const tokens = sources.split(",").map((s) => s.trim()).filter(Boolean) as CalendarEntryKind[];
      const invalid = tokens.filter((t) => !VALID_KINDS.includes(t));
      if (invalid.length > 0) {
        return reply.status(400).send(
          error("VALIDATION_ERROR", `Unknown source kind(s): ${invalid.join(", ")}`),
        );
      }
      parsedSources = tokens;
    }

    let parsedSubCalendars: string[] | undefined;
    if (subCalendars !== undefined) {
      parsedSubCalendars = subCalendars.split(",").map((s) => s.trim()).filter(Boolean);
    }

    const parseCsv = (s: string | undefined): string[] | undefined => {
      if (s === undefined) return undefined;
      const arr = s.split(",").map((x) => x.trim()).filter(Boolean);
      return arr.length > 0 ? arr : undefined;
    };
    const parsedUserIds = parseCsv(userIds);
    const parsedTeamIds = parseCsv(teamIds);
    const parsedProjectIds = parseCsv(projectIds);
    const parsedBucketIds = parseCsv(bucketIds);

    // Resolve workspace membership
    const member = await fastify.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId: request.user.id },
        workspace: { deletedAt: null },
        user: { deletedAt: null },
      },
    });
    if (!member || !member.isActive) {
      return reply.status(404).send(error("NOT_FOUND", "Not found"));
    }

    try {
      const data = await queryRange(fastify.prisma, {
        workspaceId,
        callerUserId: request.user.id,
        callerRole: member.role,
        from,
        to,
        sources: parsedSources,
        subCalendars: parsedSubCalendars,
        subCalendarsStrict: subCalendarsStrict === "1" || subCalendarsStrict === "true",
        projectId,
        userIds: parsedUserIds,
        teamIds: parsedTeamIds,
        projectIds: parsedProjectIds,
        bucketIds: parsedBucketIds,
      });
      return reply.send(success(data));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      fastify.log.error({ err, workspaceId, from, to }, "[calendar.range] failed");
      if (message.startsWith("queryRange:")) {
        return reply.status(400).send(error("VALIDATION_ERROR", message));
      }
      return reply.status(500).send(error("INTERNAL_ERROR", "Failed to load calendar range"));
    }
  });

  // ─── Sub-calendar CRUD ───────────────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/sub-calendars",
    async (request, reply) => {
      const ctx = await resolveCaller(fastify, request, request.params.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const data = await subService.listSubCalendars(fastify.prisma, request.params.workspaceId, ctx);
      return reply.send(success(data));
    },
  );

  fastify.post<{ Params: { workspaceId: string }; Body: CreateSubCalendarInput }>(
    "/workspaces/:workspaceId/sub-calendars",
    async (request, reply) => {
      const ctx = await resolveCaller(fastify, request, request.params.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await subService.createSubCalendar(
        fastify.prisma,
        getSocket(fastify),
        request.params.workspaceId,
        request.body,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { subCalendarId: string } }>(
    "/sub-calendars/:subCalendarId",
    async (request, reply) => {
      // We don't have workspaceId in the path, so resolve from the sub-calendar
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await subService.getSubCalendar(fastify.prisma, request.params.subCalendarId, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { subCalendarId: string }; Body: UpdateSubCalendarInput }>(
    "/sub-calendars/:subCalendarId",
    async (request, reply) => {
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await subService.updateSubCalendar(
        fastify.prisma,
        getSocket(fastify),
        request.params.subCalendarId,
        request.body,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { subCalendarId: string } }>(
    "/sub-calendars/:subCalendarId",
    async (request, reply) => {
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await subService.deleteSubCalendar(
        fastify.prisma,
        getSocket(fastify),
        request.params.subCalendarId,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Sub-calendar access grants (TEAMS_AND_USERS scope) ──────────────────

  fastify.get<{ Params: { subCalendarId: string } }>(
    "/sub-calendars/:subCalendarId/access",
    async (request, reply) => {
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await accessService.listAccess(fastify.prisma, request.params.subCalendarId, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { subCalendarId: string }; Body: GrantSubCalendarAccessInput }>(
    "/sub-calendars/:subCalendarId/access",
    async (request, reply) => {
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await accessService.grantAccess(
        fastify.prisma,
        getSocket(fastify),
        request.params.subCalendarId,
        request.body,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.delete<{ Params: { subCalendarId: string; accessId: string } }>(
    "/sub-calendars/:subCalendarId/access/:accessId",
    async (request, reply) => {
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
      const result = await accessService.revokeAccess(
        fastify.prisma,
        getSocket(fastify),
        request.params.subCalendarId,
        request.params.accessId,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Sub-calendar memberships (link Project / Process / GTD → calendars) ──

  // Resolve workspaceId + entity-edit permission for a polymorphic entity.
  async function resolveEntityWorkspace(
    entityType: SubCalendarEntityType,
    entityId: string,
    callerUserId: string,
  ): Promise<{ workspaceId: string; canEdit: boolean } | null> {
    if (entityType === "PROJECT") {
      const p = await fastify.prisma.project.findUnique({
        where: { id: entityId },
        select: { workspaceId: true, deletedAt: true },
      });
      if (!p || p.deletedAt) return null;
      // Edit gate handled by membership-on-workspace check at the route level.
      return { workspaceId: p.workspaceId, canEdit: true };
    }
    if (entityType === "PROCESS_INSTANCE") {
      const i = await fastify.prisma.formProcessInstance.findUnique({
        where: { id: entityId },
        select: { workspaceId: true },
      });
      if (!i) return null;
      return { workspaceId: i.workspaceId, canEdit: true };
    }
    if (entityType === "GTD_ITEM") {
      const r = await fastify.prisma.baseRecord.findUnique({
        where: { id: entityId },
        select: { createdById: true, table: { select: { workspaceId: true, isSystemGtd: true } } },
      });
      if (!r || !r.table?.isSystemGtd) return null;
      return { workspaceId: r.table.workspaceId, canEdit: r.createdById === callerUserId };
    }
    if (entityType === "ROUTINE") {
      const r = await fastify.prisma.routine.findUnique({
        where: { id: entityId },
        select: { workspaceId: true, deletedAt: true },
      });
      if (!r || r.deletedAt) return null;
      return { workspaceId: r.workspaceId, canEdit: true };
    }
    return null;
  }

  fastify.get<{ Params: { entityType: string; entityId: string } }>(
    "/calendar/memberships/:entityType/:entityId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { entityType, entityId } = request.params;
      if (!["PROJECT", "PROCESS_INSTANCE", "GTD_ITEM", "ROUTINE"].includes(entityType)) {
        return reply.status(400).send(error("VALIDATION_ERROR", "Unknown entityType"));
      }
      const resolved = await resolveEntityWorkspace(
        entityType as SubCalendarEntityType,
        entityId,
        request.user.id,
      );
      if (!resolved) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, resolved.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const data = await membershipService.listMembershipsForEntity(
        fastify.prisma,
        entityType as SubCalendarEntityType,
        entityId,
      );
      return reply.send(success(data));
    },
  );

  fastify.put<{
    Params: { entityType: string; entityId: string };
    Body: { subCalendarIds: string[] };
  }>("/calendar/memberships/:entityType/:entityId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const { entityType, entityId } = request.params;
    if (!["PROJECT", "PROCESS_INSTANCE", "GTD_ITEM", "ROUTINE"].includes(entityType)) {
      return reply.status(400).send(error("VALIDATION_ERROR", "Unknown entityType"));
    }
    const ids = Array.isArray(request.body?.subCalendarIds) ? request.body.subCalendarIds : null;
    if (ids === null) {
      return reply.status(400).send(error("VALIDATION_ERROR", "subCalendarIds must be an array"));
    }
    const resolved = await resolveEntityWorkspace(
      entityType as SubCalendarEntityType,
      entityId,
      request.user.id,
    );
    if (!resolved) return reply.status(404).send(error("NOT_FOUND", "Not found"));
    const ctx = await resolveCaller(fastify, request, resolved.workspaceId);
    if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));
    if (!resolved.canEdit) {
      return reply.status(403).send(error("FORBIDDEN", "You can't edit this entity"));
    }

    const result = await membershipService.setMembershipsForEntity(
      fastify.prisma,
      resolved.workspaceId,
      entityType as SubCalendarEntityType,
      entityId,
      ids,
      ctx,
    );
    if (!result.ok) {
      return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
    }
    return reply.send(success(result.data));
  });

  // ─── Calendar event CRUD ─────────────────────────────────────────────────

  fastify.get<{ Params: { subCalendarId: string } }>(
    "/sub-calendars/:subCalendarId/events",
    async (request, reply) => {
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await eventService.listEvents(fastify.prisma, request.params.subCalendarId, ctx);
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { subCalendarId: string }; Body: CreateEventInput }>(
    "/sub-calendars/:subCalendarId/events",
    async (request, reply) => {
      const sub = await fastify.prisma.subCalendar.findUnique({ where: { id: request.params.subCalendarId } });
      if (!sub) return reply.status(404).send(error("NOT_FOUND", "Not found"));
      const ctx = await resolveCaller(fastify, request, sub.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await eventService.createEvent(
        fastify.prisma,
        getSocket(fastify),
        request.params.subCalendarId,
        request.body,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      fireAndForget(emitEvent(fastify.prisma, sub.workspaceId, "calendar.event.created", { subCalendarId: request.params.subCalendarId, ...(result.data as object) }), "calendar:event-created-event");
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { eventId: string }; Body: UpdateEventInput }>(
    "/calendar-events/:eventId",
    async (request, reply) => {
      const event = await fastify.prisma.calendarEvent.findUnique({
        where: { id: request.params.eventId },
        include: { subCalendar: true },
      });
      if (!event || !event.subCalendar) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const ctx = await resolveCaller(fastify, request, event.subCalendar.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await eventService.updateEvent(
        fastify.prisma,
        getSocket(fastify),
        request.params.eventId,
        request.body,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { eventId: string }; Body: DeleteEventInput }>(
    "/calendar-events/:eventId",
    async (request, reply) => {
      const event = await fastify.prisma.calendarEvent.findUnique({
        where: { id: request.params.eventId },
        include: { subCalendar: true },
      });
      if (!event || !event.subCalendar) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const ctx = await resolveCaller(fastify, request, event.subCalendar.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const body = (request.body ?? {}) as DeleteEventInput;
      const result = await eventService.deleteEvent(
        fastify.prisma,
        getSocket(fastify),
        request.params.eventId,
        body,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { eventId: string; occurrenceDate: string } }>(
    "/calendar-events/:eventId/overrides/:occurrenceDate/reset",
    async (request, reply) => {
      const event = await fastify.prisma.calendarEvent.findUnique({
        where: { id: request.params.eventId },
        include: { subCalendar: true },
      });
      if (!event || !event.subCalendar) {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      const ctx = await resolveCaller(fastify, request, event.subCalendar.workspaceId);
      if ("error" in ctx) return reply.status(ctx.status).send(error(ctx.error.code, ctx.error.message));

      const result = await eventService.resetOverride(
        fastify.prisma,
        getSocket(fastify),
        request.params.eventId,
        request.params.occurrenceDate,
        ctx,
      );
      if (!result.ok) return reply.status(httpFor(result.error.code)).send(error(result.error.code, result.error.message));
      return reply.send(success(result.data));
    },
  );
}

// ───────────────────────────────────────────────────────────────────────────
// Helpers
// ───────────────────────────────────────────────────────────────────────────

type CallerCtx = { userId: string; role: MemberRole };
type ResolveErr = { error: { code: string; message: string }; status: number };

async function resolveCaller(
  fastify: FastifyInstance,
  request: { user?: { id: string } | null },
  workspaceId: string,
): Promise<CallerCtx | ResolveErr> {
  if (!request.user) {
    return { status: 401, error: { code: "UNAUTHORIZED", message: "Not authenticated" } };
  }
  const member = await fastify.prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId: request.user.id },
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member || !member.isActive) {
    return { status: 404, error: { code: "NOT_FOUND", message: "Not found" } };
  }
  return { userId: request.user.id, role: member.role };
}

function getSocket(fastify: FastifyInstance) {
  // socketService is decorated by socket.plugin.ts; null in test contexts.
  return (fastify as unknown as { socketService?: import("../lib/socket-service.js").SocketService }).socketService ?? null;
}

function httpFor(code: string): number {
  switch (code) {
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
    case "GUEST_NOT_ALLOWED":
    case "SCOPE_TRANSITION_NOT_ALLOWED":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "VALIDATION_ERROR":
    case "END_BEFORE_START":
    case "HIJRI_RANGE_UNSUPPORTED":
    case "RECURRENCE_SCOPE_REQUIRED":
    case "OVERRIDE_PAYLOAD_INVALID":
    case "WRONG_SCOPE":
      return 400;
    default:
      return 500;
  }
}
