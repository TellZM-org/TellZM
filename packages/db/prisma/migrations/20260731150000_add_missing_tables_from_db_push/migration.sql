-- Capture nine tables that exist in every live database but were never
-- recorded in the migration history. They were created outside the migration
-- chain (db push or hand-applied), so a from-scratch build — CI, a fresh
-- checkout, a new environment — produced a schema without them and failed on
-- the first write. apps/api/src/__tests__/global-setup.ts has been papering
-- over exactly this for the ProcessChecklist* tables and BaseTableRule.
--
-- Every one of these already exists in UAT and prod, so this migration must be
-- marked as applied there with `prisma migrate resolve --applied` rather than
-- run. It is only meant to execute against a database built from scratch.
--
-- Scope is deliberately limited to the missing tables, their indexes and their
-- own foreign keys. The wider diff between the migration history and
-- schema.prisma (72 dropped / 88 added foreign keys, index renames) is a
-- separate, pre-existing divergence and is NOT addressed here.

-- CreateTable
CREATE TABLE "BaseTableRule" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "conditions" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "BaseTableRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessChecklistTemplate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "ProcessChecklistTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessChecklistItem" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "parentId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "assigneeId" TEXT,
    "durationHours" INTEGER,

    CONSTRAINT "ProcessChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessChecklistItemDep" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "dependsOnId" TEXT NOT NULL,

    CONSTRAINT "ProcessChecklistItemDep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessChecklistRun" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "startedById" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "sourceFormProcessInstanceId" TEXT,
    "sourceNodeRef" TEXT,

    CONSTRAINT "ProcessChecklistRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessChecklistRunItem" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'blocked',
    "assigneeId" TEXT,
    "dueAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "completedById" TEXT,
    "notifiedAt" TIMESTAMP(3),

    CONSTRAINT "ProcessChecklistRunItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationChannel" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunicationChannel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceNotificationRule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "notificationTypeKey" TEXT NOT NULL,
    "channels" TEXT[],
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceNotificationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationMessageTemplate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "typeKey" TEXT NOT NULL,
    "channelKey" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT,
    "templateId" TEXT,
    "variables" JSONB,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationMessageTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BaseTableRule_tableId_isActive_deletedAt_idx" ON "BaseTableRule"("tableId", "isActive", "deletedAt");

-- CreateIndex
CREATE INDEX "ProcessChecklistTemplate_workspaceId_archivedAt_idx" ON "ProcessChecklistTemplate"("workspaceId", "archivedAt");

-- CreateIndex
CREATE INDEX "ProcessChecklistItem_templateId_parentId_idx" ON "ProcessChecklistItem"("templateId", "parentId");

-- CreateIndex
CREATE INDEX "ProcessChecklistItem_templateId_position_idx" ON "ProcessChecklistItem"("templateId", "position");

-- CreateIndex
CREATE INDEX "ProcessChecklistItem_assigneeId_idx" ON "ProcessChecklistItem"("assigneeId");

-- CreateIndex
CREATE INDEX "ProcessChecklistItemDep_dependsOnId_idx" ON "ProcessChecklistItemDep"("dependsOnId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessChecklistItemDep_itemId_dependsOnId_key" ON "ProcessChecklistItemDep"("itemId", "dependsOnId");

-- CreateIndex
CREATE INDEX "ProcessChecklistRun_templateId_status_idx" ON "ProcessChecklistRun"("templateId", "status");

-- CreateIndex
CREATE INDEX "ProcessChecklistRun_workspaceId_status_idx" ON "ProcessChecklistRun"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "ProcessChecklistRun_sourceFormProcessInstanceId_idx" ON "ProcessChecklistRun"("sourceFormProcessInstanceId");

-- CreateIndex
CREATE INDEX "ProcessChecklistRunItem_runId_status_idx" ON "ProcessChecklistRunItem"("runId", "status");

-- CreateIndex
CREATE INDEX "ProcessChecklistRunItem_assigneeId_status_idx" ON "ProcessChecklistRunItem"("assigneeId", "status");

-- CreateIndex
CREATE INDEX "ProcessChecklistRunItem_dueAt_idx" ON "ProcessChecklistRunItem"("dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessChecklistRunItem_runId_itemId_key" ON "ProcessChecklistRunItem"("runId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationChannel_key_key" ON "CommunicationChannel"("key");

-- CreateIndex
CREATE INDEX "WorkspaceNotificationRule_workspaceId_idx" ON "WorkspaceNotificationRule"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceNotificationRule_workspaceId_notificationTypeKey_key" ON "WorkspaceNotificationRule"("workspaceId", "notificationTypeKey");

-- CreateIndex
CREATE INDEX "NotificationMessageTemplate_workspaceId_typeKey_idx" ON "NotificationMessageTemplate"("workspaceId", "typeKey");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationMessageTemplate_workspaceId_typeKey_channelKey_key" ON "NotificationMessageTemplate"("workspaceId", "typeKey", "channelKey");

-- AddForeignKey
ALTER TABLE "ProcessChecklistTemplate" ADD CONSTRAINT "ProcessChecklistTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistTemplate" ADD CONSTRAINT "ProcessChecklistTemplate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistItem" ADD CONSTRAINT "ProcessChecklistItem_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ProcessChecklistTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistItem" ADD CONSTRAINT "ProcessChecklistItem_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ProcessChecklistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistItem" ADD CONSTRAINT "ProcessChecklistItem_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistItemDep" ADD CONSTRAINT "ProcessChecklistItemDep_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ProcessChecklistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistItemDep" ADD CONSTRAINT "ProcessChecklistItemDep_dependsOnId_fkey" FOREIGN KEY ("dependsOnId") REFERENCES "ProcessChecklistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistRun" ADD CONSTRAINT "ProcessChecklistRun_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ProcessChecklistTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistRun" ADD CONSTRAINT "ProcessChecklistRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistRun" ADD CONSTRAINT "ProcessChecklistRun_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistRunItem" ADD CONSTRAINT "ProcessChecklistRunItem_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ProcessChecklistRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistRunItem" ADD CONSTRAINT "ProcessChecklistRunItem_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ProcessChecklistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistRunItem" ADD CONSTRAINT "ProcessChecklistRunItem_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessChecklistRunItem" ADD CONSTRAINT "ProcessChecklistRunItem_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceNotificationRule" ADD CONSTRAINT "WorkspaceNotificationRule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationMessageTemplate" ADD CONSTRAINT "NotificationMessageTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
