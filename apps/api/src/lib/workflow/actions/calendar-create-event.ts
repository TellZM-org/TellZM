import { z } from "zod";
import { callerMayEditSubCalendar, createEvent } from "../../../services/calendar/calendar-event.service.js";
import { getRealtimeSocketService } from "../../realtime-slot.js";
import { priorEffect, recordEffectAfter } from "../step-effects.js";
import { DateTextSchema, IdSchema, SETTINGS_INVALID, TemplateTextSchema, readConfig } from "./config-schemas.js";
import { dryRunOutcome, failed } from "./task-common.js";
import { parseDueDate } from "./task-set-due-date.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// calendar.create_event (catalogue "Other actions"): creates an all-day event in a sub-calendar of this
// workspace, as the owner. The write goes through createEvent, which applies the sub-calendar's own edit
// rule to the owner's role and grant, and publishes calendar.event_created with the run's origin, so the
// event can chain.
//
// The same edit rule is the authority (T088, R6): `callerMayEditSubCalendar` runs at save (a step the owner
// cannot do is elevated) and again at run time inside createEvent. Under approved authority createEvent skips
// only that edit rule; the sub-calendar lookup in this workspace is kept.
//
// `start` and `end` are a date expression (`today + 1d`) or an ISO date, read by parseDueDate in the
// workspace's time zone. The sub-calendar is looked up in this workspace first: createEvent does not check
// the workspace of the calendar it is given.

const Config = z.object({
  subCalendarId: IdSchema,
  title: TemplateTextSchema,
  start: DateTextSchema,
  end: DateTextSchema.optional(),
});

const NOT_MEMBER = "The workflow's owner is not a member of this workspace";
const NOT_IN_WORKSPACE = "That calendar is not in this workspace";
const CANNOT_EDIT_CALENDAR = "The workflow's owner cannot create events in that calendar";
const BAD_DATE = "is not a date";

/** A date text as a calendar day, YYYY-MM-DD, or null. Accepts the `{{ }}` brackets a placeholder carries. */
function calendarDay(text: string, timeZone: string): string | null {
  const bare = text.trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "");
  const due = parseDueDate(bare, new Date(), timeZone);
  return due === null ? null : due.toISOString().slice(0, 10);
}

/** The sub-calendar with this id in the step's workspace (not deleted), or null. Shared by authority and run. */
async function subCalendarIn(ctx: Pick<OwnerContext, "prisma" | "workspaceId">, id: string) {
  return ctx.prisma.subCalendar.findFirst({
    where: { id, workspaceId: ctx.workspaceId, deletedAt: null },
    select: { id: true, workspaceId: true, scope: true, createdById: true },
  });
}

/** The owner's role in the step's workspace, or null when the owner is not an active member. */
async function activeRoleOf(ctx: Pick<OwnerContext, "prisma" | "workspaceId" | "ownerId">) {
  return ctx.prisma.workspaceMember.findFirst({
    where: { workspaceId: ctx.workspaceId, userId: ctx.ownerId, isActive: true },
    select: { role: true },
  });
}

async function createEventStep(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const member = await activeRoleOf(ctx);
  if (member === null) return failed(NOT_MEMBER);
  const sub = await subCalendarIn(ctx, config.subCalendarId);
  if (sub === null) return failed(NOT_IN_WORKSPACE);

  const startDate = calendarDay(config.start, ctx.context.timeZone);
  if (startDate === null) return failed(`${config.start} ${BAD_DATE}`);
  const endDate = config.end === undefined ? null : calendarDay(config.end, ctx.context.timeZone);
  if (config.end !== undefined && endDate === null) return failed(`${config.end} ${BAD_DATE}`);

  if (dry) {
    return dryRunOutcome({ subCalendarId: config.subCalendarId, title: config.title, startDate, endDate });
  }

  // At most once per run step (R8): a resumed step returns the event it already created.
  const prior = await priorEffect(ctx.prisma, ctx.source.runId, ctx.stepId);
  if (prior !== null) {
    return {
      status: "succeeded",
      details: { eventId: prior.itemId, subCalendarId: config.subCalendarId, startDate, reused: true },
      outputs: { eventId: prior.itemId },
    };
  }

  // The worker has no sender socket, so the event goes to everyone who can see the calendar (R5), the same
  // `calendar_event:` emit a person's create makes. Without the realtime slot (no Socket.io) nothing is sent.
  const result = await createEvent(
    ctx.prisma,
    getRealtimeSocketService() ?? null,
    config.subCalendarId,
    { title: config.title, startDate, endDate, allDay: true },
    { userId: ctx.ownerId, role: member.role },
    { source: ctx.source, ...(ctx.approvedAuthority === undefined ? {} : { authority: ctx.approvedAuthority }) },
  );
  if (!result.ok) return failed(result.error.message, { code: result.error.code });
  await recordEffectAfter(ctx.prisma, ctx.source.runId, ctx.stepId, { itemKind: "calendar_event", itemId: result.data.id });
  return {
    status: "succeeded",
    details: { eventId: result.data.id, subCalendarId: config.subCalendarId, startDate },
    outputs: { eventId: result.data.id },
  };
}

export const calendarCreateEvent: ActionModule = {
  type: "calendar.create_event",
  authority: async (owner: OwnerContext, config): Promise<Authority> => {
    const member = await activeRoleOf(owner);
    if (member === null) return { allowed: false, reason: NOT_MEMBER, requirement: "workspace membership", kind: "boundary" };
    const target = readConfig(Config.pick({ subCalendarId: true }), config);
    if (target === null) {
      return { allowed: false, reason: SETTINGS_INVALID, requirement: "workspace membership", kind: "boundary" };
    }
    const sub = await subCalendarIn(owner, target.subCalendarId);
    if (sub === null) return { allowed: false, reason: NOT_IN_WORKSPACE, requirement: "workspace membership", kind: "boundary" };
    const mayEdit = await callerMayEditSubCalendar(owner.prisma, sub, { userId: owner.ownerId, role: member.role });
    if (!mayEdit) {
      return { allowed: false, reason: CANNOT_EDIT_CALENDAR, requirement: "edit rights on the calendar", kind: "capability" };
    }
    return { allowed: true };
  },
  plan: (ctx) => createEventStep(ctx, true),
  run: (ctx) => createEventStep(ctx, false),
};
