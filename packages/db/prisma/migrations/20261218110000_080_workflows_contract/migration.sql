-- Migration B (contract), spec 080 research R19: apply only after the code is deployed
-- and `convert-workflow-rules-v2.ts --report` shows 0 rules at schemaVersion 1.

-- Hand-added (whole-branch review I5): refuse to contract while any rule is still at version 1. Once the old columns
-- are gone such a rule can never be converted and stays read-only, so stop here and run the conversion first.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "WorkflowRule" WHERE "schemaVersion" = 1) THEN
    RAISE EXCEPTION 'unconverted workflow rules: run convert-workflow-rules-v2 --report / --apply before migration B';
  END IF;
END $$;

-- DropForeignKey
ALTER TABLE "Workflow" DROP CONSTRAINT "Workflow_ownerId_fkey";

-- DropForeignKey
ALTER TABLE "WorkflowTriggerLog" DROP CONSTRAINT "WorkflowTriggerLog_taskId_fkey";

-- DropForeignKey
ALTER TABLE "WorkflowTriggerLog" DROP CONSTRAINT "WorkflowTriggerLog_runId_fkey";

-- Hand-added: a workflow the conversion did not reach gets its creator as owner
-- before the column becomes required.
UPDATE "Workflow" SET "ownerId" = "createdById" WHERE "ownerId" IS NULL;

-- AlterTable
ALTER TABLE "Workflow" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "WorkflowRule" DROP COLUMN "actions",
DROP COLUMN "conditionLogic",
ALTER COLUMN "schemaVersion" SET DEFAULT 2;

-- DropTable
DROP TABLE "WorkflowTriggerLog";

-- AddForeignKey
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

