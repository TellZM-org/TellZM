-- Baseline patch: adds the seven columns added to FormSubmission via prisma
-- db push but never written to a migration. Same root cause class as the
-- BaseRecord patch and the missing-table baselines. See
-- docs/superpowers/missing-baseline-audit.md.
--
-- Required by:
--   * 20260423000000_baseline_remaining_tables — FormApproval.submissionId
--     references FormSubmission. Adding formId here also lets that table
--     join with the new Form table.
--   * Application code (form.service.ts, MCP tools) — depends on status,
--     formId, source*, language columns.
--
-- Also relaxes pageId/blockId NOT NULL constraints to match prod: a
-- FormSubmission can come from a Form (formId set) instead of a Page block.
--
-- Timestamp 20260416070000 sits after 20260416060000_baseline_baserecord_columns
-- and before the form-process baselines.

ALTER TABLE "FormSubmission"
  ADD COLUMN "formId" TEXT,
  ADD COLUMN "language" TEXT,
  ADD COLUMN "sourceEntityId" TEXT,
  ADD COLUMN "sourceEntityName" TEXT,
  ADD COLUMN "sourceType" TEXT,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  ALTER COLUMN "pageId" DROP NOT NULL,
  ALTER COLUMN "blockId" DROP NOT NULL;

CREATE INDEX "FormSubmission_formId_createdAt_idx" ON "FormSubmission"("formId", "createdAt");
CREATE INDEX "FormSubmission_formId_status_idx" ON "FormSubmission"("formId", "status");

-- FK to Form is added in 20260423000000_baseline_remaining_tables (after Form
-- table is created). Adding it here too would require Form to exist already,
-- which it doesn't yet at this timestamp.
