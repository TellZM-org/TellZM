-- AlterTable
ALTER TABLE "ReportSnapshot" ADD COLUMN     "frequency" TEXT,
ADD COLUMN     "runAsUserId" TEXT,
ADD COLUMN     "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'UTC',
ALTER COLUMN "widgetValues" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "ReportSchedule" ADD COLUMN     "missNoticeAt" TIMESTAMP(3),
ADD COLUMN     "missedInRow" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pausedReason" TEXT,
ADD COLUMN     "runAsUserId" TEXT;

-- CreateTable
CREATE TABLE "ReportSnapshotTile" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "widgetId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "widgetType" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "gridX" INTEGER NOT NULL,
    "gridY" INTEGER NOT NULL,
    "gridW" INTEGER NOT NULL,
    "gridH" INTEGER NOT NULL,
    "settingsKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "value" DOUBLE PRECISION,
    "data" JSONB,
    "scopeId" TEXT,

    CONSTRAINT "ReportSnapshotTile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportSnapshotScope" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "projectIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportSnapshotScope_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReportSnapshotTile_widgetId_snapshotId_idx" ON "ReportSnapshotTile"("widgetId", "snapshotId");

-- CreateIndex
CREATE INDEX "ReportSnapshotTile_scopeId_idx" ON "ReportSnapshotTile"("scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "ReportSnapshotTile_snapshotId_widgetId_key" ON "ReportSnapshotTile"("snapshotId", "widgetId");

-- CreateIndex
CREATE UNIQUE INDEX "ReportSnapshotScope_workspaceId_scopeKey_key" ON "ReportSnapshotScope"("workspaceId", "scopeKey");

-- CreateIndex
CREATE INDEX "ReportSnapshot_snapshotDate_idx" ON "ReportSnapshot"("snapshotDate");

-- AddForeignKey
ALTER TABLE "ReportSnapshot" ADD CONSTRAINT "ReportSnapshot_runAsUserId_fkey" FOREIGN KEY ("runAsUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportSnapshotTile" ADD CONSTRAINT "ReportSnapshotTile_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "ReportSnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportSnapshotTile" ADD CONSTRAINT "ReportSnapshotTile_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "ReportSnapshotScope"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportSnapshotScope" ADD CONSTRAINT "ReportSnapshotScope_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportSchedule" ADD CONSTRAINT "ReportSchedule_runAsUserId_fkey" FOREIGN KEY ("runAsUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

