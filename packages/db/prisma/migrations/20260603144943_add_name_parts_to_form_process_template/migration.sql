-- Adds a nullable JSON column to FormProcessTemplate for the structured
-- nameParts config. Backward compatible with templates that only set
-- the legacy `nameTemplate` string. See packages/shared-types/src/form-process.ts
-- → NameTemplateConfig for the shape.

ALTER TABLE "FormProcessTemplate" ADD COLUMN "nameParts" JSONB;
