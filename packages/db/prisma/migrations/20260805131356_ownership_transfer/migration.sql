-- CreateTable
CREATE TABLE "OwnershipTransfer" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "rootType" TEXT NOT NULL,
    "rootId" TEXT NOT NULL,
    "sourceOwnerId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "performedById" TEXT NOT NULL,
    "movedCount" INTEGER NOT NULL,
    "leftBehindCount" INTEGER NOT NULL,
    "movedItems" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OwnershipTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OwnershipTransfer_workspaceId_createdAt_idx" ON "OwnershipTransfer"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "OwnershipTransfer_rootType_rootId_idx" ON "OwnershipTransfer"("rootType", "rootId");

-- CreateIndex
CREATE INDEX "OwnershipTransfer_sourceOwnerId_createdAt_idx" ON "OwnershipTransfer"("sourceOwnerId", "createdAt");

-- CreateIndex
CREATE INDEX "OwnershipTransfer_recipientId_createdAt_idx" ON "OwnershipTransfer"("recipientId", "createdAt");

-- AddForeignKey
ALTER TABLE "OwnershipTransfer" ADD CONSTRAINT "OwnershipTransfer_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnershipTransfer" ADD CONSTRAINT "OwnershipTransfer_sourceOwnerId_fkey" FOREIGN KEY ("sourceOwnerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnershipTransfer" ADD CONSTRAINT "OwnershipTransfer_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnershipTransfer" ADD CONSTRAINT "OwnershipTransfer_performedById_fkey" FOREIGN KEY ("performedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

