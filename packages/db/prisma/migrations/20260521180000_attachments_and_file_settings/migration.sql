-- Attachment table extension: optional comment link + storageKey, taskId
-- becomes nullable so attachments on a comment don't require a task FK.
ALTER TABLE "Attachment"
  ALTER COLUMN "taskId" DROP NOT NULL,
  ADD COLUMN "commentId" TEXT,
  ADD COLUMN "storageKey" TEXT;

ALTER TABLE "Attachment"
  ADD CONSTRAINT "Attachment_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE;

CREATE INDEX "Attachment_commentId_idx" ON "Attachment"("commentId");

-- WorkspaceFileSettings — per-workspace S3 config + upload policy.
CREATE TABLE "WorkspaceFileSettings" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "s3Endpoint" TEXT,
  "s3Region" TEXT NOT NULL DEFAULT 'us-east-1',
  "s3Bucket" TEXT NOT NULL,
  "s3AccessKeyId" TEXT NOT NULL,
  "s3SecretAccessKey" TEXT NOT NULL,
  "s3UsePathStyle" BOOLEAN NOT NULL DEFAULT false,
  "publicBaseUrl" TEXT,
  "maxFileSizeBytes" INTEGER NOT NULL DEFAULT 26214400,
  "allowedExtensions" TEXT[] DEFAULT ARRAY['pdf','doc','docx','xls','xlsx','csv','txt','md','png','jpg','jpeg','gif','webp']::TEXT[],
  "scannerUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkspaceFileSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkspaceFileSettings_workspaceId_key" ON "WorkspaceFileSettings"("workspaceId");

ALTER TABLE "WorkspaceFileSettings"
  ADD CONSTRAINT "WorkspaceFileSettings_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
