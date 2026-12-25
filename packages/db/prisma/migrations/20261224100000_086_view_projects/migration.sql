-- AlterTable
ALTER TABLE "WorkspaceMember" ADD COLUMN     "inviteProjectIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "projectId" TEXT,
ADD COLUMN     "taskId" TEXT,
ADD COLUMN     "workspaceId" TEXT;

-- CreateIndex
CREATE INDEX "ProjectMember_userId_idx" ON "ProjectMember"("userId");

-- CreateIndex
CREATE INDEX "Task_parentTaskId_idx" ON "Task"("parentTaskId");

-- CreateIndex
CREATE INDEX "TeamMember_userId_idx" ON "TeamMember"("userId");


-- Change of data, once (spec 086, data-model.md). "View Projects" of a role was shown and never applied. It is applied
-- from this release on, so everybody first gets the value that matches what they could open until now. Roles that
-- somebody limited on purpose keep their value. The built-in role Guest is for people from outside: own projects only.

-- 1. The built-in role Member with its old standard value. Until this release it could be renamed: then it is the
--    built-in role with a name that is no standard one.
UPDATE "WorkspaceRole"
SET "capabilities" = jsonb_set("capabilities"::jsonb, '{view_projects}', '"workspace"')
WHERE "isBuiltIn" AND "name" NOT IN ('Owner', 'Admin', 'Supervisor', 'Team Leader', 'Guest')
  AND "capabilities"::jsonb ->> 'view_projects' = 'team';

-- 2. Roles without a value: nobody chose a limit
UPDATE "WorkspaceRole"
SET "capabilities" = jsonb_set("capabilities"::jsonb, '{view_projects}', '"workspace"')
WHERE jsonb_typeof("capabilities"::jsonb) = 'object' AND "capabilities"::jsonb ->> 'view_projects' IS NULL;

--    The built-in role Guest is not one of them, and its first version (April 2026) said "workspace"
UPDATE "WorkspaceRole"
SET "capabilities" = jsonb_set("capabilities"::jsonb, '{view_projects}', '"own"')
WHERE "isBuiltIn" AND "name" = 'Guest' AND "capabilities"::jsonb ->> 'view_projects' IN ('workspace', 'true');

-- 3. Who holds the built-in role Guest is a guest
UPDATE "WorkspaceMember" m
SET "role" = 'GUEST'
FROM "WorkspaceRole" r
WHERE m."roleId" = r."id" AND r."isBuiltIn" AND r."name" = 'Guest' AND m."role" = 'MEMBER';

-- 4. Event subscriptions from before creators were stored: they go on with the access of the workspace's owner
UPDATE "WebhookEndpoint" e
SET "createdById" = (
  SELECT m."userId" FROM "WorkspaceMember" m
  WHERE m."workspaceId" = e."workspaceId" AND m."role" = 'OWNER' AND m."isActive"
  ORDER BY m."joinedAt", m."id" LIMIT 1
)
WHERE e."createdById" IS NULL AND e."subscriptionEventType" IS NOT NULL;

-- 5. What old notifications are about
UPDATE "Notification" n
SET "taskId" = t."id", "projectId" = t."projectId", "workspaceId" = t."workspaceId"
FROM "Task" t
WHERE n."taskId" IS NULL AND jsonb_typeof(n."data"::jsonb) = 'object' AND t."id" = n."data"::jsonb ->> 'taskId';

UPDATE "Notification" n
SET "projectId" = p."id", "workspaceId" = p."workspaceId"
FROM "Project" p
WHERE n."projectId" IS NULL AND jsonb_typeof(n."data"::jsonb) = 'object' AND p."id" = n."data"::jsonb ->> 'projectId';

-- 6. What the built-in roles say about themselves, where nobody wrote something else
UPDATE "WorkspaceRole"
SET "description" = 'Standard member. Sees every project, unless an admin limits "View Projects".'
WHERE "isBuiltIn" AND "name" = 'Member' AND "description" IN (
  'Standard member. Can view assigned content and manage own work only.',
  'Standard workspace member. Can view and edit own and team content.'
);

UPDATE "WorkspaceRole"
SET "description" = 'For people from outside. Sees only the projects they were added to and the tasks assigned to them, and changes nothing.'
WHERE "isBuiltIn" AND "name" = 'Guest' AND "description" IN ('View-only access to assigned content.', 'Limited view-only access.');
