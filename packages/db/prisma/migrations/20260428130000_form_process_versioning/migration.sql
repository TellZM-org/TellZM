-- AlterTable
ALTER TABLE "FormProcessTemplate" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "FormProcessInstance" ADD COLUMN "templateVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "FormProcessInstance" ADD COLUMN "nodesSnapshot" JSONB;
ALTER TABLE "FormProcessInstance" ADD COLUMN "edgesSnapshot" JSONB;
