-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "subSectionId" TEXT;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_subSectionId_fkey" FOREIGN KEY ("subSectionId") REFERENCES "Section"("id") ON DELETE SET NULL ON UPDATE CASCADE;
