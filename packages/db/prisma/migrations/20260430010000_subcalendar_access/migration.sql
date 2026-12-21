-- Sub-calendar team & user access controls.
-- Adds the TEAMS_AND_USERS scope value, the SubCalendarAccessLevel enum, and
-- the SubCalendarAccess grant table. Existing PERSONAL/WORKSPACE rows are
-- unaffected.

-- ─── 1) Extend SubCalendarScope enum ────────────────────────────────────
ALTER TYPE "SubCalendarScope" ADD VALUE IF NOT EXISTS 'TEAMS_AND_USERS';

-- ─── 2) New enum: SubCalendarAccessLevel ────────────────────────────────
CREATE TYPE "SubCalendarAccessLevel" AS ENUM ('VIEW', 'EDIT');

-- ─── 3) SubCalendarAccess table ─────────────────────────────────────────
CREATE TABLE "SubCalendarAccess" (
    "id" TEXT NOT NULL,
    "subCalendarId" TEXT NOT NULL,
    "userId" TEXT,
    "teamId" TEXT,
    "level" "SubCalendarAccessLevel" NOT NULL DEFAULT 'VIEW',
    "grantedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubCalendarAccess_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SubCalendarAccess_userOrTeam_chk"
        CHECK (("userId" IS NOT NULL AND "teamId" IS NULL)
            OR ("userId" IS NULL  AND "teamId" IS NOT NULL))
);

-- Unique grants per (subcalendar, user) and (subcalendar, team) — partial,
-- so the all-NULL side is not deduplicated. Postgres treats NULL as distinct
-- in unique indexes by default; this keeps the constraint precise.
CREATE UNIQUE INDEX "SubCalendarAccess_sub_user_key"
    ON "SubCalendarAccess" ("subCalendarId", "userId")
    WHERE "userId" IS NOT NULL;
CREATE UNIQUE INDEX "SubCalendarAccess_sub_team_key"
    ON "SubCalendarAccess" ("subCalendarId", "teamId")
    WHERE "teamId" IS NOT NULL;

CREATE INDEX "SubCalendarAccess_userId_idx"   ON "SubCalendarAccess" ("userId");
CREATE INDEX "SubCalendarAccess_teamId_idx"   ON "SubCalendarAccess" ("teamId");

ALTER TABLE "SubCalendarAccess"
    ADD CONSTRAINT "SubCalendarAccess_subCalendarId_fkey"
        FOREIGN KEY ("subCalendarId") REFERENCES "SubCalendar"("id") ON DELETE CASCADE,
    ADD CONSTRAINT "SubCalendarAccess_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE,
    ADD CONSTRAINT "SubCalendarAccess_teamId_fkey"
        FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE,
    ADD CONSTRAINT "SubCalendarAccess_grantedById_fkey"
        FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE NO ACTION;
