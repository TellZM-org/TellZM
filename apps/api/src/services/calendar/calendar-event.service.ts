// Calendar-event CRUD service with scope-aware edits (feature 055-master-calendar).
//
// The interesting bit is updateEvent / deleteEvent — they take a `scope`
// discriminator that controls whether the change applies to:
//   - "all"             : the underlying recurring rule (default for non-recurring)
//   - "this_and_future" : split the series; clip the original at occurrenceDate-1,
//                         create a new event from occurrenceDate forward
//   - "this_only"       : upsert a CalendarEventOverride row on the original
//
// Permissions are delegated to ./permissions via the parent sub-calendar.

import type { PrismaClient, MemberRole } from "@prisma/client";
import { Prisma } from "@prisma/client";
import type {
  CalendarEvent,
  CalendarEventOverride,
  CreateEventInput,
  DeleteEventInput,
  DeleteEventResult,
  EventPatch,
  RecurrenceType,
  SubCalendarScope,
  UpdateEventInput,
  UpdateEventResult,
} from "@axon/shared-types";
import { isHijriRangeSupported } from "@axon/shared-types";
import { canEditSubCalendar } from "./permissions.js";
import { loadCallerGrant } from "./sub-calendar-access.service.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import type { ActionSource } from "../../lib/workflow/actions/registry.js";
import type { ApprovedAuthority } from "../workflow/approved-authority.js";
import { randomUUID } from "node:crypto";
import { audienceFor, emitCalendarEvent } from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";

const COLOR_RX = /^#[0-9A-Fa-f]{6}$/;
const TIME_RX = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE_RX = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export type CallerCtx = { userId: string; role: MemberRole };

/**
 * Where a create came from (spec 080, T076), as TaskWriteOptions gives a task write. A workflow
 * action passes its source: the event then carries the run's origin, so it can chain.
 */
export type CalendarWriteOptions = {
  source?: ActionSource;
  /** Set when an admin approved the workflow step (T088): the edit right is not checked; nothing else is. */
  authority?: ApprovedAuthority;
};

/**
 * Whether the caller may create or edit events in a sub-calendar: the rule createEvent applies. The
 * calendar.create_event workflow authority calls this too, so a step the owner cannot do is refused the
 * same way at save and at run.
 */
export async function callerMayEditSubCalendar(
  prisma: PrismaClient,
  sub: { id: string; workspaceId: string; scope: string; createdById: string },
  caller: CallerCtx,
): Promise<boolean> {
  const scope = sub.scope as SubCalendarScope;
  const grant = await loadCallerGrant(prisma, sub.id, scope, caller.userId, sub.workspaceId);
  return canEditSubCalendar({ userId: caller.userId, role: caller.role }, { scope, createdById: sub.createdById }, grant);
}

export type EventError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "GUEST_NOT_ALLOWED"; message: string }
  | { code: "VALIDATION_ERROR"; message: string }
  | { code: "END_BEFORE_START"; message: string }
  | { code: "HIJRI_RANGE_UNSUPPORTED"; message: string }
  | { code: "RECURRENCE_SCOPE_REQUIRED"; message: string }
  | { code: "OVERRIDE_PAYLOAD_INVALID"; message: string };

export type EventResult<T> = { ok: true; data: T } | { ok: false; error: EventError };

// ---------------------------------------------------------------------------
// Wire conversions
// ---------------------------------------------------------------------------

function dbEventToWire(row: {
  id: string;
  subCalendarId: string;
  createdById: string;
  title: string;
  description: string | null;
  colorOverride: string | null;
  allDay: boolean;
  startDate: Date;
  endDate: Date | null;
  startTime: string | null;
  endTime: string | null;
  recurrenceType: string;
  seriesEndDate: Date | null;
  parentEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  deletedById: string | null;
}): CalendarEvent {
  return {
    id: row.id,
    subCalendarId: row.subCalendarId,
    createdById: row.createdById,
    title: row.title,
    description: row.description,
    colorOverride: row.colorOverride,
    allDay: row.allDay,
    startDate: row.startDate.toISOString().slice(0, 10),
    endDate: row.endDate ? row.endDate.toISOString().slice(0, 10) : null,
    startTime: row.startTime,
    endTime: row.endTime,
    recurrenceType: row.recurrenceType as RecurrenceType,
    seriesEndDate: row.seriesEndDate ? row.seriesEndDate.toISOString().slice(0, 10) : null,
    parentEventId: row.parentEventId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
    deletedById: row.deletedById,
  };
}

