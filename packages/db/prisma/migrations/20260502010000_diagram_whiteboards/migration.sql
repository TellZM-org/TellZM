-- Feature 057: Diagram and Whiteboard Blocks
-- Two new tables, no changes to existing tables.

CREATE TABLE "Whiteboard" (
  "id"           TEXT PRIMARY KEY,
  "workspaceId"  TEXT NOT NULL,
  "title"        TEXT NOT NULL,
  "scene"        JSONB NOT NULL DEFAULT '{"shapes":[],"connections":[],"groups":[],"viewport":{"x":0,"y":0,"zoom":1},"schemaVersion":1}'::jsonb,
  "thumbnailSvg" TEXT,
  "homePageId"   TEXT,
  "homeBlockId"  TEXT,
  "ownerId"      TEXT NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL,
  "deletedAt"    TIMESTAMP(3),
  CONSTRAINT "Whiteboard_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE,
  CONSTRAINT "Whiteboard_homePageId_fkey"  FOREIGN KEY ("homePageId")  REFERENCES "Page"("id")      ON DELETE SET NULL,
  CONSTRAINT "Whiteboard_homeBlockId_fkey" FOREIGN KEY ("homeBlockId") REFERENCES "PageBlock"("id") ON DELETE SET NULL,
  CONSTRAINT "Whiteboard_ownerId_fkey"     FOREIGN KEY ("ownerId")     REFERENCES "User"("id") ON DELETE NO ACTION
);

CREATE UNIQUE INDEX "Whiteboard_homeBlockId_key" ON "Whiteboard"("homeBlockId");
CREATE INDEX "Whiteboard_workspaceId_deletedAt_idx" ON "Whiteboard"("workspaceId", "deletedAt");
CREATE INDEX "Whiteboard_homePageId_idx"            ON "Whiteboard"("homePageId");
CREATE INDEX "Whiteboard_ownerId_idx"               ON "Whiteboard"("ownerId");
CREATE INDEX "Whiteboard_workspaceId_updatedAt_idx" ON "Whiteboard"("workspaceId", "updatedAt");

CREATE TABLE "WhiteboardPermission" (
  "id"           TEXT PRIMARY KEY,
  "whiteboardId" TEXT NOT NULL,
  "subjectType"  TEXT NOT NULL,
  "subjectId"    TEXT NOT NULL,
  "level"        TEXT NOT NULL,
  "grantedById"  TEXT NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WhiteboardPermission_whiteboardId_fkey" FOREIGN KEY ("whiteboardId") REFERENCES "Whiteboard"("id") ON DELETE CASCADE,
  CONSTRAINT "WhiteboardPermission_grantedById_fkey"  FOREIGN KEY ("grantedById")  REFERENCES "User"("id")       ON DELETE NO ACTION
);

CREATE UNIQUE INDEX "WhiteboardPermission_whiteboardId_subjectType_subjectId_key"
  ON "WhiteboardPermission"("whiteboardId", "subjectType", "subjectId");
CREATE INDEX "WhiteboardPermission_whiteboardId_idx" ON "WhiteboardPermission"("whiteboardId");
CREATE INDEX "WhiteboardPermission_subjectType_subjectId_idx" ON "WhiteboardPermission"("subjectType", "subjectId");
