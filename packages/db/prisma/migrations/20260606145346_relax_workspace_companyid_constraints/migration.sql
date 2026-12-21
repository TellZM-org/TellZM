-- Phased rollout correction: the previous migration set Workspace.companyId
-- NOT NULL and swapped the global slug unique for a composite (companyId, slug).
-- This broke ~18 existing prisma.workspace.create() call sites that don't yet
-- provide a companyId. Phased rollout pattern: relax both constraints back
-- so application code can be updated piecewise; a future migration will
-- re-enforce NOT NULL + the composite unique once every caller passes
-- companyId.
--
-- The Company / CompanyMember tables and the backfilled companyId values
-- are kept — only the constraints are softened.

BEGIN;

-- Drop the composite unique + the FK constraint, restore the global slug unique.
DROP INDEX IF EXISTS "Workspace_companyId_slug_key";
ALTER TABLE "Workspace" DROP CONSTRAINT IF EXISTS "Workspace_companyId_fkey";
ALTER TABLE "Workspace" ALTER COLUMN "companyId" DROP NOT NULL;

-- Restore the global slug unique that the previous migration replaced.
-- Wrap in DO so we tolerate the slim chance it's already present.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'Workspace_slug_key'
  ) THEN
    CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"(slug);
  END IF;
END $$;

-- Re-add the FK (nullable) so the column still references Company.
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "Company"(id);

COMMIT;
