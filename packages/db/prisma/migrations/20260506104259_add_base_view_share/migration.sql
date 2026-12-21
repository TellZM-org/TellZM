-- 058 US 13 — public read-only share for a BaseView. One row per view.
-- Token is treated as a public identifier (32 bytes url-safe random).

CREATE TABLE "BaseViewShare" (
    "id" TEXT NOT NULL,
    "viewId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "expiresAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "BaseViewShare_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BaseViewShare_viewId_key" ON "BaseViewShare"("viewId");
CREATE UNIQUE INDEX "BaseViewShare_token_key" ON "BaseViewShare"("token");
CREATE INDEX "BaseViewShare_viewId_idx" ON "BaseViewShare"("viewId");
CREATE INDEX "BaseViewShare_token_idx" ON "BaseViewShare"("token");

ALTER TABLE "BaseViewShare"
    ADD CONSTRAINT "BaseViewShare_viewId_fkey"
        FOREIGN KEY ("viewId") REFERENCES "BaseView"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "BaseViewShare_createdById_fkey"
        FOREIGN KEY ("createdById") REFERENCES "User"("id") ON UPDATE CASCADE;
