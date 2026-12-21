-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN "isPersonal" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Workspace_isPersonal_idx" ON "Workspace"("isPersonal");

-- Backfill: Create personal workspace for each existing user
INSERT INTO "Workspace" ("id", "name", "slug", "isPersonal", "plan", "createdAt", "updatedAt")
SELECT
  gen_random_uuid()::text,
  'My Workspace',
  'personal-' || u.id,
  true,
  'FREE',
  NOW(),
  NOW()
FROM "User" u
WHERE NOT EXISTS (
  SELECT 1 FROM "WorkspaceMember" wm
  JOIN "Workspace" w ON w.id = wm."workspaceId"
  WHERE wm."userId" = u.id AND w."isPersonal" = true
);

-- Backfill: Create WorkspaceMember for each personal workspace
INSERT INTO "WorkspaceMember" ("id", "workspaceId", "userId", "role", "isActive", "joinedAt")
SELECT
  gen_random_uuid()::text,
  w.id,
  u.id,
  'OWNER',
  true,
  NOW()
FROM "User" u
JOIN "Workspace" w ON w.slug = 'personal-' || u.id AND w."isPersonal" = true
WHERE NOT EXISTS (
  SELECT 1 FROM "WorkspaceMember" wm WHERE wm."workspaceId" = w.id AND wm."userId" = u.id
);

-- Seed built-in roles for personal workspaces (same pattern as 035 migration)
INSERT INTO "WorkspaceRole" ("id", "workspaceId", "name", "description", "isBuiltIn", "capabilities", "createdAt", "updatedAt")
SELECT
  gen_random_uuid()::text, w.id, role_def.name, role_def.description, true, role_def.capabilities::jsonb, NOW(), NOW()
FROM "Workspace" w
CROSS JOIN (VALUES
  ('Owner', 'Full access to everything.', '{"view_projects":"workspace","create_projects":true,"edit_projects":"workspace","delete_projects":"workspace","create_tasks":true,"edit_tasks":"workspace","delete_tasks":"workspace","manage_sections":"workspace","view_members":true,"invite_members":true,"manage_members":true,"manage_teams":true,"view_routines":"workspace","create_routines":true,"manage_routines":"workspace","view_processes":"workspace","manage_processes":"workspace","view_reports":"workspace","create_reports":true,"manage_reports":"workspace","manage_integrations":true,"manage_workflows":true,"use_mcp_tools":true,"access_settings":true,"manage_billing":true,"manage_roles":true,"view_audit_log":true,"manage_deleted_items":true}')
) AS role_def(name, description, capabilities)
WHERE w."isPersonal" = true
  AND NOT EXISTS (SELECT 1 FROM "WorkspaceRole" wr WHERE wr."workspaceId" = w.id);

-- Set roleId on personal workspace members
UPDATE "WorkspaceMember" wm
SET "roleId" = wr.id
FROM "WorkspaceRole" wr
WHERE wr."workspaceId" = wm."workspaceId"
  AND wr."isBuiltIn" = true
  AND wr.name = 'Owner'
  AND wm."roleId" IS NULL
  AND EXISTS (SELECT 1 FROM "Workspace" ws WHERE ws.id = wm."workspaceId" AND ws."isPersonal" = true);
