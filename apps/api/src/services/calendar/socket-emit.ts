// Typed Socket.io emission helper for the master calendar (feature 055).
//
// Wraps the existing SocketService with calendar-event-specific routing rules:
//
//   PERSONAL sub-calendar mutations -> emit only to the owner's `user:{id}` room.
//   WORKSPACE sub-calendar mutations -> emit to the `workspace:{id}` room.
//
// This is defence-in-depth privacy: even if the front-end accidentally
// subscribed to a different room, PERSONAL events would never travel through
// the workspace channel.

import type { SocketService } from "../../lib/socket-service.js";
import type {
  CalendarEventCreatedEvent,
  CalendarEventDeletedEvent,
  CalendarEventUpdatedEvent,
  SubCalendarCreatedEvent,
  SubCalendarDeletedEvent,
  SubCalendarScope,
  SubCalendarScopeChangedEvent,
  SubCalendarUpdatedEvent,
} from "@axon/shared-types";

export type CalendarAudience =
  | { kind: "workspace"; workspaceId: string }
  | { kind: "user"; userId: string };

/** Pick the correct audience for a sub-calendar event based on its scope. */
export function audienceFor(scope: SubCalendarScope, ownerUserId: string, workspaceId: string): CalendarAudience {
  return scope === "PERSONAL"
    ? { kind: "user", userId: ownerUserId }
    : { kind: "workspace", workspaceId };
}

type CalendarEventMap = {
  "subcalendar:created": SubCalendarCreatedEvent;
  "subcalendar:updated": SubCalendarUpdatedEvent;
  "subcalendar:deleted": SubCalendarDeletedEvent;
  "subcalendar:scope_changed": SubCalendarScopeChangedEvent;
  "calendar_event:created": CalendarEventCreatedEvent;
  "calendar_event:updated": CalendarEventUpdatedEvent;
  "calendar_event:deleted": CalendarEventDeletedEvent;
};

/**
 * Emit a calendar socket event to the correct room. Type-checks that the
 * payload matches the event name.
 */
export function emitCalendarEvent<K extends keyof CalendarEventMap>(
  socketService: SocketService,
  eventName: K,
  payload: CalendarEventMap[K],
  audience: CalendarAudience,
): void {
  if (audience.kind === "workspace") {
    socketService.emitToWorkspace(audience.workspaceId, eventName, payload);
  } else {
    socketService.emitToUser(audience.userId, eventName, payload);
  }
}
