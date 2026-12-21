/**
 * MCP tools for sub-calendars + calendar events + access grants + entity
 * memberships (feature 055 + access controls + memberships).
 *
 * Read scope (`calendar.read`): list / get sub-calendars + events, query
 * the master calendar range, list access grants, list entity memberships.
 * Write scope (`calendar.write`): create / update / delete sub-calendars +
 * events, grant / revoke access, set entity memberships.
 *
 * Sub-calendars carry their own permission model (PERSONAL / WORKSPACE /
 * TEAMS_AND_USERS). The MCP scope is the outer gate; the underlying
 * service still applies the per-calendar permission check using the
 * caller's role + grant set.
 */
import * as subService from "../../calendar/sub-calendar.service.js";
import * as eventService from "../../calendar/calendar-event.service.js";
import * as accessService from "../../calendar/sub-calendar-access.service.js";
import * as membershipService from "../../calendar/sub-calendar-membership.service.js";
import { queryRange } from "../../calendar/master-calendar.service.js";
import type {
  CreateEventInput,
  CreateSubCalendarInput,
  GrantSubCalendarAccessInput,
  SubCalendarAccessLevel,
  SubCalendarEntityType,
  SubCalendarScope,
  UpdateEventInput,
  UpdateSubCalendarInput,
} from "@axon/shared-types";
import type { ToolDefinition } from "./types.js";
import { boolArg, resolveCallerRole, stringArg, stringArrayArg } from "./types.js";
import {
  assertCalendarEntityInWorkspace,
  assertCalendarEventInWorkspace,
  assertSubCalendarInWorkspace,
} from "./tenancy.js";

const VALID_ENTITY_TYPES: ReadonlyArray<SubCalendarEntityType> = [
  "PROJECT",
  "PROCESS_INSTANCE",
  "GTD_ITEM",
  "ROUTINE",
];

