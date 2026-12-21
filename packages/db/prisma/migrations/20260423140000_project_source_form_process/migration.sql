-- Cross-type chaining (feature 051 §5b): when a FormProcessTemplate terminal
-- node fires clone_project_process, the spawned Project carries this back-link.
ALTER TABLE "Project" ADD COLUMN "sourceFormProcessInstanceId" TEXT;
ALTER TABLE "Project" ADD CONSTRAINT "Project_sourceFormProcessInstanceId_fkey"
  FOREIGN KEY ("sourceFormProcessInstanceId") REFERENCES "FormProcessInstance"("id") ON DELETE SET NULL;
CREATE INDEX "Project_sourceFormProcessInstanceId_idx" ON "Project" ("sourceFormProcessInstanceId");
