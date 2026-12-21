-- CreateTable
CREATE TABLE "SpaceReaction" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reactionType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpaceReaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpaceVote" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpaceVote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpaceFollow" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpaceFollow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpacePin" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "pinnedById" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpacePin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpaceActivity" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetEntryId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpaceActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SpaceReaction_entryId_userId_reactionType_key" ON "SpaceReaction"("entryId", "userId", "reactionType");

-- CreateIndex
CREATE INDEX "SpaceReaction_entryId_idx" ON "SpaceReaction"("entryId");

-- CreateIndex
CREATE UNIQUE INDEX "SpaceVote_entryId_userId_key" ON "SpaceVote"("entryId", "userId");

-- CreateIndex
CREATE INDEX "SpaceVote_entryId_idx" ON "SpaceVote"("entryId");

-- CreateIndex
CREATE UNIQUE INDEX "SpaceFollow_entryId_userId_key" ON "SpaceFollow"("entryId", "userId");

-- CreateIndex
CREATE INDEX "SpaceFollow_entryId_idx" ON "SpaceFollow"("entryId");

-- CreateIndex
CREATE INDEX "SpaceFollow_userId_idx" ON "SpaceFollow"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SpacePin_spaceId_entryId_key" ON "SpacePin"("spaceId", "entryId");

-- CreateIndex
CREATE INDEX "SpacePin_spaceId_sortOrder_idx" ON "SpacePin"("spaceId", "sortOrder");

-- CreateIndex
CREATE INDEX "SpaceActivity_spaceId_createdAt_idx" ON "SpaceActivity"("spaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SpaceActivity_targetEntryId_idx" ON "SpaceActivity"("targetEntryId");

-- AddForeignKey
ALTER TABLE "SpaceReaction" ADD CONSTRAINT "SpaceReaction_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceReaction" ADD CONSTRAINT "SpaceReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceVote" ADD CONSTRAINT "SpaceVote_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceVote" ADD CONSTRAINT "SpaceVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceFollow" ADD CONSTRAINT "SpaceFollow_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceFollow" ADD CONSTRAINT "SpaceFollow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpacePin" ADD CONSTRAINT "SpacePin_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpacePin" ADD CONSTRAINT "SpacePin_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpacePin" ADD CONSTRAINT "SpacePin_pinnedById_fkey" FOREIGN KEY ("pinnedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceActivity" ADD CONSTRAINT "SpaceActivity_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceActivity" ADD CONSTRAINT "SpaceActivity_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpaceActivity" ADD CONSTRAINT "SpaceActivity_targetEntryId_fkey" FOREIGN KEY ("targetEntryId") REFERENCES "BaseRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;
