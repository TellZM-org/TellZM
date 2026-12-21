-- Baseline migration: creates the form-process tables that have existed in
-- dev/prod since the form-based-processes feature work but were never written
-- to migration history. Authored 2026-04-26, rewritten 2026-04-26 in PR-N+1
-- to use legacy syntax (gen_random_uuid, TIMESTAMPTZ, no ON UPDATE CASCADE)
-- matching prod and the sibling baseline 20260423000000_baseline_remaining_tables.
--
-- See docs/superpowers/missing-baseline-audit.md for the full audit context.
--
-- Timestamp 20260423100000 sits before the earliest existing ALTER on these
-- tables (20260423110000_form_process_name_template), so the chain runs in
-- correct order against a fresh DB:
--
--   THIS migration   creates 3 tables + 8 indexes + 12 FKs (in their
--                    original shape — pre-ALTERs that come later)
--   20260423110000   adds nameTemplate column
--   20260423130000   adds slaPolicy + slaBreachedAt + partial index
--   20260423140000   adds Project.sourceFormProcessInstanceId FK
--   20260423150000   adds activeAssigneeIds + searchBlob + GIN index
--
-- Existing prod environment marks this migration as already-applied via
--   npx prisma migrate resolve --applied 20260423100000_baseline_form_process_tables
-- DO NOT re-run the SQL on prod — the tables already exist.

-- ─── CreateTable: FormProcessTemplate ───────────────────────────────────────
CREATE TABLE "FormProcessTemplate" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "description" TEXT,
    "descriptionAr" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "triggerFormId" TEXT NOT NULL,
    "triggerFormRef" TEXT NOT NULL,
    "masterTableId" TEXT NOT NULL,
    "slaHours" INTEGER NOT NULL DEFAULT 168,
    "nodes" JSONB NOT NULL DEFAULT '[]',
    "edges" JSONB NOT NULL DEFAULT '[]',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "archivedAt" TIMESTAMPTZ(6),

    CONSTRAINT "FormProcessTemplate_pkey" PRIMARY KEY ("id")
);

-- ─── CreateTable: FormProcessInstance ───────────────────────────────────────
CREATE TABLE "FormProcessInstance" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "templateId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "masterRecordId" TEXT NOT NULL,
    "triggeredById" TEXT NOT NULL,
    "triggeredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "slaDeadline" TIMESTAMPTZ(6),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "activeNodeRefs" JSONB NOT NULL DEFAULT '[]',
    "nodeStates" JSONB NOT NULL DEFAULT '[]',
    "completedNodes" JSONB NOT NULL DEFAULT '[]',
    "transitionLog" JSONB NOT NULL DEFAULT '[]',
    "completedAt" TIMESTAMPTZ(6),
    "cancelledAt" TIMESTAMPTZ(6),

    CONSTRAINT "FormProcessInstance_pkey" PRIMARY KEY ("id")
);

-- ─── CreateTable: FormProcessComment ────────────────────────────────────────
CREATE TABLE "FormProcessComment" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "instanceId" TEXT NOT NULL,
    "nodeRef" TEXT,
    "authorId" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "parentCommentId" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "deletedAt" TIMESTAMPTZ(6),

    CONSTRAINT "FormProcessComment_pkey" PRIMARY KEY ("id")
);

-- ─── Indexes: FormProcessTemplate ───────────────────────────────────────────
CREATE INDEX "FormProcessTemplate_workspaceId_status_idx" ON "FormProcessTemplate"("workspaceId", "status");
CREATE INDEX "FormProcessTemplate_triggerFormId_idx" ON "FormProcessTemplate"("triggerFormId");

-- ─── Indexes: FormProcessInstance ───────────────────────────────────────────
CREATE INDEX "FormProcessInstance_templateId_status_idx" ON "FormProcessInstance"("templateId", "status");
CREATE INDEX "FormProcessInstance_workspaceId_status_idx" ON "FormProcessInstance"("workspaceId", "status");
CREATE INDEX "FormProcessInstance_masterRecordId_idx" ON "FormProcessInstance"("masterRecordId");
CREATE INDEX "FormProcessInstance_triggeredById_idx" ON "FormProcessInstance"("triggeredById");

-- ─── Indexes: FormProcessComment ────────────────────────────────────────────
CREATE INDEX "FormProcessComment_instanceId_createdAt_idx" ON "FormProcessComment"("instanceId", "createdAt");
CREATE INDEX "FormProcessComment_parentCommentId_idx" ON "FormProcessComment"("parentCommentId");

-- ─── Foreign Keys: FormProcessTemplate ──────────────────────────────────────
ALTER TABLE "FormProcessTemplate" ADD CONSTRAINT "FormProcessTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
ALTER TABLE "FormProcessTemplate" ADD CONSTRAINT "FormProcessTemplate_triggerFormId_fkey" FOREIGN KEY ("triggerFormId") REFERENCES "Form"("id");
ALTER TABLE "FormProcessTemplate" ADD CONSTRAINT "FormProcessTemplate_masterTableId_fkey" FOREIGN KEY ("masterTableId") REFERENCES "BaseTable"("id");
ALTER TABLE "FormProcessTemplate" ADD CONSTRAINT "FormProcessTemplate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id");

-- ─── Foreign Keys: FormProcessInstance ──────────────────────────────────────
ALTER TABLE "FormProcessInstance" ADD CONSTRAINT "FormProcessInstance_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "FormProcessTemplate"("id");
ALTER TABLE "FormProcessInstance" ADD CONSTRAINT "FormProcessInstance_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
ALTER TABLE "FormProcessInstance" ADD CONSTRAINT "FormProcessInstance_masterRecordId_fkey" FOREIGN KEY ("masterRecordId") REFERENCES "BaseRecord"("id");
ALTER TABLE "FormProcessInstance" ADD CONSTRAINT "FormProcessInstance_triggeredById_fkey" FOREIGN KEY ("triggeredById") REFERENCES "User"("id");

-- ─── Foreign Keys: FormProcessComment ───────────────────────────────────────
ALTER TABLE "FormProcessComment" ADD CONSTRAINT "FormProcessComment_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "FormProcessInstance"("id") ON DELETE CASCADE;
ALTER TABLE "FormProcessComment" ADD CONSTRAINT "FormProcessComment_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id");
ALTER TABLE "FormProcessComment" ADD CONSTRAINT "FormProcessComment_parentCommentId_fkey" FOREIGN KEY ("parentCommentId") REFERENCES "FormProcessComment"("id") ON DELETE SET NULL;
