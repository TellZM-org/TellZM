-- CreateTable: PageTemplateCategory
CREATE TABLE "PageTemplateCategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "slug" TEXT NOT NULL,
    "icon" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "parentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PageTemplateCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageTemplate
CREATE TABLE "PageTemplate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "sourcePageId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "coverImageUrl" TEXT,
    "categoryId" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "visibility" TEXT NOT NULL DEFAULT 'workspace',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "installCount" INTEGER NOT NULL DEFAULT 0,
    "tags" TEXT[],
    "authorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "PageTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageTemplateVersion
CREATE TABLE "PageTemplateVersion" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "blocks" JSONB NOT NULL,
    "variables" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "conditions" JSONB NOT NULL,
    "changelog" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PageTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable: TemplateInstance
CREATE TABLE "TemplateInstance" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "variableValues" JSONB NOT NULL,
    "upgradeStatus" TEXT NOT NULL DEFAULT 'current',
    "dismissedVersion" INTEGER,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TemplateInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageSchedule
CREATE TABLE "PageSchedule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "versionId" TEXT,
    "name" TEXT NOT NULL,
    "cronExpression" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "variableExpressions" JSONB NOT NULL,
    "targetParentPageId" TEXT,
    "targetProjectId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PageSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageAutomation
CREATE TABLE "PageAutomation" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "triggerType" TEXT NOT NULL,
    "triggerConfig" JSONB NOT NULL DEFAULT '{}',
    "actions" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PageAutomation_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageAutomationLog
CREATE TABLE "PageAutomationLog" (
    "id" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "triggerEvent" JSONB NOT NULL,
    "results" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PageAutomationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable: FormSubmission
CREATE TABLE "FormSubmission" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "blockId" TEXT NOT NULL,
    "submitterId" TEXT NOT NULL,
    "values" JSONB NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "resultRecordId" TEXT,
    "resultPageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FormSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PageTemplateCategory_slug_key" ON "PageTemplateCategory"("slug");
CREATE UNIQUE INDEX "PageTemplateVersion_templateId_version_key" ON "PageTemplateVersion"("templateId", "version");
CREATE UNIQUE INDEX "TemplateInstance_pageId_key" ON "TemplateInstance"("pageId");
CREATE UNIQUE INDEX "TemplateInstance_idempotencyKey_key" ON "TemplateInstance"("idempotencyKey");

CREATE INDEX "PageTemplate_workspaceId_status_idx" ON "PageTemplate"("workspaceId", "status");
CREATE INDEX "PageTemplate_categoryId_idx" ON "PageTemplate"("categoryId");
CREATE INDEX "PageTemplate_visibility_status_idx" ON "PageTemplate"("visibility", "status");
CREATE INDEX "PageTemplate_locale_idx" ON "PageTemplate"("locale");
CREATE INDEX "TemplateInstance_templateId_idx" ON "TemplateInstance"("templateId");
CREATE INDEX "PageSchedule_workspaceId_isActive_idx" ON "PageSchedule"("workspaceId", "isActive");
CREATE INDEX "PageSchedule_nextRunAt_idx" ON "PageSchedule"("nextRunAt");
CREATE INDEX "PageAutomation_pageId_triggerType_idx" ON "PageAutomation"("pageId", "triggerType");
CREATE INDEX "PageAutomation_isActive_idx" ON "PageAutomation"("isActive");
CREATE INDEX "PageAutomationLog_automationId_executedAt_idx" ON "PageAutomationLog"("automationId", "executedAt");
CREATE INDEX "FormSubmission_pageId_blockId_createdAt_idx" ON "FormSubmission"("pageId", "blockId", "createdAt");
CREATE INDEX "FormSubmission_submitterId_idx" ON "FormSubmission"("submitterId");

-- AddForeignKey
ALTER TABLE "PageTemplateCategory" ADD CONSTRAINT "PageTemplateCategory_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "PageTemplateCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PageTemplate" ADD CONSTRAINT "PageTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PageTemplate" ADD CONSTRAINT "PageTemplate_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "Page"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PageTemplate" ADD CONSTRAINT "PageTemplate_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "PageTemplateCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PageTemplate" ADD CONSTRAINT "PageTemplate_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PageTemplateVersion" ADD CONSTRAINT "PageTemplateVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "PageTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TemplateInstance" ADD CONSTRAINT "TemplateInstance_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TemplateInstance" ADD CONSTRAINT "TemplateInstance_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "PageTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TemplateInstance" ADD CONSTRAINT "TemplateInstance_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "PageTemplateVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PageSchedule" ADD CONSTRAINT "PageSchedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PageSchedule" ADD CONSTRAINT "PageSchedule_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "PageTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PageSchedule" ADD CONSTRAINT "PageSchedule_targetParentPageId_fkey" FOREIGN KEY ("targetParentPageId") REFERENCES "Page"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PageSchedule" ADD CONSTRAINT "PageSchedule_targetProjectId_fkey" FOREIGN KEY ("targetProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PageSchedule" ADD CONSTRAINT "PageSchedule_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PageAutomation" ADD CONSTRAINT "PageAutomation_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PageAutomation" ADD CONSTRAINT "PageAutomation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PageAutomationLog" ADD CONSTRAINT "PageAutomationLog_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "PageAutomation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FormSubmission" ADD CONSTRAINT "FormSubmission_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FormSubmission" ADD CONSTRAINT "FormSubmission_submitterId_fkey" FOREIGN KEY ("submitterId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
