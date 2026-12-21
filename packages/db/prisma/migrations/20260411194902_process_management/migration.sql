-- CreateEnum
CREATE TYPE "ProcessCadence" AS ENUM ('AD_HOC', 'DAILY', 'WEEKLY', 'MONTHLY', 'EVENT_TRIGGERED', 'FIXED_TURNAROUND');

-- CreateEnum
CREATE TYPE "ProcessOwnerField" AS ENUM ('TEAM', 'RESPONSIBLE');

-- CreateEnum
CREATE TYPE "ErrorReasonCategory" AS ENUM ('MISSING_STEP', 'UNCLEAR_GUIDANCE', 'WRONG_TEMPLATE', 'DEPENDENCY_FAILED', 'EXTERNAL_DELAY');

-- DropIndex
DROP INDEX "BaseRecord_values_gin";

-- AlterTable
ALTER TABLE "ChecklistItem" ADD COLUMN     "completedById" TEXT,
ADD COLUMN     "conditionalRule" JSONB,
ADD COLUMN     "flagCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "mandatory" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "processCompletedAt" TIMESTAMP(3),
ADD COLUMN     "processTemplateId" TEXT;

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "processGuidance" JSONB,
ADD COLUMN     "reopenedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ProcessTemplate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "cadence" "ProcessCadence" NOT NULL DEFAULT 'AD_HOC',
    "cadenceFreeText" TEXT,
    "ownerTeamId" TEXT NOT NULL,
    "responsibleUserId" TEXT NOT NULL,
    "slaHours" INTEGER NOT NULL DEFAULT 168,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProcessTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessOwnerHistory" (
    "id" TEXT NOT NULL,
    "processTemplateId" TEXT NOT NULL,
    "field" "ProcessOwnerField" NOT NULL,
    "oldTeamId" TEXT,
    "newTeamId" TEXT,
    "oldUserId" TEXT,
    "newUserId" TEXT,
    "changedById" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessOwnerHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistFeedbackFlag" (
    "id" TEXT NOT NULL,
    "checklistItemId" TEXT NOT NULL,
    "flaggedById" TEXT NOT NULL,
    "reason" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChecklistFeedbackFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessErrorLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "processTemplateId" TEXT,
    "taskId" TEXT NOT NULL,
    "reasonCategory" "ErrorReasonCategory" NOT NULL,
    "reasonNote" TEXT,
    "reportedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessErrorLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessChangelog" (
    "id" TEXT NOT NULL,
    "processTemplateId" TEXT NOT NULL,
    "versionFrom" INTEGER NOT NULL,
    "versionTo" INTEGER NOT NULL,
    "fieldsChanged" TEXT[],
    "diffSummary" TEXT NOT NULL,
    "changedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessChangelog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessMetricSnapshot" (
    "id" TEXT NOT NULL,
    "processTemplateId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "instancesCreated" INTEGER NOT NULL DEFAULT 0,
    "instancesCompleted" INTEGER NOT NULL DEFAULT 0,
    "errorsLogged" INTEGER NOT NULL DEFAULT 0,
    "reworkCount" INTEGER NOT NULL DEFAULT 0,
    "avgCycleTimeSec" INTEGER,
    "slaCompliancePct" DOUBLE PRECISION,

    CONSTRAINT "ProcessMetricSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProcessTemplate_projectId_key" ON "ProcessTemplate"("projectId");

-- CreateIndex
CREATE INDEX "ProcessTemplate_workspaceId_archivedAt_idx" ON "ProcessTemplate"("workspaceId", "archivedAt");

-- CreateIndex
CREATE INDEX "ProcessOwnerHistory_processTemplateId_changedAt_idx" ON "ProcessOwnerHistory"("processTemplateId", "changedAt");

-- CreateIndex
CREATE INDEX "ChecklistFeedbackFlag_checklistItemId_resolvedAt_idx" ON "ChecklistFeedbackFlag"("checklistItemId", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistFeedbackFlag_checklistItemId_flaggedById_key" ON "ChecklistFeedbackFlag"("checklistItemId", "flaggedById");

-- CreateIndex
CREATE INDEX "ProcessErrorLog_processTemplateId_createdAt_idx" ON "ProcessErrorLog"("processTemplateId", "createdAt");

-- CreateIndex
CREATE INDEX "ProcessErrorLog_workspaceId_createdAt_idx" ON "ProcessErrorLog"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ProcessChangelog_processTemplateId_createdAt_idx" ON "ProcessChangelog"("processTemplateId", "createdAt");

-- CreateIndex
CREATE INDEX "ProcessMetricSnapshot_processTemplateId_date_idx" ON "ProcessMetricSnapshot"("processTemplateId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessMetricSnapshot_processTemplateId_date_key" ON "ProcessMetricSnapshot"("processTemplateId", "date");

-- CreateIndex
CREATE INDEX "ChecklistItem_taskId_mandatory_idx" ON "ChecklistItem"("taskId", "mandatory");

-- CreateIndex
CREATE INDEX "Project_processTemplateId_idx" ON "Project"("processTemplateId");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_processTemplateId_fkey" FOREIGN KEY ("processTemplateId") REFERENCES "ProcessTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistItem" ADD CONSTRAINT "ChecklistItem_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessTemplate" ADD CONSTRAINT "ProcessTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessTemplate" ADD CONSTRAINT "ProcessTemplate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessTemplate" ADD CONSTRAINT "ProcessTemplate_ownerTeamId_fkey" FOREIGN KEY ("ownerTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessTemplate" ADD CONSTRAINT "ProcessTemplate_responsibleUserId_fkey" FOREIGN KEY ("responsibleUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessOwnerHistory" ADD CONSTRAINT "ProcessOwnerHistory_processTemplateId_fkey" FOREIGN KEY ("processTemplateId") REFERENCES "ProcessTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessOwnerHistory" ADD CONSTRAINT "ProcessOwnerHistory_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistFeedbackFlag" ADD CONSTRAINT "ChecklistFeedbackFlag_checklistItemId_fkey" FOREIGN KEY ("checklistItemId") REFERENCES "ChecklistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistFeedbackFlag" ADD CONSTRAINT "ChecklistFeedbackFlag_flaggedById_fkey" FOREIGN KEY ("flaggedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessErrorLog" ADD CONSTRAINT "ProcessErrorLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessErrorLog" ADD CONSTRAINT "ProcessErrorLog_processTemplateId_fkey" FOREIGN KEY ("processTemplateId") REFERENCES "ProcessTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessErrorLog" ADD CONSTRAINT "ProcessErrorLog_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessErrorLog" ADD CONSTRAINT "ProcessErrorLog_reportedById_fkey" FOREIGN KEY ("reportedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChangelog" ADD CONSTRAINT "ProcessChangelog_processTemplateId_fkey" FOREIGN KEY ("processTemplateId") REFERENCES "ProcessTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChangelog" ADD CONSTRAINT "ProcessChangelog_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessMetricSnapshot" ADD CONSTRAINT "ProcessMetricSnapshot_processTemplateId_fkey" FOREIGN KEY ("processTemplateId") REFERENCES "ProcessTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
