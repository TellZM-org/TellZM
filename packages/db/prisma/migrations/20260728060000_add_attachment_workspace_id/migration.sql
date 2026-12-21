-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "workspaceId" TEXT;

-- CreateIndex
CREATE INDEX "Attachment_workspaceId_idx" ON "Attachment"("workspaceId");

