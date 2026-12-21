-- CreateEnum
CREATE TYPE "InclusionMode" AS ENUM ('ALWAYS', 'OPTIONAL', 'DYNAMIC');

-- CreateEnum
CREATE TYPE "ComponentOutput" AS ENUM ('PROJECT', 'SECTION', 'TASK_GROUP');

-- CreateEnum
CREATE TYPE "ProjectLinkType" AS ENUM ('TEMPLATE_COMPONENT', 'MANUAL', 'DEPENDENCY');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "isSystemAdmin" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "SystemSettings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "SystemSettings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "TemplateComponent" (
    "id" TEXT NOT NULL,
    "parentTemplateId" TEXT NOT NULL,
    "childTemplateId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "inclusionMode" "InclusionMode" NOT NULL DEFAULT 'ALWAYS',
    "outputMode" "ComponentOutput" NOT NULL DEFAULT 'PROJECT',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isExpanded" BOOLEAN NOT NULL DEFAULT true,
    "variableBindings" JSONB NOT NULL,
    "config" JSONB,
    "dynamicOptions" JSONB,
    "minSelections" INTEGER NOT NULL DEFAULT 0,
    "maxSelections" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "TemplateComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectLink" (
    "id" TEXT NOT NULL,
    "parentProjectId" TEXT NOT NULL,
    "childProjectId" TEXT NOT NULL,
    "linkType" "ProjectLinkType" NOT NULL,
    "componentKey" TEXT,
    "templateInstanceId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TemplateComponent_parentTemplateId_key_key" ON "TemplateComponent"("parentTemplateId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectLink_parentProjectId_childProjectId_key" ON "ProjectLink"("parentProjectId", "childProjectId");

-- AddForeignKey
ALTER TABLE "TemplateComponent" ADD CONSTRAINT "TemplateComponent_parentTemplateId_fkey" FOREIGN KEY ("parentTemplateId") REFERENCES "Template"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateComponent" ADD CONSTRAINT "TemplateComponent_childTemplateId_fkey" FOREIGN KEY ("childTemplateId") REFERENCES "Template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectLink" ADD CONSTRAINT "ProjectLink_parentProjectId_fkey" FOREIGN KEY ("parentProjectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectLink" ADD CONSTRAINT "ProjectLink_childProjectId_fkey" FOREIGN KEY ("childProjectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
