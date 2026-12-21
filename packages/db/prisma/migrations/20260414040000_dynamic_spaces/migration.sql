
-- Space
CREATE TABLE "Space" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "color" TEXT,
    "categories" JSONB NOT NULL DEFAULT '[]',
    "defaultView" TEXT NOT NULL DEFAULT 'list',
    "boardGroupByFieldId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "Space_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Space_tableId_key" ON "Space"("tableId");
CREATE UNIQUE INDEX "Space_workspaceId_slug_key" ON "Space"("workspaceId", "slug");
CREATE INDEX "Space_workspaceId_deletedAt_idx" ON "Space"("workspaceId", "deletedAt");

-- SpaceComment
CREATE TABLE "SpaceComment" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "parentCommentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "SpaceComment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SpaceComment_entryId_createdAt_idx" ON "SpaceComment"("entryId", "createdAt");
CREATE INDEX "SpaceComment_parentCommentId_idx" ON "SpaceComment"("parentCommentId");

-- SpaceRole
CREATE TABLE "SpaceRole" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SpaceRole_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SpaceRole_spaceId_subjectType_subjectId_key" ON "SpaceRole"("spaceId", "subjectType", "subjectId");

-- SpaceTemplate
CREATE TABLE "SpaceTemplate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "sourceSpaceId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT,
    "icon" TEXT,
    "config" JSONB NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SpaceTemplate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SpaceTemplate_workspaceId_idx" ON "SpaceTemplate"("workspaceId");

-- SpaceTag
CREATE TABLE "SpaceTag" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    CONSTRAINT "SpaceTag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SpaceTag_spaceId_name_key" ON "SpaceTag"("spaceId", "name");

-- SpaceEntryTag
CREATE TABLE "SpaceEntryTag" (
    "entryId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    CONSTRAINT "SpaceEntryTag_pkey" PRIMARY KEY ("entryId", "tagId")
);

-- SpaceEntryLink
CREATE TABLE "SpaceEntryLink" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SpaceEntryLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SpaceEntryLink_entryId_targetType_targetId_key" ON "SpaceEntryLink"("entryId", "targetType", "targetId");
CREATE INDEX "SpaceEntryLink_entryId_idx" ON "SpaceEntryLink"("entryId");
CREATE INDEX "SpaceEntryLink_targetType_targetId_idx" ON "SpaceEntryLink"("targetType", "targetId");

-- SpaceVisit
CREATE TABLE "SpaceVisit" (
    "userId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "lastVisitedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SpaceVisit_pkey" PRIMARY KEY ("userId", "spaceId")
);

-- Foreign Keys
ALTER TABLE "Space" ADD CONSTRAINT "Space_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Space" ADD CONSTRAINT "Space_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BaseTable"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Space" ADD CONSTRAINT "Space_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SpaceComment" ADD CONSTRAINT "SpaceComment_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceComment" ADD CONSTRAINT "SpaceComment_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SpaceComment" ADD CONSTRAINT "SpaceComment_parentCommentId_fkey" FOREIGN KEY ("parentCommentId") REFERENCES "SpaceComment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SpaceRole" ADD CONSTRAINT "SpaceRole_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceTemplate" ADD CONSTRAINT "SpaceTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceTemplate" ADD CONSTRAINT "SpaceTemplate_sourceSpaceId_fkey" FOREIGN KEY ("sourceSpaceId") REFERENCES "Space"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SpaceTag" ADD CONSTRAINT "SpaceTag_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceEntryTag" ADD CONSTRAINT "SpaceEntryTag_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceEntryTag" ADD CONSTRAINT "SpaceEntryTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "SpaceTag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceEntryLink" ADD CONSTRAINT "SpaceEntryLink_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "BaseRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceVisit" ADD CONSTRAINT "SpaceVisit_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;
