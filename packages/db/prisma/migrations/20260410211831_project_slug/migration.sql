-- Project.slug: globally-unique URL slug derived from the project name.
-- Three-step migration:
--   1. Add the column as nullable so existing rows are valid.
--   2. Backfill every existing row with a slugified + de-duplicated slug.
--   3. Enforce NOT NULL and UNIQUE.

-- 1. Add nullable column
ALTER TABLE "Project" ADD COLUMN "slug" TEXT;

-- 2. Backfill
--
--  lower-case the name, strip anything that isn't alphanumeric/space/-,
--  collapse whitespace to single dashes, trim leading/trailing dashes,
--  truncate to 60 chars.
--
--  Then, for any duplicates, suffix with "-<rownum>" so the final set is unique.
WITH base AS (
  SELECT
    id,
    "createdAt",
    substring(
      trim(
        both '-' from
          regexp_replace(
            regexp_replace(lower("name"), '[^a-z0-9\s-]', '', 'g'),
            '\s+', '-', 'g'
          )
      )
      from 1 for 60
    ) AS raw_slug
  FROM "Project"
),
numbered AS (
  SELECT
    id,
    CASE
      WHEN raw_slug IS NULL OR raw_slug = '' THEN 'project'
      ELSE raw_slug
    END AS raw_slug,
    ROW_NUMBER() OVER (
      PARTITION BY (CASE WHEN raw_slug IS NULL OR raw_slug = '' THEN 'project' ELSE raw_slug END)
      ORDER BY "createdAt"
    ) AS rn
  FROM base
)
UPDATE "Project" p
SET "slug" = CASE
  WHEN n.rn = 1 THEN n.raw_slug
  ELSE n.raw_slug || '-' || (n.rn - 1)::text
END
FROM numbered n
WHERE p.id = n.id;

-- 3. Enforce NOT NULL and uniqueness
ALTER TABLE "Project" ALTER COLUMN "slug" SET NOT NULL;
CREATE UNIQUE INDEX "Project_slug_key" ON "Project"("slug");
