ALTER TABLE "Section" ADD COLUMN "description" TEXT;
ALTER TABLE "Section" ADD COLUMN "startDate" TIMESTAMP(3);
ALTER TABLE "Section" ADD COLUMN "dueDate" TIMESTAMP(3);
ALTER TABLE "Section" ADD COLUMN "assigneeId" TEXT;
ALTER TABLE "Section" ADD COLUMN "estimateMinutes" INTEGER;

ALTER TABLE "Section" ADD CONSTRAINT "Section_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Section_assigneeId_idx" ON "Section"("assigneeId");
