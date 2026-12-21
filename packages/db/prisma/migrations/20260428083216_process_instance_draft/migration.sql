-- Draft Trigger Flow (feature 053)
-- 4 new tables. See specs/053-draft-trigger-flow/data-model.md.

-- ProcessInstanceDraft (US1, US2, foundational)
CREATE TABLE "ProcessInstanceDraft" (
  "id"              TEXT NOT NULL,
  "workspaceId"     TEXT NOT NULL,
  "templateId"      TEXT NOT NULL,
  "values"          JSONB NOT NULL DEFAULT '{}',
  "fieldUpdatedAt"  JSONB NOT NULL DEFAULT '{}',
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdById"     TEXT NOT NULL,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  "lastEditedById"  TEXT NOT NULL,

  CONSTRAINT "ProcessInstanceDraft_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProcessInstanceDraft_templateId_key" ON "ProcessInstanceDraft"("templateId");
CREATE UNIQUE INDEX "ProcessInstanceDraft_workspaceId_templateId_key" ON "ProcessInstanceDraft"("workspaceId","templateId");
CREATE INDEX "ProcessInstanceDraft_workspaceId_idx" ON "ProcessInstanceDraft"("workspaceId");

ALTER TABLE "ProcessInstanceDraft"
  ADD CONSTRAINT "ProcessInstanceDraft_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProcessInstanceDraft"
  ADD CONSTRAINT "ProcessInstanceDraft_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "FormProcessTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProcessInstanceDraft"
  ADD CONSTRAINT "ProcessInstanceDraft_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "ProcessInstanceDraft"
  ADD CONSTRAINT "ProcessInstanceDraft_lastEditedById_fkey"
  FOREIGN KEY ("lastEditedById") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- DraftAdminAudit (FR-017a, US1 placeholder; admin-view route lands later)
CREATE TABLE "DraftAdminAudit" (
  "id"             TEXT NOT NULL,
  "draftId"        TEXT NOT NULL,
  "templateId"     TEXT NOT NULL,
  "workspaceId"    TEXT NOT NULL,
  "actorUserId"    TEXT NOT NULL,
  "readAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "draftStateHash" TEXT NOT NULL,

  CONSTRAINT "DraftAdminAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DraftAdminAudit_workspaceId_readAt_idx" ON "DraftAdminAudit"("workspaceId","readAt");
CREATE INDEX "DraftAdminAudit_draftId_idx" ON "DraftAdminAudit"("draftId");
CREATE INDEX "DraftAdminAudit_actorUserId_idx" ON "DraftAdminAudit"("actorUserId");

ALTER TABLE "DraftAdminAudit"
  ADD CONSTRAINT "DraftAdminAudit_draftId_fkey"
  FOREIGN KEY ("draftId") REFERENCES "ProcessInstanceDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DraftAdminAudit"
  ADD CONSTRAINT "DraftAdminAudit_actorUserId_fkey"
  FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ProcessInstanceDraftRevision (US5)
CREATE TABLE "ProcessInstanceDraftRevision" (
  "id"                      TEXT NOT NULL,
  "draftId"                 TEXT NOT NULL,
  "version"                 INTEGER NOT NULL,
  "valuesSnapshot"          JSONB NOT NULL,
  "fieldUpdatedAtSnapshot"  JSONB NOT NULL,
  "takenAt"                 TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "takenById"               TEXT NOT NULL,
  "note"                    TEXT,
  "changedFieldCount"       INTEGER NOT NULL DEFAULT 0,
  "changedFields"           JSONB NOT NULL DEFAULT '[]',

  CONSTRAINT "ProcessInstanceDraftRevision_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProcessInstanceDraftRevision_draftId_version_key" ON "ProcessInstanceDraftRevision"("draftId","version");
CREATE INDEX "ProcessInstanceDraftRevision_draftId_takenAt_idx" ON "ProcessInstanceDraftRevision"("draftId","takenAt");

ALTER TABLE "ProcessInstanceDraftRevision"
  ADD CONSTRAINT "ProcessInstanceDraftRevision_draftId_fkey"
  FOREIGN KEY ("draftId") REFERENCES "ProcessInstanceDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProcessInstanceDraftRevision"
  ADD CONSTRAINT "ProcessInstanceDraftRevision_takenById_fkey"
  FOREIGN KEY ("takenById") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ProcessInstanceDraftTemplate (US6)
CREATE TABLE "ProcessInstanceDraftTemplate" (
  "id"                TEXT NOT NULL,
  "workspaceId"       TEXT NOT NULL,
  "sourceTemplateId"  TEXT NOT NULL,
  "name"              TEXT NOT NULL,
  "description"       TEXT,
  "values"            JSONB NOT NULL,
  "createdById"       TEXT NOT NULL,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL,
  "deletedAt"         TIMESTAMP(3),

  CONSTRAINT "ProcessInstanceDraftTemplate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProcessInstanceDraftTemplate_workspaceId_sourceTemplateId_dele_idx" ON "ProcessInstanceDraftTemplate"("workspaceId","sourceTemplateId","deletedAt");

ALTER TABLE "ProcessInstanceDraftTemplate"
  ADD CONSTRAINT "ProcessInstanceDraftTemplate_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProcessInstanceDraftTemplate"
  ADD CONSTRAINT "ProcessInstanceDraftTemplate_sourceTemplateId_fkey"
  FOREIGN KEY ("sourceTemplateId") REFERENCES "FormProcessTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProcessInstanceDraftTemplate"
  ADD CONSTRAINT "ProcessInstanceDraftTemplate_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
