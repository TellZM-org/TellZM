-- CreateTable
CREATE TABLE "RadarFilterPreset" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadarFilterPreset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RadarFilterPreset_workspaceId_idx" ON "RadarFilterPreset"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "RadarFilterPreset_workspaceId_name_key" ON "RadarFilterPreset"("workspaceId", "name");

-- AddForeignKey
ALTER TABLE "RadarFilterPreset" ADD CONSTRAINT "RadarFilterPreset_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadarFilterPreset" ADD CONSTRAINT "RadarFilterPreset_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
