-- CreateTable: SyncedBlockRef
CREATE TABLE "SyncedBlockRef" (
    "id" TEXT NOT NULL,
    "canonicalBlockId" TEXT NOT NULL,
    "hostPageId" TEXT NOT NULL,
    "hostBlockId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncedBlockRef_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageSubscription
CREATE TABLE "PageSubscription" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PageCollabState
CREATE TABLE "PageCollabState" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "state" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PageCollabState_pkey" PRIMARY KEY ("id")
);

-- AlterTable: PageComment — add Phase 2 columns
ALTER TABLE "PageComment" ADD COLUMN "textRange" JSONB;
ALTER TABLE "PageComment" ADD COLUMN "resolved" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PageComment" ADD COLUMN "resolvedById" TEXT;
ALTER TABLE "PageComment" ADD COLUMN "resolvedAt" TIMESTAMP(3);

-- CreateIndex: SyncedBlockRef
CREATE UNIQUE INDEX "SyncedBlockRef_hostBlockId_key" ON "SyncedBlockRef"("hostBlockId");
CREATE INDEX "SyncedBlockRef_canonicalBlockId_idx" ON "SyncedBlockRef"("canonicalBlockId");
CREATE INDEX "SyncedBlockRef_hostPageId_idx" ON "SyncedBlockRef"("hostPageId");

-- CreateIndex: PageSubscription
CREATE UNIQUE INDEX "PageSubscription_pageId_userId_key" ON "PageSubscription"("pageId", "userId");
CREATE INDEX "PageSubscription_pageId_idx" ON "PageSubscription"("pageId");
CREATE INDEX "PageSubscription_userId_idx" ON "PageSubscription"("userId");

-- CreateIndex: PageCollabState
CREATE UNIQUE INDEX "PageCollabState_pageId_key" ON "PageCollabState"("pageId");

-- AddForeignKey: SyncedBlockRef
ALTER TABLE "SyncedBlockRef" ADD CONSTRAINT "SyncedBlockRef_canonicalBlockId_fkey" FOREIGN KEY ("canonicalBlockId") REFERENCES "PageBlock"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SyncedBlockRef" ADD CONSTRAINT "SyncedBlockRef_hostPageId_fkey" FOREIGN KEY ("hostPageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SyncedBlockRef" ADD CONSTRAINT "SyncedBlockRef_hostBlockId_fkey" FOREIGN KEY ("hostBlockId") REFERENCES "PageBlock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: PageSubscription
ALTER TABLE "PageSubscription" ADD CONSTRAINT "PageSubscription_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PageSubscription" ADD CONSTRAINT "PageSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: PageCollabState
ALTER TABLE "PageCollabState" ADD CONSTRAINT "PageCollabState_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: PageComment.resolvedById
ALTER TABLE "PageComment" ADD CONSTRAINT "PageComment_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
