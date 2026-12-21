-- Master Calendar (feature 055): add explicit Project.startDate/endDate.
-- Both nullable. Calendar service falls back to MIN/MAX(task.dueDate) when NULL.

ALTER TABLE "Project" ADD COLUMN "startDate" TIMESTAMP(3);
ALTER TABLE "Project" ADD COLUMN "endDate"   TIMESTAMP(3);
