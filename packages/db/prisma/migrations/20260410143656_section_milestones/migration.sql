-- AlterTable
ALTER TABLE "Section" ADD COLUMN     "isMilestone" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "parentSectionId" TEXT;

-- CreateIndex
CREATE INDEX "Section_projectId_parentSectionId_idx" ON "Section"("projectId", "parentSectionId");

-- AddForeignKey
ALTER TABLE "Section" ADD CONSTRAINT "Section_parentSectionId_fkey" FOREIGN KEY ("parentSectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;
