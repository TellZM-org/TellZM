-- CreateEnum
CREATE TYPE "RoutineTaskType" AS ENUM ('DATA_COLLECTION', 'CALCULATION', 'CONFIRMATION', 'VALIDATION', 'REVIEW', 'APPROVAL');

-- AlterTable
ALTER TABLE "RoutineRunTask" ADD COLUMN     "completionData" JSONB,
ADD COLUMN     "completionStatus" TEXT;

-- AlterTable
ALTER TABLE "RoutineTask" ADD COLUMN     "config" JSONB,
ADD COLUMN     "taskType" "RoutineTaskType" NOT NULL DEFAULT 'CONFIRMATION';

-- CreateTable
CREATE TABLE "RoutineTaskDependency" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "dependsOnId" TEXT NOT NULL,

    CONSTRAINT "RoutineTaskDependency_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RoutineTaskDependency_taskId_dependsOnId_key" ON "RoutineTaskDependency"("taskId", "dependsOnId");

-- AddForeignKey
ALTER TABLE "RoutineTaskDependency" ADD CONSTRAINT "RoutineTaskDependency_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "RoutineTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoutineTaskDependency" ADD CONSTRAINT "RoutineTaskDependency_dependsOnId_fkey" FOREIGN KEY ("dependsOnId") REFERENCES "RoutineTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
