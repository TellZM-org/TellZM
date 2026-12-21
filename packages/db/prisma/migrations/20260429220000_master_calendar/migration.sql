-- Master Calendar (feature 055-master-calendar)
-- Adds Workspace.timezone column for server-side date formatting (FR-024 / research decision 6).
-- Adds three new tables: SubCalendar, CalendarEvent, CalendarEventOverride.
-- Adds two new enums: SubCalendarScope, RecurrenceType.
-- No data backfill required — Workspace.timezone has a usable column default; new tables are net-new.

-- 0. Add Workspace.timezone (existing rows get 'UTC' via the default).
ALTER TABLE "Workspace" ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'UTC';

-- 1. Enums.
CREATE TYPE "SubCalendarScope" AS ENUM ('PERSONAL', 'WORKSPACE');
CREATE TYPE "RecurrenceType"   AS ENUM ('NONE', 'GREGORIAN_YEARLY', 'HIJRI_YEARLY');

-- 2. SubCalendar.
CREATE TABLE "SubCalendar" (
    "id"           TEXT             NOT NULL,
    "workspaceId"  TEXT             NOT NULL,
    "createdById"  TEXT             NOT NULL,
    "name"         TEXT             NOT NULL,
    "description"  TEXT,
    "color"        TEXT             NOT NULL,
    "scope"        "SubCalendarScope" NOT NULL DEFAULT 'WORKSPACE',
    "isArchived"   BOOLEAN          NOT NULL DEFAULT false,
    "createdAt"    TIMESTAMP(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3)     NOT NULL,
    "deletedAt"    TIMESTAMP(3),
    "deletedById"  TEXT,

    CONSTRAINT "SubCalendar_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SubCalendar_workspaceId_scope_idx"     ON "SubCalendar"("workspaceId", "scope");
CREATE INDEX "SubCalendar_workspaceId_deletedAt_idx" ON "SubCalendar"("workspaceId", "deletedAt");

ALTER TABLE "SubCalendar"
    ADD CONSTRAINT "SubCalendar_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SubCalendar"
    ADD CONSTRAINT "SubCalendar_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SubCalendar"
    ADD CONSTRAINT "SubCalendar_deletedById_fkey"
    FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 3. CalendarEvent.
CREATE TABLE "CalendarEvent" (
    "id"             TEXT             NOT NULL,
    "subCalendarId"  TEXT             NOT NULL,
    "createdById"    TEXT             NOT NULL,
    "title"          TEXT             NOT NULL,
    "description"    TEXT,
    "colorOverride"  TEXT,
    "allDay"         BOOLEAN          NOT NULL DEFAULT true,
    "startDate"      DATE             NOT NULL,
    "endDate"        DATE,
    "startTime"      TEXT,
    "endTime"        TEXT,
    "recurrenceType" "RecurrenceType" NOT NULL DEFAULT 'NONE',
    "seriesEndDate"  DATE,
    "parentEventId"  TEXT,
    "createdAt"      TIMESTAMP(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      TIMESTAMP(3)     NOT NULL,
    "deletedAt"      TIMESTAMP(3),
    "deletedById"    TEXT,

    CONSTRAINT "CalendarEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CalendarEvent_subCalendarId_startDate_idx"      ON "CalendarEvent"("subCalendarId", "startDate");
CREATE INDEX "CalendarEvent_subCalendarId_recurrenceType_idx" ON "CalendarEvent"("subCalendarId", "recurrenceType");
CREATE INDEX "CalendarEvent_subCalendarId_deletedAt_idx"      ON "CalendarEvent"("subCalendarId", "deletedAt");

ALTER TABLE "CalendarEvent"
    ADD CONSTRAINT "CalendarEvent_subCalendarId_fkey"
    FOREIGN KEY ("subCalendarId") REFERENCES "SubCalendar"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CalendarEvent"
    ADD CONSTRAINT "CalendarEvent_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CalendarEvent"
    ADD CONSTRAINT "CalendarEvent_deletedById_fkey"
    FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CalendarEvent"
    ADD CONSTRAINT "CalendarEvent_parentEventId_fkey"
    FOREIGN KEY ("parentEventId") REFERENCES "CalendarEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 4. CalendarEventOverride.
CREATE TABLE "CalendarEventOverride" (
    "id"               TEXT         NOT NULL,
    "calendarEventId"  TEXT         NOT NULL,
    "occurrenceDate"   DATE         NOT NULL,
    "suppressed"       BOOLEAN      NOT NULL DEFAULT false,
    "overridePayload"  JSONB,
    "createdById"      TEXT         NOT NULL,
    "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"        TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarEventOverride_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CalendarEventOverride_calendarEventId_occurrenceDate_key"
    ON "CalendarEventOverride"("calendarEventId", "occurrenceDate");
CREATE INDEX "CalendarEventOverride_calendarEventId_idx"
    ON "CalendarEventOverride"("calendarEventId");

ALTER TABLE "CalendarEventOverride"
    ADD CONSTRAINT "CalendarEventOverride_calendarEventId_fkey"
    FOREIGN KEY ("calendarEventId") REFERENCES "CalendarEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CalendarEventOverride"
    ADD CONSTRAINT "CalendarEventOverride_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
