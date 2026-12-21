-- AlterEnum
ALTER TYPE "PermissionAction" ADD VALUE 'ROLE_CHANGE';

-- AlterTable
ALTER TABLE "PermissionAuditLog" ADD COLUMN     "after" JSONB,
ADD COLUMN     "before" JSONB,
ADD COLUMN     "roleAction" TEXT,
ADD COLUMN     "roleId" TEXT,
ADD COLUMN     "targetId" TEXT,
ADD COLUMN     "targetType" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "roleId" TEXT;

-- AlterTable
ALTER TABLE "WorkspaceMember" ADD COLUMN     "roleId" TEXT;

-- CreateTable
CREATE TABLE "WorkspaceRole" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isBuiltIn" BOOLEAN NOT NULL DEFAULT false,
    "capabilities" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceRole_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkspaceRole_workspaceId_idx" ON "WorkspaceRole"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceRole_workspaceId_name_key" ON "WorkspaceRole"("workspaceId", "name");

-- AddForeignKey
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "WorkspaceRole"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceRole" ADD CONSTRAINT "WorkspaceRole_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "WorkspaceRole"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: Seed built-in roles per workspace (scoped capabilities)
-- Scoped capabilities use "none"/"own"/"team"/"workspace" for content caps
-- Boolean capabilities use true/false for admin/system caps
INSERT INTO "WorkspaceRole" ("id", "workspaceId", "name", "description", "isBuiltIn", "capabilities", "createdAt", "updatedAt")
SELECT
  gen_random_uuid()::text,
  w.id,
  role_def.name,
  role_def.description,
  true,
  role_def.capabilities::jsonb,
  NOW(),
  NOW()
FROM "Workspace" w
CROSS JOIN (
  VALUES
    ('Owner', 'Full access to everything. Cannot be modified.', '{"view_projects":"workspace","create_projects":true,"edit_projects":"workspace","delete_projects":"workspace","create_tasks":true,"edit_tasks":"workspace","delete_tasks":"workspace","manage_sections":"workspace","view_members":true,"invite_members":true,"manage_members":true,"manage_teams":true,"view_routines":"workspace","create_routines":true,"manage_routines":"workspace","view_processes":"workspace","manage_processes":"workspace","view_reports":"workspace","create_reports":true,"manage_reports":"workspace","manage_integrations":true,"manage_workflows":true,"use_mcp_tools":true,"access_settings":true,"manage_billing":true,"manage_roles":true,"view_audit_log":true,"manage_deleted_items":true}'),
    ('Admin', 'Full access by default. Capabilities can be customized.', '{"view_projects":"workspace","create_projects":true,"edit_projects":"workspace","delete_projects":"workspace","create_tasks":true,"edit_tasks":"workspace","delete_tasks":"workspace","manage_sections":"workspace","view_members":true,"invite_members":true,"manage_members":true,"manage_teams":true,"view_routines":"workspace","create_routines":true,"manage_routines":"workspace","view_processes":"workspace","manage_processes":"workspace","view_reports":"workspace","create_reports":true,"manage_reports":"workspace","manage_integrations":true,"manage_workflows":true,"use_mcp_tools":true,"access_settings":true,"manage_billing":true,"manage_roles":true,"view_audit_log":true,"manage_deleted_items":true}'),
    ('Member', 'Standard workspace member. Can view and edit own and team content.', '{"view_projects":"workspace","create_projects":true,"edit_projects":"team","delete_projects":"own","create_tasks":true,"edit_tasks":"team","delete_tasks":"own","manage_sections":"team","view_members":true,"invite_members":false,"manage_members":false,"manage_teams":false,"view_routines":"workspace","create_routines":true,"manage_routines":"own","view_processes":"workspace","manage_processes":false,"view_reports":"workspace","create_reports":true,"manage_reports":"own","manage_integrations":false,"manage_workflows":false,"use_mcp_tools":true,"access_settings":false,"manage_billing":false,"manage_roles":false,"view_audit_log":false,"manage_deleted_items":false}'),
    ('Guest', 'Limited view-only access.', '{"view_projects":"workspace","create_projects":false,"edit_projects":"none","delete_projects":"none","create_tasks":false,"edit_tasks":"none","delete_tasks":"none","manage_sections":"none","view_members":true,"invite_members":false,"manage_members":false,"manage_teams":false,"view_routines":"workspace","create_routines":false,"manage_routines":"none","view_processes":"workspace","manage_processes":"none","view_reports":"workspace","create_reports":false,"manage_reports":"none","manage_integrations":false,"manage_workflows":false,"use_mcp_tools":false,"access_settings":false,"manage_billing":false,"manage_roles":false,"view_audit_log":false,"manage_deleted_items":false}')
) AS role_def(name, description, capabilities);

-- Backfill: Set roleId on existing WorkspaceMember rows
UPDATE "WorkspaceMember" wm
SET "roleId" = wr.id
FROM "WorkspaceRole" wr
WHERE wr."workspaceId" = wm."workspaceId"
  AND wr."isBuiltIn" = true
  AND wr.name = CASE wm.role
    WHEN 'OWNER' THEN 'Owner'
    WHEN 'ADMIN' THEN 'Admin'
    WHEN 'MEMBER' THEN 'Member'
    WHEN 'GUEST' THEN 'Guest'
  END;
