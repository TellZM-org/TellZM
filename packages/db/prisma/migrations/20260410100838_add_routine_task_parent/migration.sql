-- AlterTable
ALTER TABLE "RoutineTask" ADD COLUMN     "parentId" TEXT;

-- CreateIndex
CREATE INDEX "RoutineTask_parentId_idx" ON "RoutineTask"("parentId");

-- AddForeignKey
ALTER TABLE "RoutineTask" ADD CONSTRAINT "RoutineTask_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "RoutineTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
