-- AlterEnum
ALTER TYPE "RoutineRunStatus" ADD VALUE 'NOT_DONE';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "spaceId" TEXT;

-- AlterTable
ALTER TABLE "Routine" ADD COLUMN     "runHour" INTEGER,
ADD COLUMN     "runMinute" INTEGER;

-- CreateIndex
CREATE INDEX "Project_spaceId_idx" ON "Project"("spaceId");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE SET NULL ON UPDATE CASCADE;

