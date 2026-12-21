-- Process Review Document (feature 052)
-- 1:1 with FormProcessInstance. Created on launch, updated on each transition,
-- frozen on terminal. See specs/052-process-review-page/data-model.md.

-- CreateTable
CREATE TABLE "ProcessReviewDocument" (
  "id"               TEXT          NOT NULL,
  "workspaceId"      TEXT          NOT NULL,
  "instanceId"       TEXT,
  "templateId"       TEXT          NOT NULL,
  "templateSnapshot" JSONB         NOT NULL,
  "currentState"     JSONB         NOT NULL,
  "status"           TEXT          NOT NULL DEFAULT 'active',
  "createdAt"        TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3)  NOT NULL,
  "frozenAt"         TIMESTAMP(3),

  CONSTRAINT "ProcessReviewDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (unique on instanceId — 1:1 with FormProcessInstance)
CREATE UNIQUE INDEX "ProcessReviewDocument_instanceId_key" ON "ProcessReviewDocument"("instanceId");

-- CreateIndex
CREATE INDEX "ProcessReviewDocument_workspaceId_status_idx" ON "ProcessReviewDocument"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "ProcessReviewDocument_templateId_idx" ON "ProcessReviewDocument"("templateId");

-- AddForeignKey
ALTER TABLE "ProcessReviewDocument"
  ADD CONSTRAINT "ProcessReviewDocument_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessReviewDocument"
  ADD CONSTRAINT "ProcessReviewDocument_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "FormProcessInstance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
