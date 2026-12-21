-- CreateIndex
CREATE INDEX "RoutineRunTask_routineTaskId_idx" ON "RoutineRunTask"("routineTaskId");

-- CreateIndex
CREATE INDEX "RoutineTaskDependency_dependsOnId_idx" ON "RoutineTaskDependency"("dependsOnId");

-- CreateIndex
CREATE INDEX "RoutineTaskDependency_taskId_idx" ON "RoutineTaskDependency"("taskId");
