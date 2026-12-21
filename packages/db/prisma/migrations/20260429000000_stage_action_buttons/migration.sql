-- Feature 054: Stage Action Buttons

-- AlterTable: add actions[] to template (default empty array)
ALTER TABLE "FormProcessTemplate" ADD COLUMN "actions" JSONB NOT NULL DEFAULT '[]';

-- AlterTable: add actionsSnapshot to instance (nullable; engine falls back
-- to live template.actions when null for pre-feature instances)
ALTER TABLE "FormProcessInstance" ADD COLUMN "actionsSnapshot" JSONB;
