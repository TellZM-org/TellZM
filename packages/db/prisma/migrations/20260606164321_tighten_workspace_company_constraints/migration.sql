-- Re-tighten the constraints relaxed in 20260606145346_relax_workspace_companyid_constraints
-- now that every workspace.create() call site threads companyId. Promotes
-- the column to NOT NULL and replaces the global slug unique with the
-- composite @@unique([companyId, slug]) per Clarification Q1.

BEGIN;

-- Safety: no workspace should have null companyId at this point.
DO $$
DECLARE
  unassigned INT;
BEGIN
  SELECT COUNT(*) INTO unassigned FROM "Workspace" WHERE "companyId" IS NULL;
  IF unassigned > 0 THEN
    RAISE EXCEPTION 'Refusing to tighten: % workspaces still have NULL companyId', unassigned;
  END IF;
END $$;

ALTER TABLE "Workspace" ALTER COLUMN "companyId" SET NOT NULL;

-- Swap unique constraints: drop global slug unique, add composite.
DROP INDEX IF EXISTS "Workspace_slug_key";
CREATE UNIQUE INDEX "Workspace_companyId_slug_key" ON "Workspace"("companyId", slug);

COMMIT;
