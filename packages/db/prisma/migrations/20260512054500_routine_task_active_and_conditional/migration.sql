-- Add per-step active flag + conditional-trigger rule for routines.
-- See packages/db/prisma/schema.prisma RoutineTask model for shape.

ALTER TABLE "RoutineTask"
  ADD COLUMN "isActive"     BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "requiredWhen" JSONB;

-- Existing rows already default to active. No backfill needed for requiredWhen
-- (null = unconditional, the existing behaviour).
