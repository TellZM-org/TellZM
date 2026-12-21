-- Feature 061: master-class long-form guides. Adds an isMasterClass flag
-- so the blog home + post page can render flagship guides with a dedicated
-- layout (sticky TOC, link-card blocks, larger hero).

ALTER TABLE "BlogPost"
  ADD COLUMN "isMasterClass" BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX "BlogPost_isMasterClass_idx" ON "BlogPost"("isMasterClass");
