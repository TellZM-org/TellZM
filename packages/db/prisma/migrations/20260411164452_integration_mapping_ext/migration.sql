-- DropIndex
DROP INDEX "BaseRecord_values_gin";

-- AlterTable
ALTER TABLE "IntegrationMapping" ADD COLUMN     "config" JSONB,
ADD COLUMN     "lastSyncAt" TIMESTAMP(3),
ADD COLUMN     "lastSyncStatus" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'active',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "IntegrationSyncLog" ADD COLUMN     "details" JSONB,
ADD COLUMN     "mappingId" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'ok';

-- CreateIndex
CREATE INDEX "IntegrationMapping_integrationId_status_idx" ON "IntegrationMapping"("integrationId", "status");

-- CreateIndex
CREATE INDEX "IntegrationSyncLog_mappingId_startedAt_idx" ON "IntegrationSyncLog"("mappingId", "startedAt");

-- AddForeignKey
ALTER TABLE "IntegrationSyncLog" ADD CONSTRAINT "IntegrationSyncLog_mappingId_fkey" FOREIGN KEY ("mappingId") REFERENCES "IntegrationMapping"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Preserve GIN index on BaseRecord.values
CREATE INDEX IF NOT EXISTS "BaseRecord_values_gin" ON "BaseRecord" USING GIN ("values" jsonb_path_ops);
