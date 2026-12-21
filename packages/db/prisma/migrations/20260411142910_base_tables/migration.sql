-- CreateTable
CREATE TABLE "BaseTable" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "icon" TEXT,
    "description" TEXT,
    "primaryFieldId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "BaseTable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BaseField" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "position" INTEGER NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "BaseField_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BaseRecord" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "values" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "BaseRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BaseView" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "privacy" TEXT NOT NULL DEFAULT 'private',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "BaseView_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BaseTable_workspaceId_deletedAt_idx" ON "BaseTable"("workspaceId", "deletedAt");

-- CreateIndex
CREATE INDEX "BaseTable_workspaceId_updatedAt_idx" ON "BaseTable"("workspaceId", "updatedAt");

-- CreateIndex
CREATE INDEX "BaseField_tableId_deletedAt_idx" ON "BaseField"("tableId", "deletedAt");

-- CreateIndex
CREATE INDEX "BaseField_tableId_position_idx" ON "BaseField"("tableId", "position");

-- CreateIndex
CREATE INDEX "BaseRecord_tableId_deletedAt_createdAt_idx" ON "BaseRecord"("tableId", "deletedAt", "createdAt");

-- CreateIndex
CREATE INDEX "BaseRecord_tableId_updatedAt_idx" ON "BaseRecord"("tableId", "updatedAt");

-- CreateIndex
CREATE INDEX "BaseView_workspaceId_sourceKind_sourceId_deletedAt_idx" ON "BaseView"("workspaceId", "sourceKind", "sourceId", "deletedAt");

-- CreateIndex
CREATE INDEX "BaseView_workspaceId_createdById_deletedAt_idx" ON "BaseView"("workspaceId", "createdById", "deletedAt");

-- AddForeignKey
ALTER TABLE "BaseTable" ADD CONSTRAINT "BaseTable_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaseTable" ADD CONSTRAINT "BaseTable_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaseField" ADD CONSTRAINT "BaseField_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BaseTable"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaseRecord" ADD CONSTRAINT "BaseRecord_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BaseTable"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaseRecord" ADD CONSTRAINT "BaseRecord_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaseView" ADD CONSTRAINT "BaseView_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BaseView" ADD CONSTRAINT "BaseView_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- GIN index on BaseRecord.values for JSONB filter operators (feature 029)
CREATE INDEX "BaseRecord_values_gin" ON "BaseRecord" USING GIN ("values" jsonb_path_ops);
