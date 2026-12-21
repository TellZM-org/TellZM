-- L1: a Page may belong directly to a Space (nullable; SET NULL on space delete,
-- mirroring Page.projectId). Additive and non-destructive.
ALTER TABLE "Page" ADD COLUMN "spaceId" TEXT;
CREATE INDEX "Page_spaceId_idx" ON "Page"("spaceId");
ALTER TABLE "Page" ADD CONSTRAINT "Page_spaceId_fkey"
  FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE SET NULL ON UPDATE CASCADE;
