-- AlterTable
ALTER TABLE "BaseField" ADD COLUMN     "isSystem" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "BaseTable" ADD COLUMN     "isSystemGtd" BOOLEAN NOT NULL DEFAULT false;