function dbOverrideToWire(row: {
  id: string;
  calendarEventId: string;
  occurrenceDate: Date;
  suppressed: boolean;
  overridePayload: unknown;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}): CalendarEventOverride {
  return {
    id: row.id,
    calendarEventId: row.calendarEventId,
    occurrenceDate: row.occurrenceDate.toISOString().slice(0, 10),
    suppressed: row.suppressed,
    overridePayload: (row.overridePayload as CalendarEventOverride["overridePayload"]) ?? null,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function parseISODate(s: string): Date | null {
  if (!ISO_DATE_RX.test(s)) return null;
  const [y, m, d] = s.split("-").map((p) => parseInt(p, 10));
  if (y === undefined || m === undefined || d === undefined) return null;
  return new Date(Date.UTC(y, m - 1, d));
}

function validatePatchShape(patch: EventPatch): EventError | null {
  if (patch.title !== undefined) {
    const t = patch.title.trim();
    if (t.length < 1 || t.length > 200) return { code: "VALIDATION_ERROR", message: "title must be 1-200 chars" };
  }
  if (patch.description !== undefined && patch.description !== null && patch.description.length > 5000) {
    return { code: "VALIDATION_ERROR", message: "description must be ≤ 5000 chars" };
  }
  if (patch.colorOverride !== undefined && patch.colorOverride !== null && !COLOR_RX.test(patch.colorOverride)) {
    return { code: "VALIDATION_ERROR", message: "colorOverride must be #RRGGBB" };
  }
  if (patch.startDate !== undefined && parseISODate(patch.startDate) === null) {
    return { code: "VALIDATION_ERROR", message: "startDate must be YYYY-MM-DD" };
  }
  if (patch.endDate !== undefined && patch.endDate !== null && parseISODate(patch.endDate) === null) {
    return { code: "VALIDATION_ERROR", message: "endDate must be YYYY-MM-DD" };
  }
  if (patch.startTime !== undefined && patch.startTime !== null && !TIME_RX.test(patch.startTime)) {
    return { code: "VALIDATION_ERROR", message: "startTime must be HH:MM" };
  }
  if (patch.endTime !== undefined && patch.endTime !== null && !TIME_RX.test(patch.endTime)) {
    return { code: "VALIDATION_ERROR", message: "endTime must be HH:MM" };
  }
  if (patch.recurrenceType !== undefined && !["NONE", "GREGORIAN_YEARLY", "HIJRI_YEARLY"].includes(patch.recurrenceType)) {
    return { code: "VALIDATION_ERROR", message: "recurrenceType must be NONE | GREGORIAN_YEARLY | HIJRI_YEARLY" };
  }
  return null;
}

/** Validate cross-field rules (end ≥ start; allDay/time consistency; Hijri range). */
function validateMerged(merged: {
  startDate: string;
  endDate: string | null;
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
  recurrenceType: RecurrenceType;
}): EventError | null {
  const start = parseISODate(merged.startDate);
  const end = merged.endDate ? parseISODate(merged.endDate) : null;
  if (start === null) return { code: "VALIDATION_ERROR", message: "startDate invalid" };
  if (end !== null && end.getTime() < start.getTime()) {
    return { code: "END_BEFORE_START", message: "endDate must be ≥ startDate" };
  }
  if (!merged.allDay) {
    if (!merged.startTime || !merged.endTime) {
      return { code: "VALIDATION_ERROR", message: "non-allDay events require both startTime and endTime" };
    }
    if (merged.endTime <= merged.startTime) {
      return { code: "VALIDATION_ERROR", message: "endTime must be > startTime" };
    }
  }
  if (merged.recurrenceType === "HIJRI_YEARLY" && !isHijriRangeSupported(start)) {
    return {
      code: "HIJRI_RANGE_UNSUPPORTED",
      message: "startDate outside Hijri-conversion range (1925-2100 CE)",
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

async function loadEditableEvent(
  prisma: PrismaClient,
  eventId: string,
  caller: CallerCtx,
): Promise<EventResult<{ event: Awaited<ReturnType<typeof prisma.calendarEvent.findUnique>>; sub: { id: string; workspaceId: string; scope: SubCalendarScope; createdById: string } }>> {
  const event = await prisma.calendarEvent.findUnique({
    where: { id: eventId },
    include: { subCalendar: true },
  });
  if (!event || event.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Event not found" } };
  const sub = event.subCalendar;
  if (!sub || sub.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Event not found" } };
  const grant = await loadCallerGrant(prisma, sub.id, sub.scope as SubCalendarScope, caller.userId, sub.workspaceId);
  if (
    !canEditSubCalendar(
      { userId: caller.userId, role: caller.role },
      { scope: sub.scope as SubCalendarScope, createdById: sub.createdById },
      grant,
    )
  ) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to edit this event" } };
  }
  return {
    ok: true,
    data: {
      event,
      sub: { id: sub.id, workspaceId: sub.workspaceId, scope: sub.scope as SubCalendarScope, createdById: sub.createdById },
    },
  };
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function listEvents(
  prisma: PrismaClient,
  subCalendarId: string,
  caller: CallerCtx,
): Promise<EventResult<CalendarEvent[]>> {
  const sub = await prisma.subCalendar.findUnique({ where: { id: subCalendarId } });
  if (!sub || sub.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  if (sub.scope === "PERSONAL" && sub.createdById !== caller.userId) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  }
  if (sub.scope === "TEAMS_AND_USERS") {
    const grant = await loadCallerGrant(prisma, sub.id, "TEAMS_AND_USERS", caller.userId, sub.workspaceId);
    const isCreator = sub.createdById === caller.userId;
    const isAdmin = caller.role === "ADMIN" || caller.role === "OWNER";
    if (!isCreator && !isAdmin && grant === null) {
      return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
    }
  }
  const rows = await prisma.calendarEvent.findMany({
    where: { subCalendarId, deletedAt: null },
    orderBy: { startDate: "asc" },
  });
  return { ok: true, data: rows.map(dbEventToWire) };
}

export async function createEvent(
  prisma: PrismaClient,
  socketService: SocketService | null,
  subCalendarId: string,
  input: CreateEventInput,
  caller: CallerCtx,
  opts: CalendarWriteOptions = {},
): Promise<EventResult<CalendarEvent>> {
  const sub = await prisma.subCalendar.findUnique({ where: { id: subCalendarId } });
  if (!sub || sub.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Sub-calendar not found" } };
  // Under approved authority (T088) the edit right is not checked: an admin approved the step. The lookup above is kept.
  if (opts.authority === undefined && !(await callerMayEditSubCalendar(prisma, sub, caller))) {
    if (caller.role === "GUEST") return { ok: false, error: { code: "GUEST_NOT_ALLOWED", message: "GUESTs cannot create events" } };
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to create events here" } };
  }

  // Apply defaults + validate
  const allDay = input.allDay ?? true;
  const recurrenceType = input.recurrenceType ?? "NONE";
  const merged = {
    startDate: input.startDate,
    endDate: input.endDate ?? null,
    allDay,
    startTime: allDay ? null : input.startTime ?? null,
    endTime: allDay ? null : input.endTime ?? null,
    recurrenceType,
  };
  const shape = validatePatchShape({
    title: input.title,
    description: input.description ?? null,
    colorOverride: input.colorOverride ?? null,
    ...merged,
  });
  if (shape) return { ok: false, error: shape };
  const cross = validateMerged(merged);
  if (cross) return { ok: false, error: cross };

  const start = parseISODate(input.startDate)!;
  const end = input.endDate ? parseISODate(input.endDate) : null;

  const row = await prisma.calendarEvent.create({
    data: {
      subCalendarId,
      createdById: caller.userId,
      title: input.title.trim(),
      description: input.description?.trim() || null,
      colorOverride: input.colorOverride ?? null,
      allDay,
      startDate: start,
      endDate: end,
      startTime: merged.startTime,
      endTime: merged.endTime,
      recurrenceType,
    },
  });

  const wire = dbEventToWire(row);
  if (socketService) {
    emitCalendarEvent(
      socketService,
      "calendar_event:created",
      { workspaceId: sub.workspaceId, subCalendarId, event: wire },
      audienceFor(sub.scope as SubCalendarScope, sub.createdById, sub.workspaceId),
    );
  }

  // Publish `calendar.event_created` after the row is written (spec 080, T076). A workflow action
  // waits for the publish, so its run has the chain result; a person's create does not.
  const publishing = publishWorkflowEvents(prisma, [{
    eventId: randomUUID(),
    type: "calendar.event_created",
    workspaceId: sub.workspaceId,
    actorId: caller.userId,
    item: { kind: "event", id: row.id },
    // The title and the dates ride on the event for the app wires' legacy payload (dates as YYYY-MM-DD).
    data: {
      subCalendarId,
      title: row.title,
      startDate: row.startDate.toISOString().slice(0, 10),
      endDate: row.endDate ? row.endDate.toISOString().slice(0, 10) : null,
    },
  }], opts.source?.origin);
  if (opts.source) await publishing;
  else fireAndForget(publishing, "calendar:publish-workflow-events");
  return { ok: true, data: wire };
}

export async function updateEvent(
  prisma: PrismaClient,
  socketService: SocketService | null,
  eventId: string,
  body: UpdateEventInput,
  caller: CallerCtx,
): Promise<EventResult<UpdateEventResult>> {
  const loaded = await loadEditableEvent(prisma, eventId, caller);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const { event, sub } = loaded.data;
  if (!event) return { ok: false, error: { code: "NOT_FOUND", message: "Event not found" } };

  const isRecurring = event.recurrenceType !== "NONE";
  const scope = (body as { scope?: string }).scope as "all" | "this_and_future" | "this_only" | undefined;
  const occurrenceDate = (body as { occurrenceDate?: string }).occurrenceDate;
  const patch = (body as { patch?: EventPatch }).patch ?? {};

  // Validate patch
  const patchErr = validatePatchShape(patch);
  if (patchErr) return { ok: false, error: patchErr };

  // Recurring events MUST carry a scope
  if (isRecurring && !scope) {
    return {
      ok: false,
      error: { code: "RECURRENCE_SCOPE_REQUIRED", message: "Recurring events require a 'scope' field on update" },
    };
  }

  const effectiveScope: "all" | "this_and_future" | "this_only" = isRecurring ? scope! : "all";

  // Compose merged for cross-field validation
  const wireBefore = dbEventToWire(event);
  const merged = {
    startDate: patch.startDate ?? wireBefore.startDate,
    endDate: patch.endDate !== undefined ? patch.endDate : wireBefore.endDate,
    allDay: patch.allDay ?? wireBefore.allDay,
    startTime: patch.startTime !== undefined ? patch.startTime : wireBefore.startTime,
    endTime: patch.endTime !== undefined ? patch.endTime : wireBefore.endTime,
    recurrenceType: patch.recurrenceType ?? (wireBefore.recurrenceType as RecurrenceType),
  };
  const crossErr = validateMerged({
    ...merged,
    allDay: merged.allDay,
    startTime: merged.allDay ? null : merged.startTime,
    endTime: merged.allDay ? null : merged.endTime,
  });
  if (crossErr) return { ok: false, error: crossErr };

  // For occurrence-targeted scopes, validate occurrenceDate is parsable
  if (effectiveScope !== "all") {
    if (!occurrenceDate || parseISODate(occurrenceDate) === null) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "occurrenceDate is required and must be YYYY-MM-DD" } };
    }
  }

  const audience = audienceFor(sub.scope, sub.createdById, sub.workspaceId);
  const dataForUpdate = buildPrismaPatch(patch);

  if (effectiveScope === "all") {
    const updated = await prisma.calendarEvent.update({
      where: { id: event.id },
      data: dataForUpdate,
    });
    const wire = dbEventToWire(updated);
    if (socketService) {
      emitCalendarEvent(
        socketService,
        "calendar_event:updated",
        {
          workspaceId: sub.workspaceId,
          subCalendarId: sub.id,
          event: wire,
          result: "all",
          changedFields: Object.keys(dataForUpdate),
        },
        audience,
      );
    }
    return { ok: true, data: { result: "all", event: wire } };
  }

  if (effectiveScope === "this_and_future") {
    const cutoff = parseISODate(occurrenceDate!)!;
    const dayBefore = new Date(cutoff.getTime() - MS_PER_DAY);

    const result = await prisma.$transaction(async (tx) => {
      // Clip original
      const clipped = await tx.calendarEvent.update({
        where: { id: event.id },
        data: { seriesEndDate: dayBefore },
      });
      // Create new event from cutoff
      const newEv = await tx.calendarEvent.create({
        data: {
          subCalendarId: sub.id,
          createdById: caller.userId,
          parentEventId: event.id,
          title: patch.title?.trim() ?? clipped.title,
          description: patch.description !== undefined ? patch.description?.trim() ?? null : clipped.description,
          colorOverride: patch.colorOverride !== undefined ? patch.colorOverride : clipped.colorOverride,
          allDay: patch.allDay ?? clipped.allDay,
          startDate: cutoff,
          endDate: clipped.endDate, // span carries; user can edit later
          startTime: merged.allDay ? null : merged.startTime,
          endTime: merged.allDay ? null : merged.endTime,
          recurrenceType: (patch.recurrenceType ?? clipped.recurrenceType) as RecurrenceType,
        },
      });
      // Drop overrides on original whose date >= cutoff
      await tx.calendarEventOverride.deleteMany({
        where: { calendarEventId: event.id, occurrenceDate: { gte: cutoff } },
      });
      return { clipped, newEv };
    });

    const wireOriginal = dbEventToWire(result.clipped);
    const wireNew = dbEventToWire(result.newEv);

    if (socketService) {
      emitCalendarEvent(
        socketService,
        "calendar_event:updated",
        {
          workspaceId: sub.workspaceId,
          subCalendarId: sub.id,
          event: wireOriginal,
          result: "split",
          newEvent: wireNew,
          changedFields: ["seriesEndDate", ...Object.keys(dataForUpdate)],
        },
        audience,
      );
    }
    return { ok: true, data: { result: "split", event: wireOriginal, newEvent: wireNew } };
  }

  // effectiveScope === 'this_only'
  const occDate = parseISODate(occurrenceDate!)!;
  // Reject combinations the schema also rejects (defence in depth)
  // Empty patch on this_only is allowed but pointless — store as-is.
  const filtered = filterOverridePayload(patch);
  const overridePayloadValue: Prisma.InputJsonValue | typeof Prisma.JsonNull =
    filtered === null ? Prisma.JsonNull : (filtered as Prisma.InputJsonValue);
  const overrideRow = await prisma.calendarEventOverride.upsert({
    where: { calendarEventId_occurrenceDate: { calendarEventId: event.id, occurrenceDate: occDate } },
    create: {
      calendarEventId: event.id,
      occurrenceDate: occDate,
      suppressed: false,
      overridePayload: overridePayloadValue,
      createdById: caller.userId,
    },
    update: {
      suppressed: false,
      overridePayload: overridePayloadValue,
    },
  });
  const wireOverride = dbOverrideToWire(overrideRow);
  const wire = dbEventToWire(event);

  if (socketService) {
    emitCalendarEvent(
      socketService,
      "calendar_event:updated",
      {
        workspaceId: sub.workspaceId,
        subCalendarId: sub.id,
        event: wire,
        result: "override",
        override: wireOverride,
        changedFields: Object.keys(dataForUpdate),
      },
      audience,
    );
  }
  return { ok: true, data: { result: "override", event: wire, override: wireOverride } };
}

export async function deleteEvent(
  prisma: PrismaClient,
  socketService: SocketService | null,
  eventId: string,
  body: DeleteEventInput,
  caller: CallerCtx,
): Promise<EventResult<DeleteEventResult>> {
  const loaded = await loadEditableEvent(prisma, eventId, caller);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const { event, sub } = loaded.data;
  if (!event) return { ok: false, error: { code: "NOT_FOUND", message: "Event not found" } };

  const isRecurring = event.recurrenceType !== "NONE";
  const scope = (body as { scope?: string }).scope as "all" | "this_and_future" | "this_only" | undefined;
  const occurrenceDate = (body as { occurrenceDate?: string }).occurrenceDate;

  if (isRecurring && !scope) {
    return {
      ok: false,
      error: { code: "RECURRENCE_SCOPE_REQUIRED", message: "Recurring events require a 'scope' field on delete" },
    };
  }
  const effectiveScope = isRecurring ? scope! : "all";

  const audience = audienceFor(sub.scope, sub.createdById, sub.workspaceId);

  if (effectiveScope === "all") {
    const now = new Date();
    await prisma.calendarEvent.update({
      where: { id: event.id },
      data: { deletedAt: now, deletedById: caller.userId },
    });
    if (socketService) {
      emitCalendarEvent(
        socketService,
        "calendar_event:deleted",
        { workspaceId: sub.workspaceId, subCalendarId: sub.id, eventId: event.id, result: "all" },
        audience,
      );
    }
    return { ok: true, data: { result: "all", id: event.id } };
  }

  if (effectiveScope === "this_and_future") {
    if (!occurrenceDate || parseISODate(occurrenceDate) === null) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "occurrenceDate required" } };
    }
    const cutoff = parseISODate(occurrenceDate)!;
    const dayBefore = new Date(cutoff.getTime() - MS_PER_DAY);
    await prisma.$transaction(async (tx) => {
      await tx.calendarEvent.update({
        where: { id: event.id },
        data: { seriesEndDate: dayBefore },
      });
      await tx.calendarEventOverride.deleteMany({
        where: { calendarEventId: event.id, occurrenceDate: { gte: cutoff } },
      });
    });
    if (socketService) {
      emitCalendarEvent(
        socketService,
        "calendar_event:deleted",
        {
          workspaceId: sub.workspaceId,
          subCalendarId: sub.id,
          eventId: event.id,
          result: "clipped",
          occurrenceDate,
          seriesEndDate: dayBefore.toISOString().slice(0, 10),
        },
        audience,
      );
    }
    return { ok: true, data: { result: "clipped", id: event.id, occurrenceDate, seriesEndDate: dayBefore.toISOString().slice(0, 10) } };
  }

  // this_only
  if (!occurrenceDate || parseISODate(occurrenceDate) === null) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "occurrenceDate required" } };
  }
  const occDate = parseISODate(occurrenceDate)!;
  await prisma.calendarEventOverride.upsert({
    where: { calendarEventId_occurrenceDate: { calendarEventId: event.id, occurrenceDate: occDate } },
    create: {
      calendarEventId: event.id,
      occurrenceDate: occDate,
      suppressed: true,
      overridePayload: Prisma.JsonNull,
      createdById: caller.userId,
    },
    update: { suppressed: true, overridePayload: Prisma.JsonNull },
  });
  if (socketService) {
    emitCalendarEvent(
      socketService,
      "calendar_event:deleted",
      {
        workspaceId: sub.workspaceId,
        subCalendarId: sub.id,
        eventId: event.id,
        result: "suppressed",
        occurrenceDate,
      },
      audience,
    );
  }
  return { ok: true, data: { result: "suppressed", id: event.id, occurrenceDate } };
}

