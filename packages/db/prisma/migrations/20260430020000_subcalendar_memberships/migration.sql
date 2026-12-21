-- Sub-calendar memberships — polymorphic association linking workspace
-- entities (PROJECT / PROCESS_INSTANCE / GTD_ITEM) to one or more
-- SubCalendars. Used by the master calendar to filter tasks/projects/process
-- instances by the caller's sub-calendar selection.

CREATE TABLE "SubCalendarMembership" (
    "id" TEXT NOT NULL,
    "subCalendarId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubCalendarMembership_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SubCalendarMembership_sub_entity_key"
    ON "SubCalendarMembership" ("subCalendarId", "entityType", "entityId");

CREATE INDEX "SubCalendarMembership_entity_idx"
    ON "SubCalendarMembership" ("entityType", "entityId");

CREATE INDEX "SubCalendarMembership_subCalendarId_idx"
    ON "SubCalendarMembership" ("subCalendarId");

ALTER TABLE "SubCalendarMembership"
    ADD CONSTRAINT "SubCalendarMembership_subCalendarId_fkey"
        FOREIGN KEY ("subCalendarId") REFERENCES "SubCalendar"("id") ON DELETE CASCADE,
    ADD CONSTRAINT "SubCalendarMembership_createdById_fkey"
        FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE NO ACTION;
