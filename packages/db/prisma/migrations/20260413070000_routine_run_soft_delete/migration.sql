ALTER TABLE "RoutineRun" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "RoutineRun" ADD COLUMN "deletedById" TEXT;
CREATE INDEX "RoutineRun_deletedAt_idx" ON "RoutineRun"("deletedAt");
ALTER TABLE "RoutineRun" ADD CONSTRAINT "RoutineRun_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
