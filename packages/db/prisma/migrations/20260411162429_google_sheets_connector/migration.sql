-- AlterEnum
ALTER TYPE "IntegrationProvider" ADD VALUE 'GOOGLE_SHEETS';

-- DropIndex
DROP INDEX "BaseRecord_values_gin";

-- AlterTable
ALTER TABLE "BaseField" ADD COLUMN     "isStale" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "BaseField_tableId_isStale_deletedAt_idx" ON "BaseField"("tableId", "isStale", "deletedAt");

-- Preserve GIN index on BaseRecord.values (feature 029)
CREATE INDEX IF NOT EXISTS "BaseRecord_values_gin" ON "BaseRecord" USING GIN ("values" jsonb_path_ops);
