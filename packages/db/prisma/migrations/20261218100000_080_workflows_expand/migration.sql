-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "RunStatus" ADD VALUE 'PARTIAL';
ALTER TYPE "RunStatus" ADD VALUE 'NOT_MATCHED';
ALTER TYPE "RunStatus" ADD VALUE 'WAITING';
ALTER TYPE "RunStatus" ADD VALUE 'CANCELLED';
ALTER TYPE "RunStatus" ADD VALUE 'PAUSED_PLAN';

-- AlterTable
ALTER TABLE "Workflow" ADD COLUMN     "lastEditedAt" TIMESTAMP(3),
ADD COLUMN     "lastEditedById" TEXT,
ADD COLUMN     "ownerId" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "WorkflowRule" ADD COLUMN     "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "layout" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "nextRunAt" TIMESTAMP(3),
ADD COLUMN     "pausedReason" TEXT,
ADD COLUMN     "runOnWorkflowChanges" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "schemaVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "steps" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "triggerType" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN     "actorId" TEXT,
ADD COLUMN     "causedByWorkflowId" TEXT,
ADD COLUMN     "conditionResults" JSONB,
ADD COLUMN     "definitionHash" TEXT,
ADD COLUMN     "eventId" TEXT,
ADD COLUMN     "eventType" TEXT,
ADD COLUMN     "itemId" TEXT,
ADD COLUMN     "itemKind" TEXT,
ADD COLUMN     "resumeAt" TIMESTAMP(3),
ADD COLUMN     "stepPointer" TEXT,
ADD COLUMN     "steps" JSONB;

-- AlterTable
ALTER TABLE "ActivityLog" ADD COLUMN     "workflowId" TEXT;

-- CreateTable
CREATE TABLE "WorkflowApproval" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "elevatedSteps" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "reason" TEXT,

    CONSTRAINT "WorkflowApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowUsage" (
    "companyId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "runs" INTEGER NOT NULL DEFAULT 0,
    "notified80At" TIMESTAMP(3),
    "notified100At" TIMESTAMP(3),

    CONSTRAINT "WorkflowUsage_pkey" PRIMARY KEY ("companyId","period")
);

-- CreateTable
CREATE TABLE "WorkflowTimedFire" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "firedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowTimedFire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowStepEffect" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "itemKind" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowStepEffect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowRoundRobin" (
    "ruleId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "lastUserId" TEXT,

    CONSTRAINT "WorkflowRoundRobin_pkey" PRIMARY KEY ("ruleId","stepId")
);

-- CreateTable
CREATE TABLE "WorkflowNotice" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskWatcher" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskWatcher_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkflowApproval_workflowId_status_idx" ON "WorkflowApproval"("workflowId", "status");

-- CreateIndex
CREATE INDEX "WorkflowApproval_status_requestedAt_idx" ON "WorkflowApproval"("status", "requestedAt");

-- CreateIndex
CREATE INDEX "WorkflowTimedFire_firedAt_idx" ON "WorkflowTimedFire"("firedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowTimedFire_ruleId_taskId_dueDate_kind_key" ON "WorkflowTimedFire"("ruleId", "taskId", "dueDate", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowStepEffect_runId_stepId_key" ON "WorkflowStepEffect"("runId", "stepId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowNotice_ruleId_kind_bucket_key" ON "WorkflowNotice"("ruleId", "kind", "bucket");

-- CreateIndex
CREATE INDEX "TaskWatcher_userId_idx" ON "TaskWatcher"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskWatcher_taskId_userId_key" ON "TaskWatcher"("taskId", "userId");

-- CreateIndex
CREATE INDEX "Workflow_workspaceId_isActive_idx" ON "Workflow"("workspaceId", "isActive");

-- CreateIndex
CREATE INDEX "Workflow_ownerId_idx" ON "Workflow"("ownerId");

-- CreateIndex
CREATE INDEX "WorkflowRule_workflowId_sortOrder_idx" ON "WorkflowRule"("workflowId", "sortOrder");

-- CreateIndex
CREATE INDEX "WorkflowRule_triggerType_isActive_idx" ON "WorkflowRule"("triggerType", "isActive");

-- CreateIndex
CREATE INDEX "WorkflowRule_nextRunAt_idx" ON "WorkflowRule"("nextRunAt");

-- CreateIndex
CREATE INDEX "WorkflowRun_workflowId_startedAt_idx" ON "WorkflowRun"("workflowId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "WorkflowRun_ruleId_startedAt_idx" ON "WorkflowRun"("ruleId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "WorkflowRun_status_startedAt_idx" ON "WorkflowRun"("status", "startedAt");

-- CreateIndex
CREATE INDEX "WorkflowRun_status_resumeAt_idx" ON "WorkflowRun"("status", "resumeAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowRun_ruleId_eventId_key" ON "WorkflowRun"("ruleId", "eventId");

-- AddForeignKey
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_lastEditedById_fkey" FOREIGN KEY ("lastEditedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
-- Hand-added (brief 01 conflict 3): runs pointing at a rule that no longer exists
-- lose the pointer before the new constraint (prod and UAT: 0 runs on 2026-12-17).
UPDATE "WorkflowRun" r SET "ruleId" = NULL WHERE r."ruleId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "WorkflowRule" w WHERE w."id" = r."ruleId");

ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "WorkflowRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowApproval" ADD CONSTRAINT "WorkflowApproval_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowUsage" ADD CONSTRAINT "WorkflowUsage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowTimedFire" ADD CONSTRAINT "WorkflowTimedFire_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "WorkflowRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowTimedFire" ADD CONSTRAINT "WorkflowTimedFire_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowStepEffect" ADD CONSTRAINT "WorkflowStepEffect_runId_fkey" FOREIGN KEY ("runId") REFERENCES "WorkflowRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRoundRobin" ADD CONSTRAINT "WorkflowRoundRobin_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "WorkflowRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowNotice" ADD CONSTRAINT "WorkflowNotice_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "WorkflowRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskWatcher" ADD CONSTRAINT "TaskWatcher_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskWatcher" ADD CONSTRAINT "TaskWatcher_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-added (data-model WorkflowApproval): at most one PENDING approval per workflow.
-- Prisma cannot express a partial unique index.
CREATE UNIQUE INDEX "WorkflowApproval_one_pending_per_workflow" ON "WorkflowApproval"("workflowId") WHERE "status" = 'PENDING';

-- Hand-added (whole-branch review I1): between this migration and B the column still exists as JSONB NOT NULL, but
-- the code no longer knows it, so a rule insert (save, duplicate, recipe, workspace duplication) would fail on the
-- not-null constraint until B drops the column. A default bridges the window; B drops the column.
ALTER TABLE "WorkflowRule" ALTER COLUMN "actions" SET DEFAULT '[]'::jsonb;
