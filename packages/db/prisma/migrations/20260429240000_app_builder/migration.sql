-- Composable Apps over Platform Primitives (feature 056-app-builder)
-- Adds 6 new tables + 4 new enums. No changes to existing primitive tables.
-- Apps reference Form / Project / FormProcessTemplate / SubCalendar / Workflow / Page
-- by id without touching their schemas (soft pointers — no FKs to primitives).

-- 1. Enums
CREATE TYPE "AppEditScope"        AS ENUM ('CREATOR_ONLY', 'CREATOR_AND_ADMINS', 'ANYONE');
CREATE TYPE "AppUseScope"         AS ENUM ('MEMBERS', 'MEMBERS_AND_GUESTS');
CREATE TYPE "AppComponentKind"    AS ENUM ('FORM', 'PROJECT', 'PROCESS', 'SUB_CALENDAR', 'WORKFLOW', 'PAGE');
CREATE TYPE "AppPermissionLevel"  AS ENUM ('EDIT', 'USE', 'DENY_USE');

-- 2. AppTemplate (independent of any workspace)
CREATE TABLE "AppTemplate" (
    "id"          TEXT         NOT NULL,
    "key"         TEXT         NOT NULL,
    "name"        TEXT         NOT NULL,
    "description" TEXT         NOT NULL,
    "iconUrl"     TEXT,
    "version"     INTEGER      NOT NULL DEFAULT 1,
    "blueprint"   JSONB        NOT NULL,
    "isPublished" BOOLEAN      NOT NULL DEFAULT true,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AppTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppTemplate_key_key"            ON "AppTemplate"("key");
CREATE INDEX        "AppTemplate_isPublished_key_idx" ON "AppTemplate"("isPublished", "key");

-- 3. App
CREATE TABLE "App" (
    "id"                       TEXT             NOT NULL,
    "workspaceId"              TEXT             NOT NULL,
    "slug"                     TEXT             NOT NULL,
    "name"                     TEXT             NOT NULL,
    "description"              TEXT,
    "icon"                     TEXT,
    "color"                    TEXT             NOT NULL,
    "createdById"              TEXT             NOT NULL,
    "editScope"                "AppEditScope"   NOT NULL DEFAULT 'CREATOR_AND_ADMINS',
    "useScope"                 "AppUseScope"    NOT NULL DEFAULT 'MEMBERS',
    "primaryActionComponentId" TEXT,
    "designVersion"            INTEGER          NOT NULL DEFAULT 1,
    "templateId"               TEXT,
    "pinnedSortOrder"          DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt"                TIMESTAMP(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"                TIMESTAMP(3)     NOT NULL,
    "deletedAt"                TIMESTAMP(3),
    "deletedById"              TEXT,
    CONSTRAINT "App_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "App_workspaceId_slug_key"          ON "App"("workspaceId", "slug");
CREATE INDEX        "App_workspaceId_deletedAt_idx"     ON "App"("workspaceId", "deletedAt");
CREATE INDEX        "App_workspaceId_pinnedSortOrder_idx" ON "App"("workspaceId", "pinnedSortOrder");

ALTER TABLE "App"
    ADD CONSTRAINT "App_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "App"
    ADD CONSTRAINT "App_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "App"
    ADD CONSTRAINT "App_deletedById_fkey"
    FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "App"
    ADD CONSTRAINT "App_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "AppTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 4. AppComponent
CREATE TABLE "AppComponent" (
    "id"           TEXT               NOT NULL,
    "appId"        TEXT               NOT NULL,
    "kind"         "AppComponentKind" NOT NULL,
    "primitiveId"  TEXT               NOT NULL,
    "label"        TEXT               NOT NULL,
    "sortOrder"    DOUBLE PRECISION   NOT NULL DEFAULT 0,
    "config"       JSONB              NOT NULL DEFAULT '{}',
    "createdByApp" BOOLEAN            NOT NULL DEFAULT false,
    "createdAt"    TIMESTAMP(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3)       NOT NULL,
    CONSTRAINT "AppComponent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppComponent_appId_kind_primitiveId_key" ON "AppComponent"("appId", "kind", "primitiveId");
CREATE INDEX        "AppComponent_appId_sortOrder_idx"        ON "AppComponent"("appId", "sortOrder");
CREATE INDEX        "AppComponent_primitiveId_idx"            ON "AppComponent"("primitiveId");

ALTER TABLE "AppComponent"
    ADD CONSTRAINT "AppComponent_appId_fkey"
    FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 5. AppWire
CREATE TABLE "AppWire" (
    "id"                       TEXT             NOT NULL,
    "appId"                    TEXT             NOT NULL,
    "sourceComponentId"        TEXT,
    "sourceEvent"              TEXT             NOT NULL,
    "condition"                JSONB,
    "targetComponentId"        TEXT,
    "targetAction"             TEXT             NOT NULL,
    "actionConfig"             JSONB            NOT NULL DEFAULT '{}',
    "populatesInstancePointer" BOOLEAN          NOT NULL DEFAULT false,
    "instancePointerField"     TEXT,
    "isPrimaryActionWire"      BOOLEAN          NOT NULL DEFAULT false,
    "sortOrder"                DOUBLE PRECISION NOT NULL DEFAULT 0,
    "enabled"                  BOOLEAN          NOT NULL DEFAULT true,
    "createdAt"                TIMESTAMP(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"                TIMESTAMP(3)     NOT NULL,
    CONSTRAINT "AppWire_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AppWire_appId_sourceEvent_idx"         ON "AppWire"("appId", "sourceEvent");
CREATE INDEX "AppWire_appId_isPrimaryActionWire_idx" ON "AppWire"("appId", "isPrimaryActionWire");
CREATE INDEX "AppWire_sourceComponentId_idx"         ON "AppWire"("sourceComponentId");
CREATE INDEX "AppWire_targetComponentId_idx"         ON "AppWire"("targetComponentId");

ALTER TABLE "AppWire"
    ADD CONSTRAINT "AppWire_appId_fkey"
    FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AppWire"
    ADD CONSTRAINT "AppWire_sourceComponentId_fkey"
    FOREIGN KEY ("sourceComponentId") REFERENCES "AppComponent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AppWire"
    ADD CONSTRAINT "AppWire_targetComponentId_fkey"
    FOREIGN KEY ("targetComponentId") REFERENCES "AppComponent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 6. AppInstanceRecord
CREATE TABLE "AppInstanceRecord" (
    "id"                TEXT         NOT NULL,
    "appId"             TEXT         NOT NULL,
    "name"              TEXT         NOT NULL,
    "status"            TEXT         NOT NULL DEFAULT 'active',
    "formSubmissionId"  TEXT,
    "projectId"         TEXT,
    "processInstanceId" TEXT,
    "calendarEventIds"  JSONB        NOT NULL DEFAULT '[]',
    "pageId"            TEXT,
    "metadata"          JSONB        NOT NULL DEFAULT '{}',
    "createdById"       TEXT         NOT NULL,
    "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"         TIMESTAMP(3) NOT NULL,
    "archivedAt"        TIMESTAMP(3),
    "deletedAt"         TIMESTAMP(3),
    CONSTRAINT "AppInstanceRecord_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AppInstanceRecord_appId_status_createdAt_idx" ON "AppInstanceRecord"("appId", "status", "createdAt");
CREATE INDEX "AppInstanceRecord_appId_deletedAt_idx"        ON "AppInstanceRecord"("appId", "deletedAt");
CREATE INDEX "AppInstanceRecord_formSubmissionId_idx"       ON "AppInstanceRecord"("formSubmissionId");
CREATE INDEX "AppInstanceRecord_projectId_idx"              ON "AppInstanceRecord"("projectId");
CREATE INDEX "AppInstanceRecord_processInstanceId_idx"      ON "AppInstanceRecord"("processInstanceId");

ALTER TABLE "AppInstanceRecord"
    ADD CONSTRAINT "AppInstanceRecord_appId_fkey"
    FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AppInstanceRecord"
    ADD CONSTRAINT "AppInstanceRecord_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 7. AppPermission
CREATE TABLE "AppPermission" (
    "id"          TEXT                 NOT NULL,
    "appId"       TEXT                 NOT NULL,
    "userId"      TEXT                 NOT NULL,
    "level"       "AppPermissionLevel" NOT NULL,
    "grantedById" TEXT                 NOT NULL,
    "createdAt"   TIMESTAMP(3)         NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppPermission_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppPermission_appId_userId_key" ON "AppPermission"("appId", "userId");
CREATE INDEX        "AppPermission_userId_idx"       ON "AppPermission"("userId");

ALTER TABLE "AppPermission"
    ADD CONSTRAINT "AppPermission_appId_fkey"
    FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AppPermission"
    ADD CONSTRAINT "AppPermission_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AppPermission"
    ADD CONSTRAINT "AppPermission_grantedById_fkey"
    FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
