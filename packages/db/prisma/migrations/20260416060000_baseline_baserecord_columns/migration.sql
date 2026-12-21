-- Baseline patch: adds the three sourceType/sourceEntityId/sourceEntityName
-- columns to BaseRecord that exist in prod but were never written to a
-- migration. Same root cause as the missing tables in
-- 20260423000000_baseline_remaining_tables — added via `prisma db push` and
-- never committed.
--
-- See docs/superpowers/missing-baseline-audit.md.
--
-- Required by the backfill UPDATE in 20260423150000_form_process_search_assigned
-- which reads mr."sourceEntityName" (mr alias for BaseRecord). Without these
-- columns, the form-process-search-assigned migration fails on a fresh DB
-- with `column mr.sourceEntityName does not exist`.
--
-- Timestamp 20260416060000 sits after 20260416050000_pages_publishing (the
-- last existing on-disk migration before our baselines) and before
-- 20260423000000_baseline_remaining_tables, ensuring BaseRecord columns
-- exist before any later code touches them.

ALTER TABLE "BaseRecord"
  ADD COLUMN "sourceType" TEXT,
  ADD COLUMN "sourceEntityId" TEXT,
  ADD COLUMN "sourceEntityName" TEXT;

CREATE INDEX "BaseRecord_sourceType_sourceEntityId_idx" ON "BaseRecord"("sourceType", "sourceEntityId");
