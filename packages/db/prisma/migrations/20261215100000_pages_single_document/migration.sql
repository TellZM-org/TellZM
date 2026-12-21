-- AlterTable
ALTER TABLE "Page" ADD COLUMN     "contentVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PageBlock" ADD COLUMN     "plainText" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "PageCollabState" ADD COLUMN     "epoch" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "projectedVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PageBlockLegacy" (
    "blockId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "row" JSONB NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageBlockLegacy_pkey" PRIMARY KEY ("blockId")
);

-- CreateIndex
CREATE INDEX "PageBlockLegacy_pageId_idx" ON "PageBlockLegacy"("pageId");

