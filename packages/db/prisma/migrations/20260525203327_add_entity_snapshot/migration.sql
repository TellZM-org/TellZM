-- CreateEnum
CREATE TYPE "EntityKind" AS ENUM ('PAGE', 'WHITEBOARD', 'DIAGRAM', 'WORKFLOW');

-- CreateEnum
CREATE TYPE "SnapshotSource" AS ENUM ('USER', 'MCP', 'SYSTEM');

-- CreateTable
CREATE TABLE "EntitySnapshot" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "entityType" "EntityKind" NOT NULL,
    "entityId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "source" "SnapshotSource" NOT NULL,
    "label" TEXT,
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "authorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EntitySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EntitySnapshot_entityType_entityId_createdAt_idx" ON "EntitySnapshot"("entityType", "entityId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "EntitySnapshot_workspaceId_createdAt_idx" ON "EntitySnapshot"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "EntitySnapshot_entityType_entityId_sequence_key" ON "EntitySnapshot"("entityType", "entityId", "sequence");

-- AddForeignKey
ALTER TABLE "EntitySnapshot" ADD CONSTRAINT "EntitySnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntitySnapshot" ADD CONSTRAINT "EntitySnapshot_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
