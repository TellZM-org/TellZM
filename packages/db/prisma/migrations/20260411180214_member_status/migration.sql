-- DropIndex
DROP INDEX "BaseRecord_values_gin";

-- AlterTable
ALTER TABLE "WorkspaceMember" ADD COLUMN     "deactivatedAt" TIMESTAMP(3),
ADD COLUMN     "invitedAt" TIMESTAMP(3),
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE INDEX "WorkspaceMember_workspaceId_isActive_idx" ON "WorkspaceMember"("workspaceId", "isActive");

-- Preserve GIN index on BaseRecord.values
CREATE INDEX IF NOT EXISTS "BaseRecord_values_gin" ON "BaseRecord" USING GIN ("values" jsonb_path_ops);
