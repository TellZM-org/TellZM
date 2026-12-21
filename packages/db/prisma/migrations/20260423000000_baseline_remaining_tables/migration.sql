-- Baseline migration: creates the six tables that have existed in prod since
-- the Forms v2 + granular-permissions PRs but were never written to migration
-- history. Authored 2026-04-26 in response to PR-N's discovery that the
-- form-process tables had the same gap, and the wider audit at
-- docs/superpowers/missing-baseline-audit.md.
--
-- Tables created (dependency order):
--   Form, OptionSource, WorkspaceRoleMember (depend only on existing tables)
--   FormLink, FormAutomation, FormApproval (depend on Form / FormSubmission)
--
-- Timestamp 20260423000000 sits between the latest existing migration
-- (20260416050000_pages_publishing) and the form-process baseline at
-- 20260423100000, ensuring:
--   * FormSubmission (created in 20260416030000_page_templates) exists
--     before FormApproval references it
--   * Form exists before 20260423100000_baseline_form_process_tables's
--     FormProcessTemplate.triggerFormId FK to Form
--   * WorkspaceRole (created in 20260412175027_granular_permissions) exists
--     before WorkspaceRoleMember references it
--
-- Style match for prod's legacy state (per audit doc, "Pre-existing drift
-- to absorb in the baseline"):
--   * Id columns use `gen_random_uuid()::text` defaults (legacy from db push)
--   * Timestamp columns use TIMESTAMPTZ(6) (matches what's in prod)
--   * FK constraints omit ON UPDATE CASCADE (matches what's in prod)
--
-- Existing prod environment marks this migration as already-applied via
--   npx prisma migrate resolve --applied 20260423000000_baseline_remaining_tables
-- DO NOT re-run the SQL on prod — the tables already exist.

-- ─── CreateTable: Form ──────────────────────────────────────────────────────
CREATE TABLE "Form" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "tableId" TEXT NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "fieldMappings" JSONB NOT NULL DEFAULT '[]',
    "settings" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "deletedAt" TIMESTAMPTZ(6),
    "layout" JSONB NOT NULL DEFAULT '[]',
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "defaultLanguage" TEXT NOT NULL DEFAULT 'en',
    "publishedAt" TIMESTAMPTZ(6),

    CONSTRAINT "Form_pkey" PRIMARY KEY ("id")
);

-- ─── CreateTable: OptionSource ──────────────────────────────────────────────
CREATE TABLE "OptionSource" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "description" TEXT,
    "type" TEXT NOT NULL,
    "tableId" TEXT,
    "displayColumn" TEXT,
    "valueColumn" TEXT,
    "extraColumns" JSONB,
    "entityType" TEXT,
    "options" JSONB,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "deletedAt" TIMESTAMPTZ(6),

    CONSTRAINT "OptionSource_pkey" PRIMARY KEY ("id")
);

-- ─── CreateTable: WorkspaceRoleMember ───────────────────────────────────────
CREATE TABLE "WorkspaceRoleMember" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "workspaceId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "WorkspaceRoleMember_pkey" PRIMARY KEY ("id")
);

-- ─── CreateTable: FormLink ──────────────────────────────────────────────────
CREATE TABLE "FormLink" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "formId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "FormLink_pkey" PRIMARY KEY ("id")
);

-- ─── CreateTable: FormAutomation ────────────────────────────────────────────
CREATE TABLE "FormAutomation" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "formId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "triggerType" TEXT NOT NULL,
    "triggerConfig" JSONB NOT NULL DEFAULT '{}',
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "FormAutomation_pkey" PRIMARY KEY ("id")
);

-- ─── CreateTable: FormApproval ──────────────────────────────────────────────
CREATE TABLE "FormApproval" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
    "submissionId" TEXT NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "approverId" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "FormApproval_pkey" PRIMARY KEY ("id")
);

-- ─── Indexes: Form ──────────────────────────────────────────────────────────
CREATE INDEX "Form_tableId_idx" ON "Form"("tableId");
CREATE INDEX "Form_workspaceId_deletedAt_idx" ON "Form"("workspaceId", "deletedAt");
CREATE UNIQUE INDEX "Form_workspaceId_slug_key" ON "Form"("workspaceId", "slug");

