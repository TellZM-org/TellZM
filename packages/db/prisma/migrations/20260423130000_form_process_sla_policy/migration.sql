-- SLA policy override + SLA breach tracking. Both nullable so existing templates
-- and instances inherit defaults transparently.
ALTER TABLE "FormProcessTemplate" ADD COLUMN "slaPolicy" JSONB;
ALTER TABLE "FormProcessInstance" ADD COLUMN "slaBreachedAt" TIMESTAMP(3);

-- Index used by the at-risk dashboard widget: per-workspace, breached instances first.
CREATE INDEX "FormProcessInstance_workspaceId_slaBreachedAt_idx"
  ON "FormProcessInstance" ("workspaceId", "slaBreachedAt")
  WHERE "slaBreachedAt" IS NOT NULL;
