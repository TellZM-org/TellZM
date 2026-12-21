-- 058 US 13 T086 — anonymous access log for public share URLs.
CREATE TABLE "BaseViewShareAccess" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "referrer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BaseViewShareAccess_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BaseViewShareAccess_shareId_createdAt_idx"
    ON "BaseViewShareAccess"("shareId", "createdAt");

ALTER TABLE "BaseViewShareAccess"
    ADD CONSTRAINT "BaseViewShareAccess_shareId_fkey"
        FOREIGN KEY ("shareId") REFERENCES "BaseViewShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;
