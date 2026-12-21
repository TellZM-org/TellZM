// Master Calendar (feature 055-master-calendar) — shared types.
// Consumed by apps/api (route handlers, services) and apps/web (hooks, components).

export type SubCalendarScope = "PERSONAL" | "WORKSPACE" | "TEAMS_AND_USERS";

export type SubCalendarAccessLevel = "VIEW" | "EDIT";

export type RecurrenceType = "NONE" | "GREGORIAN_YEARLY" | "HIJRI_YEARLY";

// ---------------------------------------------------------------------------
// SubCalendarAccess (feature: teams + users access controls)
// ---------------------------------------------------------------------------
// One row grants either a user OR a team (never both). Applies when the
// SubCalendar's scope = TEAMS_AND_USERS. Creator + workspace OWNER/ADMIN
// always have full access regardless of grants.
export type SubCalendarAccess = {
  id: string;
  subCalendarId: string;
  userId: string | null;
  teamId: string | null;
  level: SubCalendarAccessLevel;
  grantedById: string;
  createdAt: string;
};

export type SubCalendarAccessWithSubject = SubCalendarAccess & {
  /** Display name of the user OR team granted access. */
  subjectName: string;
  subjectKind: "user" | "team";
};

export type GrantSubCalendarAccessInput =
  | { userId: string; teamId?: undefined; level: SubCalendarAccessLevel }
  | { teamId: string; userId?: undefined; level: SubCalendarAccessLevel };

// ---------------------------------------------------------------------------
// SubCalendarMembership — polymorphic links from workspace entities to
// sub-calendars. Used by the master calendar filter so that selecting
// "show only Marketing Calendar" narrows tasks (via project), projects, and
// form-process instances accordingly.
// ---------------------------------------------------------------------------

export type SubCalendarEntityType = "PROJECT" | "PROCESS_INSTANCE" | "GTD_ITEM" | "ROUTINE";

export type SubCalendarMembership = {
  id: string;
  subCalendarId: string;
  entityType: SubCalendarEntityType;
  entityId: string;
  createdById: string;
  createdAt: string;
};

export type SubCalendarMembershipWithCalendar = SubCalendarMembership & {
  subCalendarName: string;
  subCalendarColor: string;
};

export type SetMembershipsInput = {
  entityType: SubCalendarEntityType;
  entityId: string;
  /** Replaces the entity's full membership set with this list of sub-calendar ids. */
  subCalendarIds: string[];
};

// ---------------------------------------------------------------------------
// DB record shapes (mirror the Prisma models, dates as ISO strings on the wire)
// ---------------------------------------------------------------------------

export type SubCalendar = {
  id: string;
  workspaceId: string;
  createdById: string;
  name: string;
  description: string | null;
  color: string;
  scope: SubCalendarScope;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedById: string | null;
};

export type SubCalendarSummary = SubCalendar & {
  createdByName: string;
  eventCount: number;
  canEdit: boolean;
  /** Number of explicit user/team grants (only meaningful for TEAMS_AND_USERS). */
  grantCount: number;
};

export type CalendarEvent = {
  id: string;
  subCalendarId: string;
  createdById: string;
  title: string;
  description: string | null;
  colorOverride: string | null;
  allDay: boolean;
  startDate: string; // 'YYYY-MM-DD'
  endDate: string | null;
  startTime: string | null; // 'HH:MM'
  endTime: string | null;
  recurrenceType: RecurrenceType;
  seriesEndDate: string | null;
  parentEventId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedById: string | null;
};

export type CalendarEventOverride = {
  id: string;
  calendarEventId: string;
  occurrenceDate: string;
  suppressed: boolean;
  overridePayload: Partial<{
    title: string;
    description: string | null;
    colorOverride: string | null;
    startTime: string | null;
    endTime: string | null;
    endDate: string | null;
  }> | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
};

// ---------------------------------------------------------------------------
// Master calendar feed (GET /workspaces/:id/calendar/range)
// ---------------------------------------------------------------------------

export type CalendarEntryKind =
  | "task"
  | "project"
  | "routine_run"
  | "form_instance"
  | "page"
  | "calendar_event";

