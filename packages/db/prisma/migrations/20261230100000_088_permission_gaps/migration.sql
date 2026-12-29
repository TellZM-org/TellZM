-- AlterTable
ALTER TABLE "AppWire" ADD COLUMN     "savedById" TEXT;

-- AlterTable
ALTER TABLE "FormProcessTemplate" ADD COLUMN     "tableSetById" TEXT;

-- AlterTable
ALTER TABLE "Workflow" ADD COLUMN     "heldEndpointIds" TEXT[] DEFAULT ARRAY[]::TEXT[];


-- Change of data, once (spec 088, data-model.md). The rights for tasks, projects and sections were shown and never
-- asked: every member could change everything that was open to them. They are asked from this release on, so everybody
-- first gets the values that match what works today. Values are only raised. An admin who limits a role afterwards is
-- not overruled: this runs once. The built-in role Guest is not raised, guests change nothing.

-- 1. Adding tasks; changing tasks, projects and sections
UPDATE "WorkspaceRole"
SET "capabilities" = "capabilities"::jsonb
  || '{"create_tasks": true, "edit_tasks": "workspace", "edit_projects": "workspace", "manage_sections": "workspace"}'::jsonb
WHERE jsonb_typeof("capabilities"::jsonb) = 'object' AND NOT ("isBuiltIn" AND "name" IN ('Owner', 'Guest'));

-- 2. Who made a task could always delete it
UPDATE "WorkspaceRole"
SET "capabilities" = "capabilities"::jsonb || '{"delete_tasks": "own"}'::jsonb
WHERE jsonb_typeof("capabilities"::jsonb) = 'object' AND NOT ("isBuiltIn" AND "name" IN ('Owner', 'Guest'))
  AND COALESCE("capabilities"::jsonb ->> 'delete_tasks', 'none') IN ('none', 'false');

--    An admin could delete every task and project, whatever the role said
UPDATE "WorkspaceRole"
SET "capabilities" = "capabilities"::jsonb || '{"delete_tasks": "workspace", "delete_projects": "workspace"}'::jsonb
WHERE jsonb_typeof("capabilities"::jsonb) = 'object' AND "isBuiltIn" AND "name" = 'Admin';

-- 3. "Submit Forms" and "Trigger Processes" reached the whole workspace with every value but "none"
UPDATE "WorkspaceRole"
SET "capabilities" = "capabilities"::jsonb || '{"submit_forms": "workspace"}'::jsonb
WHERE NOT ("isBuiltIn" AND "name" = 'Guest') AND "capabilities"::jsonb ->> 'submit_forms' IN ('own', 'team');

UPDATE "WorkspaceRole"
SET "capabilities" = "capabilities"::jsonb || '{"trigger_processes": "workspace"}'::jsonb
WHERE NOT ("isBuiltIn" AND "name" = 'Guest') AND "capabilities"::jsonb ->> 'trigger_processes' IN ('own', 'team');

-- 4. Supervisors change every process today
UPDATE "WorkspaceRole"
SET "capabilities" = "capabilities"::jsonb || '{"manage_processes": "workspace"}'::jsonb
WHERE "isBuiltIn" AND "name" = 'Supervisor' AND "capabilities"::jsonb ->> 'manage_processes' = 'team';

-- 5. Three rights that nothing asks leave the roles
UPDATE "WorkspaceRole"
SET "capabilities" = "capabilities"::jsonb - 'manage_companies' - 'manage_assignments' - 'manage_billing'
WHERE jsonb_typeof("capabilities"::jsonb) = 'object';

-- 6. Everybody has a role record: the built-in role of their type
UPDATE "WorkspaceMember" m
SET "roleId" = r."id"
FROM "WorkspaceRole" r
WHERE m."roleId" IS NULL AND r."workspaceId" = m."workspaceId" AND r."isBuiltIn"
  AND r."name" = CASE m."role" WHEN 'OWNER' THEN 'Owner' WHEN 'ADMIN' THEN 'Admin' WHEN 'GUEST' THEN 'Guest' ELSE 'Member' END;

--    A former owner without the role Admin at hand kept the role Owner, and every right with it
UPDATE "WorkspaceMember" m
SET "roleId" = admin."id"
FROM "WorkspaceRole" r, "WorkspaceRole" admin
WHERE m."roleId" = r."id" AND r."isBuiltIn" AND r."name" = 'Owner' AND m."role" = 'ADMIN'
  AND admin."workspaceId" = m."workspaceId" AND admin."isBuiltIn" AND admin."name" = 'Admin';

--    Without that role in the workspace they have no role record, which counts as the built-in role of their type
UPDATE "WorkspaceMember" m
SET "roleId" = NULL
FROM "WorkspaceRole" r
WHERE m."roleId" = r."id" AND r."isBuiltIn" AND r."name" = 'Owner' AND m."role" = 'ADMIN';

-- 7. The type Admin belongs to the built-in role Admin, and to nobody else
UPDATE "WorkspaceMember" m
SET "role" = (CASE WHEN r."isBuiltIn" AND r."name" = 'Guest' THEN 'GUEST' ELSE 'MEMBER' END)::"MemberRole"
FROM "WorkspaceRole" r
WHERE m."roleId" = r."id" AND m."role" = 'ADMIN' AND NOT (r."isBuiltIn" AND r."name" IN ('Admin', 'Owner'));

UPDATE "WorkspaceMember" m
SET "role" = 'ADMIN'
FROM "WorkspaceRole" r
WHERE m."roleId" = r."id" AND m."role" = 'MEMBER' AND r."isBuiltIn" AND r."name" = 'Admin';
