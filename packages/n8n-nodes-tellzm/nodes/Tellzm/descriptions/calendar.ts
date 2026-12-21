import type { IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { mcpCall } from "../helpers/mcpCall.js";
import { assertScope } from "../helpers/scopeGuard.js";
import { deriveIdempotencyKey } from "../helpers/idempotency.js";

const show = (ops?: string[]): INodeProperties["displayOptions"] => ({
  show: { resource: ["calendar"], ...(ops ? { operation: ops } : {}) },
});

export const properties: INodeProperties[] = [
  {
    displayName: "Operation",
    name: "operation",
    type: "options",
    noDataExpression: true,
    displayOptions: show(),
    default: "listSubCalendars",
    options: [
      { name: "List Sub-Calendars", value: "listSubCalendars", action: "List sub-calendars" },
      { name: "Get Event", value: "getEvent", action: "Get event" },
      { name: "List Events", value: "listEvents", action: "List events" },
      { name: "Query Range", value: "queryRange", action: "Query date range" },
      { name: "Create Event", value: "createEvent", action: "Create an event" },
      { name: "Update Event", value: "updateEvent", action: "Update an event" },
      { name: "Delete Event", value: "deleteEvent", action: "Delete an event" },
    ],
  },
  {
    displayName: "Sub-Calendar ID",
    name: "subCalendarId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the sub-calendar",
    displayOptions: show(["listEvents", "createEvent"]),
  },
  {
    displayName: "Event ID",
    name: "eventId",
    type: "string",
    required: true,
    default: "",
    description: "The id of the event",
    displayOptions: show(["getEvent", "updateEvent", "deleteEvent"]),
  },
  {
    displayName: "Start (ISO-8601)",
    name: "startAt",
    type: "string",
    required: true,
    default: "",
    description: "Inclusive start",
    displayOptions: show(["queryRange"]),
  },
  {
    displayName: "End (ISO-8601)",
    name: "endAt",
    type: "string",
    required: true,
    default: "",
    description: "Exclusive end",
    displayOptions: show(["queryRange"]),
  },
  {
    displayName: "Event Body (JSON)",
    name: "eventBody",
    type: "json",
    default: '{\n  "title": "",\n  "startAt": "",\n  "endAt": ""\n}',
    required: true,
    description: "Event fields: title, startAt, endAt, location, attendees[], recurrence.",
    displayOptions: show(["createEvent", "updateEvent"]),
  },
];

async function listSubCalendars(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "calendar.read");
  const data = await mcpCall.call(this, "list_sub_calendars", {});
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((c) => ({
    json: c as unknown as Record<string, never>,
  }));
}

async function getEvent(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "calendar.read");
  const eventId = this.getNodeParameter("eventId", i) as string;
  const data = await mcpCall.call(this, "get_calendar_event", { eventId });
  return [{ json: data as unknown as Record<string, never> }];
}

async function listEvents(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "calendar.read");
  const subCalendarId = this.getNodeParameter("subCalendarId", i, "") as string;
  const args: Record<string, unknown> = {};
  if (subCalendarId) args.subCalendarId = subCalendarId;
  const data = await mcpCall.call(this, "list_calendar_events", args);
  const items = (data as { items?: unknown[] } | unknown[])?.["items" as never] ??
    (Array.isArray(data) ? data : []);
  return (items as Array<Record<string, unknown>>).map((e) => ({
    json: e as unknown as Record<string, never>,
  }));
}

async function queryRange(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "calendar.read");
  const startsAt = this.getNodeParameter("startsAt", i) as string;
  const endsAt = this.getNodeParameter("endsAt", i) as string;
  const data = await mcpCall.call(this, "query_calendar_range", { startsAt, endsAt });
  return [{ json: data as unknown as Record<string, never> }];
}

async function createEvent(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "calendar.write");
  const body = this.getNodeParameter("eventBody", i) as Record<string, unknown>;
  const key = deriveIdempotencyKey(this, i, "calendar.event.create");
  const data = await mcpCall.call(this, "create_calendar_event", body, { idempotencyKey: key });
  return [{ json: data as unknown as Record<string, never> }];
}

async function updateEvent(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "calendar.write");
  const eventId = this.getNodeParameter("eventId", i) as string;
  const body = this.getNodeParameter("eventBody", i) as Record<string, unknown>;
  const data = await mcpCall.call(this, "update_calendar_event", { eventId, ...body });
  return [{ json: data as unknown as Record<string, never> }];
}

async function deleteEvent(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
  await assertScope.call(this, "calendar.write");
  const eventId = this.getNodeParameter("eventId", i) as string;
  await mcpCall.call(this, "delete_calendar_event", { eventId });
  return [{ json: { ok: true, eventId, deleted: true } }];
}

export const handlers = { listSubCalendars, getEvent, listEvents, queryRange, createEvent, updateEvent, deleteEvent };
