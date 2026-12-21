-- Per-content-type field-config overrides for space post types.
-- See packages/db/prisma/schema.prisma SpaceContentType model for shape.

ALTER TABLE "SpaceContentType"
  ADD COLUMN "fieldOverrides" JSONB NOT NULL DEFAULT '{}'::jsonb;