export function getCalendarTools(): ToolDefinition[] {
  return [
    // ─── Sub-calendars (read) ─────────────────────────────────────

    {
      name: "list_sub_calendars",
      description:
        "List all sub-calendars in the connected workspace that the caller can view. Each row includes name, color, scope, event count, grant count, and `canEdit`. Use this before reading or writing events to find the calendar IDs.",
      requiredScope: "calendar.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const caller = await resolveCallerRole(ctx);
        const data = await subService.listSubCalendars(
          ctx.prisma,
          ctx.connection.workspaceId,
          caller,
        );
        return { subCalendars: data, total: data.length };
      },
    },

    {
      name: "get_sub_calendar",
      description: "Fetch one sub-calendar by id. Returns NOT_FOUND for calendars the caller can't view (PERSONAL of another user, or restricted with no grant).",
      requiredScope: "calendar.read",
      inputSchema: {
        type: "object",
        properties: { subCalendarId: { type: "string" } },
        required: ["subCalendarId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        if (!subCalendarId) throw new Error("subCalendarId is required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const result = await subService.getSubCalendar(ctx.prisma, subCalendarId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── Sub-calendars (write) ────────────────────────────────────

    {
      name: "create_sub_calendar",
      description:
        "Create a new sub-calendar in the connected workspace. Scope is one of PERSONAL (creator only), WORKSPACE (default; all members can read), or TEAMS_AND_USERS (visibility controlled by access grants). Color is hex #RRGGBB.",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "1–80 chars" },
          description: { type: "string", description: "Optional, ≤500 chars" },
          color: { type: "string", description: "Hex #RRGGBB" },
          scope: {
            type: "string",
            enum: ["PERSONAL", "WORKSPACE", "TEAMS_AND_USERS"],
            description: "Default WORKSPACE",
          },
        },
        required: ["name", "color"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const caller = await resolveCallerRole(ctx);
        const input: CreateSubCalendarInput = {
          name: String(args["name"]),
          color: String(args["color"]),
          description: stringArg(args, "description") ?? null,
          scope: (stringArg(args, "scope") as SubCalendarScope | undefined) ?? "WORKSPACE",
        };
        const result = await subService.createSubCalendar(
          ctx.prisma,
          null,
          ctx.connection.workspaceId,
          input,
          caller,
        );
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "update_sub_calendar",
      description:
        "Patch a sub-calendar's metadata. Scope flips (e.g. WORKSPACE → TEAMS_AND_USERS) are creator-only. Caller must have edit permission per the calendar's scope and grants.",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          subCalendarId: { type: "string" },
          name: { type: "string" },
          description: { type: ["string", "null"] },
          color: { type: "string" },
          scope: { type: "string", enum: ["PERSONAL", "WORKSPACE", "TEAMS_AND_USERS"] },
          isArchived: { type: "boolean" },
        },
        required: ["subCalendarId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        if (!subCalendarId) throw new Error("subCalendarId is required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const patch: UpdateSubCalendarInput = {};
        if (typeof args["name"] === "string") patch.name = args["name"] as string;
        if ("description" in args) patch.description = (args["description"] as string | null) ?? null;
        if (typeof args["color"] === "string") patch.color = args["color"] as string;
        if (typeof args["scope"] === "string") patch.scope = args["scope"] as SubCalendarScope;
        if (typeof args["isArchived"] === "boolean") patch.isArchived = args["isArchived"] as boolean;
        const result = await subService.updateSubCalendar(ctx.prisma, null, subCalendarId, patch, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "delete_sub_calendar",
      description:
        "Soft-delete a sub-calendar and all its events. Caller must have edit permission. Reversible only via DB-level un-soft-delete; not exposed via MCP.",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: { subCalendarId: { type: "string" } },
        required: ["subCalendarId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        if (!subCalendarId) throw new Error("subCalendarId is required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const result = await subService.deleteSubCalendar(ctx.prisma, null, subCalendarId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── Calendar events (read) ───────────────────────────────────

    {
      name: "list_calendar_events",
      description: "List events on a sub-calendar (non-recurring + the recurring stems; expansion happens on the master-calendar query).",
      requiredScope: "calendar.read",
      inputSchema: {
        type: "object",
        properties: { subCalendarId: { type: "string" } },
        required: ["subCalendarId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        if (!subCalendarId) throw new Error("subCalendarId is required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const result = await eventService.listEvents(ctx.prisma, subCalendarId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return { events: result.data, total: result.data.length };
      },
    },

    {
      name: "query_calendar_range",
      description:
        "Run the master-calendar aggregator for a date range. Returns a flat list of `CalendarEntry` items across tasks, projects, routine runs, form-process instances, scheduled pages, and sub-calendar events. Honors the same axis filters as the UI: `subCalendars`, `subCalendarsStrict`, `userIds`, `teamIds`, `projectIds`, `bucketIds`. Range is bounded at 400 days.",
      requiredScope: "calendar.read",
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: "YYYY-MM-DD (inclusive)" },
          to: { type: "string", description: "YYYY-MM-DD (inclusive)" },
          sources: {
            type: "array",
            items: {
              type: "string",
              enum: ["task", "project", "routine_run", "form_instance", "page", "calendar_event"],
            },
          },
          subCalendars: { type: "array", items: { type: "string" } },
          subCalendarsStrict: { type: "boolean", description: "Focus mode — drop unlinked items" },
          userIds: { type: "array", items: { type: "string" } },
          teamIds: { type: "array", items: { type: "string" } },
          projectIds: { type: "array", items: { type: "string" } },
          bucketIds: { type: "array", items: { type: "string" } },
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const caller = await resolveCallerRole(ctx);
        return await queryRange(ctx.prisma, {
          workspaceId: ctx.connection.workspaceId,
          callerUserId: caller.userId,
          callerRole: caller.role,
          from: String(args["from"]),
          to: String(args["to"]),
          sources: stringArrayArg(args, "sources") as never,
          subCalendars: stringArrayArg(args, "subCalendars"),
          subCalendarsStrict: boolArg(args, "subCalendarsStrict") ?? false,
          userIds: stringArrayArg(args, "userIds"),
          teamIds: stringArrayArg(args, "teamIds"),
          projectIds: stringArrayArg(args, "projectIds"),
          bucketIds: stringArrayArg(args, "bucketIds"),
        });
      },
    },

    // ─── Calendar events (write) ──────────────────────────────────

    {
      name: "create_calendar_event",
      description:
        "Create a new event on a sub-calendar. Single-day, multi-day, or recurring (NONE / GREGORIAN_YEARLY / HIJRI_YEARLY). Recurring events use `seriesEndDate` to bound the series.",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          subCalendarId: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
          startDate: { type: "string", description: "YYYY-MM-DD" },
          endDate: { type: "string", description: "YYYY-MM-DD; for multi-day events" },
          allDay: { type: "boolean", description: "Default true" },
          startTime: { type: "string", description: "HH:MM (when allDay=false)" },
          endTime: { type: "string", description: "HH:MM (when allDay=false)" },
          colorOverride: { type: "string", description: "Hex #RRGGBB; overrides the sub-calendar color" },
          recurrenceType: { type: "string", enum: ["NONE", "GREGORIAN_YEARLY", "HIJRI_YEARLY"] },
        },
        required: ["subCalendarId", "title", "startDate"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        if (!subCalendarId) throw new Error("subCalendarId is required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const input: CreateEventInput = {
          title: String(args["title"]),
          startDate: String(args["startDate"]),
          description: stringArg(args, "description") ?? null,
          endDate: stringArg(args, "endDate") ?? null,
          allDay: boolArg(args, "allDay") ?? true,
          startTime: stringArg(args, "startTime") ?? null,
          endTime: stringArg(args, "endTime") ?? null,
          colorOverride: stringArg(args, "colorOverride") ?? null,
          recurrenceType: (stringArg(args, "recurrenceType") as never) ?? "NONE",
        };
        const result = await eventService.createEvent(ctx.prisma, null, subCalendarId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "update_calendar_event",
      description:
        "Patch a calendar event. For non-recurring events pass just `patch`. For recurring events pass `scope` + `occurrenceDate` to control whether the change applies to the entire series, this occurrence and forward, or just this occurrence.",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          eventId: { type: "string" },
          scope: { type: "string", enum: ["all", "this_and_future", "this_only"] },
          occurrenceDate: { type: "string", description: "YYYY-MM-DD; required for non-`all` scopes" },
          patch: {
            type: "object",
            description: "EventPatch — title / description / startDate / endDate / startTime / endTime / colorOverride / recurrenceType / seriesEndDate",
          },
        },
        required: ["eventId", "patch"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const eventId = stringArg(args, "eventId");
        if (!eventId) throw new Error("eventId is required");
        await assertCalendarEventInWorkspace(ctx, eventId);
        const caller = await resolveCallerRole(ctx);
        const scope = stringArg(args, "scope");
        const occurrenceDate = stringArg(args, "occurrenceDate");
        const patch = args["patch"] as Record<string, unknown> | undefined;
        if (!patch) throw new Error("patch is required");
        let input: UpdateEventInput;
        if (scope === "all") {
          input = { scope: "all", patch: patch as never };
        } else if (scope === "this_and_future" && occurrenceDate) {
          input = { scope: "this_and_future", occurrenceDate, patch: patch as never };
        } else if (scope === "this_only" && occurrenceDate) {
          input = { scope: "this_only", occurrenceDate, patch: patch as never };
        } else {
          input = { patch: patch as never };
        }
        const result = await eventService.updateEvent(ctx.prisma, null, eventId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "delete_calendar_event",
      description:
        "Delete an event. For recurring events, choose the scope (`all`, `this_and_future`, or `this_only`).",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          eventId: { type: "string" },
          scope: { type: "string", enum: ["all", "this_and_future", "this_only"] },
          occurrenceDate: { type: "string", description: "YYYY-MM-DD; required for non-`all` scopes" },
        },
        required: ["eventId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const eventId = stringArg(args, "eventId");
        if (!eventId) throw new Error("eventId is required");
        await assertCalendarEventInWorkspace(ctx, eventId);
        const caller = await resolveCallerRole(ctx);
        const scope = stringArg(args, "scope");
        const occurrenceDate = stringArg(args, "occurrenceDate");
        let input: { scope: "all" } | { scope: "this_and_future"; occurrenceDate: string } | { scope: "this_only"; occurrenceDate: string };
        if (scope === "this_and_future" && occurrenceDate) {
          input = { scope: "this_and_future", occurrenceDate };
        } else if (scope === "this_only" && occurrenceDate) {
          input = { scope: "this_only", occurrenceDate };
        } else {
          input = { scope: "all" };
        }
        const result = await eventService.deleteEvent(ctx.prisma, null, eventId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── Sub-calendar access grants (TEAMS_AND_USERS scope) ──────

    {
      name: "list_sub_calendar_access",
      description: "List the access grants on a TEAMS_AND_USERS sub-calendar. Caller must be the calendar's creator or workspace OWNER/ADMIN.",
      requiredScope: "calendar.read",
      inputSchema: {
        type: "object",
        properties: { subCalendarId: { type: "string" } },
        required: ["subCalendarId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        if (!subCalendarId) throw new Error("subCalendarId is required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const result = await accessService.listAccess(ctx.prisma, subCalendarId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return { grants: result.data, total: result.data.length };
      },
    },

    {
      name: "grant_sub_calendar_access",
      description:
        "Grant access to a user OR a team on a TEAMS_AND_USERS sub-calendar. Provide exactly one of userId or teamId. Level VIEW or EDIT. Re-granting an existing subject upgrades / downgrades their level.",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          subCalendarId: { type: "string" },
          userId: { type: "string" },
          teamId: { type: "string" },
          level: { type: "string", enum: ["VIEW", "EDIT"] },
        },
        required: ["subCalendarId", "level"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        if (!subCalendarId) throw new Error("subCalendarId is required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const userId = stringArg(args, "userId");
        const teamId = stringArg(args, "teamId");
        const level = stringArg(args, "level") as SubCalendarAccessLevel | undefined;
        if (!level) throw new Error("level is required");
        const input: GrantSubCalendarAccessInput = userId
          ? { userId, level }
          : teamId
            ? { teamId, level }
            : (() => { throw new Error("exactly one of userId or teamId is required"); })();
        const result = await accessService.grantAccess(ctx.prisma, null, subCalendarId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "revoke_sub_calendar_access",
      description: "Revoke a single access grant by its row id (returned from list_sub_calendar_access).",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          subCalendarId: { type: "string" },
          accessId: { type: "string" },
        },
        required: ["subCalendarId", "accessId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const subCalendarId = stringArg(args, "subCalendarId");
        const accessId = stringArg(args, "accessId");
        if (!subCalendarId || !accessId) throw new Error("subCalendarId and accessId are required");
        await assertSubCalendarInWorkspace(ctx, subCalendarId);
        const caller = await resolveCallerRole(ctx);
        const result = await accessService.revokeAccess(ctx.prisma, null, subCalendarId, accessId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── Entity calendar memberships ──────────────────────────────

    {
      name: "list_entity_calendar_memberships",
      description:
        "List the sub-calendars a workspace entity is linked to. entityType is one of PROJECT, PROCESS_INSTANCE, GTD_ITEM, ROUTINE.",
      requiredScope: "calendar.read",
      inputSchema: {
        type: "object",
        properties: {
          entityType: { type: "string", enum: ["PROJECT", "PROCESS_INSTANCE", "GTD_ITEM", "ROUTINE"] },
          entityId: { type: "string" },
        },
        required: ["entityType", "entityId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entityType = stringArg(args, "entityType") as SubCalendarEntityType | undefined;
        const entityId = stringArg(args, "entityId");
        if (!entityType || !VALID_ENTITY_TYPES.includes(entityType)) throw new Error("entityType must be one of: " + VALID_ENTITY_TYPES.join(", "));
        if (!entityId) throw new Error("entityId is required");
        await assertCalendarEntityInWorkspace(ctx, entityType, entityId);
        const data = await membershipService.listMembershipsForEntity(ctx.prisma, entityType, entityId);
        return { memberships: data, total: data.length };
      },
    },

    {
      name: "set_entity_calendar_memberships",
      description:
        "Replace the entity's full sub-calendar membership set. Pass `subCalendarIds` as the desired full list — the service computes adds/removes vs the current set. Caller must be able to view each calendar being attached.",
      requiredScope: "calendar.write",
      inputSchema: {
        type: "object",
        properties: {
          entityType: { type: "string", enum: ["PROJECT", "PROCESS_INSTANCE", "GTD_ITEM", "ROUTINE"] },
          entityId: { type: "string" },
          subCalendarIds: { type: "array", items: { type: "string" } },
        },
        required: ["entityType", "entityId", "subCalendarIds"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entityType = stringArg(args, "entityType") as SubCalendarEntityType | undefined;
        const entityId = stringArg(args, "entityId");
        const ids = stringArrayArg(args, "subCalendarIds") ?? [];
        if (!entityType || !VALID_ENTITY_TYPES.includes(entityType)) throw new Error("entityType must be one of: " + VALID_ENTITY_TYPES.join(", "));
        if (!entityId) throw new Error("entityId is required");
        await assertCalendarEntityInWorkspace(ctx, entityType, entityId);
        const caller = await resolveCallerRole(ctx);
        const result = await membershipService.setMembershipsForEntity(
          ctx.prisma,
          ctx.connection.workspaceId,
          entityType,
          entityId,
          ids,
          caller,
        );
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return { memberships: result.data, total: result.data.length };
      },
    },
  ];
}
