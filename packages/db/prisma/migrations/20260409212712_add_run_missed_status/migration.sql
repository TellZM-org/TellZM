-- AlterEnum
ALTER TYPE "RoutineRunStatus" ADD VALUE 'MISSED';

-- AlterTable
ALTER TABLE "RoutineRun" ADD COLUMN     "dueBy" TIMESTAMP(3),
ADD COLUMN     "missedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "RoutineRun_status_idx" ON "RoutineRun"("status");