-- ─── Indexes: OptionSource ──────────────────────────────────────────────────
CREATE INDEX "OptionSource_workspaceId_deletedAt_idx" ON "OptionSource"("workspaceId", "deletedAt");

-- ─── Indexes: WorkspaceRoleMember ───────────────────────────────────────────
CREATE INDEX "WorkspaceRoleMember_roleId_idx" ON "WorkspaceRoleMember"("roleId");
CREATE INDEX "WorkspaceRoleMember_workspaceId_userId_idx" ON "WorkspaceRoleMember"("workspaceId", "userId");
CREATE UNIQUE INDEX "WorkspaceRoleMember_roleId_userId_key" ON "WorkspaceRoleMember"("roleId", "userId");

-- ─── Indexes: FormLink ──────────────────────────────────────────────────────
CREATE INDEX "FormLink_entityType_entityId_idx" ON "FormLink"("entityType", "entityId");
CREATE UNIQUE INDEX "FormLink_formId_entityType_entityId_key" ON "FormLink"("formId", "entityType", "entityId");

-- ─── Indexes: FormAutomation ────────────────────────────────────────────────
CREATE INDEX "FormAutomation_formId_triggerType_idx" ON "FormAutomation"("formId", "triggerType");

-- ─── Indexes: FormApproval ──────────────────────────────────────────────────
CREATE INDEX "FormApproval_submissionId_idx" ON "FormApproval"("submissionId");

-- ─── Foreign Keys: Form ─────────────────────────────────────────────────────
ALTER TABLE "Form" ADD CONSTRAINT "Form_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
ALTER TABLE "Form" ADD CONSTRAINT "Form_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BaseTable"("id") ON DELETE CASCADE;
ALTER TABLE "Form" ADD CONSTRAINT "Form_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id");

-- ─── Foreign Keys: OptionSource ─────────────────────────────────────────────
ALTER TABLE "OptionSource" ADD CONSTRAINT "OptionSource_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
ALTER TABLE "OptionSource" ADD CONSTRAINT "OptionSource_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BaseTable"("id") ON DELETE SET NULL;
ALTER TABLE "OptionSource" ADD CONSTRAINT "OptionSource_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id");

-- ─── Foreign Keys: WorkspaceRoleMember ──────────────────────────────────────
ALTER TABLE "WorkspaceRoleMember" ADD CONSTRAINT "WorkspaceRoleMember_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
ALTER TABLE "WorkspaceRoleMember" ADD CONSTRAINT "WorkspaceRoleMember_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "WorkspaceRole"("id") ON DELETE CASCADE;
ALTER TABLE "WorkspaceRoleMember" ADD CONSTRAINT "WorkspaceRoleMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE;

-- ─── Foreign Keys: FormLink ─────────────────────────────────────────────────
ALTER TABLE "FormLink" ADD CONSTRAINT "FormLink_formId_fkey" FOREIGN KEY ("formId") REFERENCES "Form"("id") ON DELETE CASCADE;

-- ─── Foreign Keys: FormAutomation ───────────────────────────────────────────
ALTER TABLE "FormAutomation" ADD CONSTRAINT "FormAutomation_formId_fkey" FOREIGN KEY ("formId") REFERENCES "Form"("id") ON DELETE CASCADE;
ALTER TABLE "FormAutomation" ADD CONSTRAINT "FormAutomation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id");

-- ─── Foreign Keys: FormApproval ─────────────────────────────────────────────
ALTER TABLE "FormApproval" ADD CONSTRAINT "FormApproval_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "FormSubmission"("id") ON DELETE CASCADE;
ALTER TABLE "FormApproval" ADD CONSTRAINT "FormApproval_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "User"("id");

-- ─── Foreign Keys: FormSubmission (added here because Form is created above
-- ─── in this same migration; the column itself was added by 20260416070000) ─
ALTER TABLE "FormSubmission" ADD CONSTRAINT "FormSubmission_formId_fkey" FOREIGN KEY ("formId") REFERENCES "Form"("id") ON DELETE SET NULL;
