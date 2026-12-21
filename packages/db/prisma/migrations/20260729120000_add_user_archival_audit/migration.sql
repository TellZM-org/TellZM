-- CreateTable
CREATE TABLE "UserArchivalAudit" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorEmail" TEXT NOT NULL,
    "actorName" TEXT,
    "targetUserId" TEXT NOT NULL,
    "targetEmail" TEXT NOT NULL,
    "targetName" TEXT,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserArchivalAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserArchivalAudit_createdAt_idx" ON "UserArchivalAudit"("createdAt");
CREATE INDEX "UserArchivalAudit_targetUserId_createdAt_idx" ON "UserArchivalAudit"("targetUserId", "createdAt");
CREATE INDEX "UserArchivalAudit_actorUserId_createdAt_idx" ON "UserArchivalAudit"("actorUserId", "createdAt");