export type CalendarEntry = {
  kind: CalendarEntryKind;
  /** Stable ID for React keys. For recurring occurrences = `${eventId}__${occurrenceDate}`. */
  id: string;
  /** DB id of the underlying record. */
  sourceId: string;
  subCalendarId?: string;
  subCalendarName?: string;
  title: string;
  startDate: string;
  endDate: string | null;
  allDay: boolean;
  startTime?: string | null;
  endTime?: string | null;
  color: string;
  icon: string;
  link: string;
  recurrence?: {
    type: "GREGORIAN_YEARLY" | "HIJRI_YEARLY";
    isOccurrence: boolean;
    originalEventId: string;
    occurrenceDate: string;
  };
  meta?: Record<string, unknown>;
};

export type CalendarRangeMeta = {
  counts: Record<CalendarEntryKind, number>;
  routineProjectionCapHit: boolean;
  subCalendars: Array<{
    id: string;
    name: string;
    color: string;
    scope: SubCalendarScope;
    isVisible: boolean;
  }>;
};

export type CalendarRangeResponse = {
  from: string;
  to: string;
  workspaceTimezone: string;
  entries: CalendarEntry[];
  meta: CalendarRangeMeta;
};

export type CalendarRangeQuery = {
  from: string;
  to: string;
  sources?: CalendarEntryKind[];
  subCalendars?: string[];
  projectId?: string;
};

// ---------------------------------------------------------------------------
// Mutation inputs
// ---------------------------------------------------------------------------

export type CreateSubCalendarInput = {
  name: string;
  description?: string | null;
  color: string;
  scope?: SubCalendarScope;
};

export type UpdateSubCalendarInput = Partial<{
  name: string;
  description: string | null;
  color: string;
  scope: SubCalendarScope;
  isArchived: boolean;
}>;

export type CreateEventInput = {
  title: string;
  description?: string | null;
  startDate: string;
  endDate?: string | null;
  allDay?: boolean;
  startTime?: string | null;
  endTime?: string | null;
  colorOverride?: string | null;
  recurrenceType?: RecurrenceType;
};

export type RecurrenceScope = "this_only" | "this_and_future" | "all";

export type EventPatch = Partial<{
  title: string;
  description: string | null;
  startDate: string;
  endDate: string | null;
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
  colorOverride: string | null;
  recurrenceType: RecurrenceType;
}>;

export type UpdateEventInput =
  | { scope: "all"; patch: EventPatch }
  | { scope: "this_and_future"; occurrenceDate: string; patch: EventPatch }
  | { scope: "this_only"; occurrenceDate: string; patch: EventPatch }
  | { patch: EventPatch }; // non-recurring events

export type DeleteEventInput =
  | { scope: "all" }
  | { scope: "this_and_future"; occurrenceDate: string }
  | { scope: "this_only"; occurrenceDate: string }
  | Record<string, never>; // non-recurring events

export type UpdateEventResult =
  | { result: "all"; event: CalendarEvent }
  | { result: "split"; event: CalendarEvent; newEvent: CalendarEvent }
  | { result: "override"; event: CalendarEvent; override: CalendarEventOverride };

export type DeleteEventResult = {
  result: "all" | "clipped" | "suppressed";
  id: string;
  occurrenceDate?: string;
  seriesEndDate?: string;
};

// ---------------------------------------------------------------------------
// Per-user filter preference (stored under UserPreference key
// `calendar.filters.{workspaceId}`).
// ---------------------------------------------------------------------------

export type CalendarFilterPreference = {
  sources: CalendarEntryKind[];
  hiddenSubCalendarIds: string[];
  viewMode: "month" | "week" | "year";
  /** When true, the calendar filter is in "focus" mode: only entities WITH a
   * membership in the visible sub-calendar set show — items not linked to
   * any sub-calendar are hidden too. When false (default), the filter is in
   * "hide-by-tag" mode: unlinked items always show, only items whose
   * memberships all sit in hidden calendars get filtered out. */
  subCalendarsStrict?: boolean;
  /** Multi-select filters. Empty / undefined = "no filter on this axis".
   * When non-empty, only entries matching the corresponding axis show. */
  userIds?: string[];     // by assignee / creator
  teamIds?: string[];     // by team
  projectIds?: string[];  // by parent project
  bucketIds?: string[];   // via the caller's BucketAssignment rows
};