export async function resetOverride(
  prisma: PrismaClient,
  socketService: SocketService | null,
  eventId: string,
  occurrenceDate: string,
  caller: CallerCtx,
): Promise<EventResult<{ id: string; occurrenceDate: string }>> {
  const loaded = await loadEditableEvent(prisma, eventId, caller);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const { event, sub } = loaded.data;
  if (!event) return { ok: false, error: { code: "NOT_FOUND", message: "Event not found" } };

  const occDate = parseISODate(occurrenceDate);
  if (!occDate) return { ok: false, error: { code: "VALIDATION_ERROR", message: "occurrenceDate must be YYYY-MM-DD" } };

  await prisma.calendarEventOverride.deleteMany({
    where: { calendarEventId: event.id, occurrenceDate: occDate },
  });

  if (socketService) {
    emitCalendarEvent(
      socketService,
      "calendar_event:updated",
      {
        workspaceId: sub.workspaceId,
        subCalendarId: sub.id,
        event: dbEventToWire(event),
        result: "all",
        changedFields: ["override-reset"],
      },
      audienceFor(sub.scope, sub.createdById, sub.workspaceId),
    );
  }
  return { ok: true, data: { id: event.id, occurrenceDate } };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildPrismaPatch(p: EventPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (p.title !== undefined) out.title = p.title.trim();
  if (p.description !== undefined) out.description = p.description?.trim() ?? null;
  if (p.colorOverride !== undefined) out.colorOverride = p.colorOverride ?? null;
  if (p.allDay !== undefined) out.allDay = p.allDay;
  if (p.startDate !== undefined) out.startDate = parseISODate(p.startDate);
  if (p.endDate !== undefined) out.endDate = p.endDate ? parseISODate(p.endDate) : null;
  if (p.startTime !== undefined) out.startTime = p.startTime;
  if (p.endTime !== undefined) out.endTime = p.endTime;
  if (p.recurrenceType !== undefined) out.recurrenceType = p.recurrenceType;
  return out;
}

/** For overridePayload, only allow a subset of fields per the contract. */
function filterOverridePayload(p: EventPatch) {
  const out: Record<string, unknown> = {};
  if (p.title !== undefined) out.title = p.title.trim();
  if (p.description !== undefined) out.description = p.description?.trim() ?? null;
  if (p.colorOverride !== undefined) out.colorOverride = p.colorOverride ?? null;
  if (p.startTime !== undefined) out.startTime = p.startTime;
  if (p.endTime !== undefined) out.endTime = p.endTime;
  if (p.endDate !== undefined) out.endDate = p.endDate;
  return Object.keys(out).length > 0 ? out : null;
}
