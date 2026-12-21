-- Phase A foundation: Company entity + CompanyMember + Workspace.companyId.
-- See docs/superpowers/specs/2026-06-05-company-parent-entity-with-agencies-design.md §9.
-- Backfills one Company per workspace OWNER (per-workspace for isPersonal=true)
-- in a procedural DO block, then promotes Workspace.companyId to NOT NULL.

BEGIN;

-- 1. Enum
CREATE TYPE "CompanyMemberRole" AS ENUM ('OWNER', 'ADMIN', 'MEMBER');

-- 2. Tables
CREATE TABLE "Company" (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL,
  "logoUrl"   TEXT,
  plan        "Plan" NOT NULL DEFAULT 'FREE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "Company_slug_key" ON "Company"(slug);
CREATE INDEX "Company_deletedAt_idx" ON "Company"("deletedAt");

CREATE TABLE "CompanyMember" (
  id          TEXT PRIMARY KEY,
  "companyId" TEXT NOT NULL REFERENCES "Company"(id) ON DELETE CASCADE,
  "userId"    TEXT NOT NULL REFERENCES "User"(id)    ON DELETE CASCADE,
  role        "CompanyMemberRole" NOT NULL DEFAULT 'MEMBER',
  "isActive"  BOOLEAN NOT NULL DEFAULT TRUE,
  "joinedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "CompanyMember_companyId_userId_key" ON "CompanyMember"("companyId", "userId");
CREATE INDEX "CompanyMember_userId_idx" ON "CompanyMember"("userId");

-- 3. Workspace.companyId column (nullable for backfill window)
ALTER TABLE "Workspace" ADD COLUMN "companyId" TEXT;

-- 4. Backfill — one Company per workspace OWNER; per-workspace for isPersonal=true
DO $$
DECLARE
  ws            RECORD;
  group_key     TEXT;
  company_name  TEXT;
  slug_base     TEXT;
  company_slug  TEXT;
  resolved_id   TEXT;
  owner_user_id TEXT;
  owner_name    TEXT;
  collision_n   INT;
BEGIN
  FOR ws IN
    SELECT id, name, plan, "isPersonal" FROM "Workspace"
  LOOP
    -- First OWNER member, tie-break by joinedAt
    SELECT m."userId" INTO owner_user_id
    FROM "WorkspaceMember" m
    WHERE m."workspaceId" = ws.id
      AND m.role = 'OWNER'
      AND m."isActive" = TRUE
    ORDER BY m."joinedAt" ASC
    LIMIT 1;

    IF ws."isPersonal" THEN
      group_key    := ws.id;
      company_name := ws.name || ' (personal)';
    ELSE
      group_key := COALESCE(owner_user_id, ws.id);
      SELECT u.name INTO owner_name FROM "User" u WHERE u.id = owner_user_id;
      company_name := COALESCE(owner_name, ws.name) || '''s Organization';
    END IF;

    -- Reuse existing Company for this group_key if present
    SELECT id INTO resolved_id
    FROM "Company"
    WHERE slug LIKE '%-' || substr(md5(group_key), 1, 8)
    LIMIT 1;

    IF resolved_id IS NULL THEN
      -- Sanitize the slug base; collapse runs of non-alphanumerics into a single hyphen
      slug_base := lower(regexp_replace(regexp_replace(company_name, '[^a-z0-9]+', '-', 'gi'), '-+$', ''));
      IF slug_base = '' THEN slug_base := 'workspace'; END IF;
      company_slug := slug_base || '-' || substr(md5(group_key), 1, 8);

      collision_n := 0;
      WHILE EXISTS (SELECT 1 FROM "Company" WHERE slug = company_slug) LOOP
        collision_n := collision_n + 1;
        company_slug := slug_base || '-' || substr(md5(group_key), 1, 8) || '-' || collision_n;
      END LOOP;

      resolved_id := 'cmp_' || substr(md5(group_key || clock_timestamp()::text || random()::text), 1, 22);
      INSERT INTO "Company" (id, name, slug, plan, "createdAt", "updatedAt")
      VALUES (resolved_id, company_name, company_slug, ws.plan, NOW(), NOW());
    END IF;

    UPDATE "Workspace" SET "companyId" = resolved_id WHERE id = ws.id;
  END LOOP;
END $$;

-- 5. Populate CompanyMember from existing WorkspaceMember rows
INSERT INTO "CompanyMember" (id, "companyId", "userId", role, "isActive", "joinedAt")
SELECT
  'cmem_' || substr(md5(wm.id || random()::text), 1, 22),
  w."companyId",
  wm."userId",
  CASE
    WHEN wm.role = 'OWNER' THEN 'OWNER'::"CompanyMemberRole"
    WHEN wm.role = 'ADMIN' THEN 'ADMIN'::"CompanyMemberRole"
    ELSE 'MEMBER'::"CompanyMemberRole"
  END,
  wm."isActive",
  wm."joinedAt"
FROM "WorkspaceMember" wm
JOIN "Workspace" w ON w.id = wm."workspaceId"
ON CONFLICT ("companyId", "userId") DO NOTHING;

-- 6. Verify zero unassigned (non-soft-deleted) workspaces
DO $$
DECLARE
  unassigned INT;
BEGIN
  SELECT COUNT(*) INTO unassigned FROM "Workspace" WHERE "companyId" IS NULL AND "deletedAt" IS NULL;
  IF unassigned > 0 THEN
    RAISE EXCEPTION 'Backfill incomplete: % workspaces still have NULL companyId', unassigned;
  END IF;
END $$;

-- 7. NOT NULL + FK constraint (skip rows that have null companyId, which only
--    happens for soft-deleted workspaces — fall back to ws.id-grouped Company)
DO $$
DECLARE
  ws RECORD;
  resolved_id TEXT;
BEGIN
  FOR ws IN SELECT id FROM "Workspace" WHERE "companyId" IS NULL LOOP
    -- Soft-deleted workspaces get a self-grouped Company so we can apply the
    -- NOT NULL constraint without losing them
    resolved_id := 'cmp_' || substr(md5(ws.id || random()::text), 1, 22);
    INSERT INTO "Company" (id, name, slug, plan, "createdAt", "updatedAt", "deletedAt")
    VALUES (resolved_id, 'Deleted Workspace', 'deleted-' || substr(md5(ws.id), 1, 8), 'FREE', NOW(), NOW(), NOW());
    UPDATE "Workspace" SET "companyId" = resolved_id WHERE id = ws.id;
  END LOOP;
END $$;

ALTER TABLE "Workspace" ALTER COLUMN "companyId" SET NOT NULL;
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "Company"(id);
CREATE INDEX "Workspace_companyId_idx" ON "Workspace"("companyId");

-- 8. Replace the global Workspace_slug_key with a composite unique
ALTER TABLE "Workspace" DROP CONSTRAINT IF EXISTS "Workspace_slug_key";
DROP INDEX IF EXISTS "Workspace_slug_key";
CREATE UNIQUE INDEX "Workspace_companyId_slug_key" ON "Workspace"("companyId", slug);

-- 9. Cascade-soft-delete pass: if every workspace under a Company is soft-deleted,
--    soft-delete the Company too
UPDATE "Company" c
SET "deletedAt" = NOW()
WHERE "deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "Workspace" w WHERE w."companyId" = c.id AND w."deletedAt" IS NULL
  );

COMMIT;
