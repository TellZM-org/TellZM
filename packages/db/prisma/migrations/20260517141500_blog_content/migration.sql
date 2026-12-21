-- Feature 061: blog content (categories + posts) in the database.
-- Content was previously TypeScript-resident; this moves it to durable
-- storage so non-developers can edit copy via a CMS later and so the
-- existing seven posts persist independent of the build.

CREATE TABLE "BlogCategory" (
  "id"          TEXT PRIMARY KEY,
  "slug"        TEXT NOT NULL,
  "emoji"       TEXT NOT NULL,
  "accentClass" TEXT NOT NULL,
  "titleEn"     TEXT NOT NULL,
  "titleAr"     TEXT NOT NULL,
  "blurbEn"     TEXT NOT NULL,
  "blurbAr"     TEXT NOT NULL,
  "sortOrder"   INTEGER NOT NULL DEFAULT 0,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL
);

CREATE UNIQUE INDEX "BlogCategory_slug_key" ON "BlogCategory"("slug");

CREATE TABLE "BlogPost" (
  "id"             TEXT PRIMARY KEY,
  "slug"           TEXT NOT NULL,
  "categoryId"     TEXT NOT NULL,
  "titleEn"        TEXT NOT NULL,
  "titleAr"        TEXT NOT NULL,
  "excerptEn"      TEXT NOT NULL,
  "excerptAr"      TEXT NOT NULL,
  "heroEn"         TEXT NOT NULL,
  "heroAr"         TEXT NOT NULL,
  "author"         TEXT NOT NULL,
  "date"           TIMESTAMP(3) NOT NULL,
  "readingMinutes" INTEGER NOT NULL DEFAULT 5,
  "blocks"         JSONB NOT NULL,
  "isPublished"    BOOLEAN NOT NULL DEFAULT TRUE,
  "sortOrder"      INTEGER NOT NULL DEFAULT 0,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL
);

CREATE UNIQUE INDEX "BlogPost_categoryId_slug_key" ON "BlogPost"("categoryId", "slug");
CREATE INDEX "BlogPost_isPublished_date_idx" ON "BlogPost"("isPublished", "date");

ALTER TABLE "BlogPost"
  ADD CONSTRAINT "BlogPost_categoryId_fkey"
  FOREIGN KEY ("categoryId") REFERENCES "BlogCategory"("id") ON DELETE CASCADE;
