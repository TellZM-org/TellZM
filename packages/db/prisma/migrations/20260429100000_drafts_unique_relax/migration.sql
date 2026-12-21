-- Feature 054: allow multiple drafts per (workspace, template).
-- Each "Trigger instance" click mints a fresh draft; existing drafts are
-- resumable via My Activities.

-- Drop the unique-pair index (kept the workspaceId-only index).
DROP INDEX IF EXISTS "ProcessInstanceDraft_workspaceId_templateId_key";

-- Drop the standalone unique on templateId (this is the @unique attribute
-- Prisma generated separately; with the field-level @unique removed it must
-- come off too).
DROP INDEX IF EXISTS "ProcessInstanceDraft_templateId_key";

-- New non-unique index for the (workspace, template) listing.
CREATE INDEX "ProcessInstanceDraft_workspaceId_templateId_idx"
  ON "ProcessInstanceDraft"("workspaceId", "templateId");
