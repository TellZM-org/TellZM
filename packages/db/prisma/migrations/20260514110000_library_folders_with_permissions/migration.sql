-- Hierarchical folders for the diagram + whiteboard libraries, with a
-- shared FolderPermission table whose access resolution walks the parent
-- chain. Whiteboards (kind = 'diagram' or 'whiteboard') gain optional
-- parentFolderId pointers so they live under a folder; null = library root.

-- ─── DiagramFolder ─────────────────────────────────────────────────────
CREATE TABLE "DiagramFolder" (
  "id"          TEXT PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "parentId"    TEXT,
  "name"        TEXT NOT NULL,
  "ownerId"     TEXT NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  "deletedAt"   TIMESTAMP(3)
);

ALTER TABLE "DiagramFolder"
  ADD CONSTRAINT "DiagramFolder_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
ALTER TABLE "DiagramFolder"
  ADD CONSTRAINT "DiagramFolder_parentId_fkey"
    FOREIGN KEY ("parentId") REFERENCES "DiagramFolder"("id") ON DELETE SET NULL;
ALTER TABLE "DiagramFolder"
  ADD CONSTRAINT "DiagramFolder_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id");

CREATE INDEX "DiagramFolder_workspaceId_deletedAt_idx" ON "DiagramFolder"("workspaceId", "deletedAt");
CREATE INDEX "DiagramFolder_parentId_idx" ON "DiagramFolder"("parentId");
CREATE INDEX "DiagramFolder_ownerId_idx" ON "DiagramFolder"("ownerId");

-- ─── WhiteboardFolder ─────────────────────────────────────────────────
CREATE TABLE "WhiteboardFolder" (
  "id"          TEXT PRIMARY KEY,
  "workspaceId" TEXT NOT NULL,
  "parentId"    TEXT,
  "name"        TEXT NOT NULL,
  "ownerId"     TEXT NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  "deletedAt"   TIMESTAMP(3)
);

ALTER TABLE "WhiteboardFolder"
  ADD CONSTRAINT "WhiteboardFolder_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
ALTER TABLE "WhiteboardFolder"
  ADD CONSTRAINT "WhiteboardFolder_parentId_fkey"
    FOREIGN KEY ("parentId") REFERENCES "WhiteboardFolder"("id") ON DELETE SET NULL;
ALTER TABLE "WhiteboardFolder"
  ADD CONSTRAINT "WhiteboardFolder_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id");

CREATE INDEX "WhiteboardFolder_workspaceId_deletedAt_idx" ON "WhiteboardFolder"("workspaceId", "deletedAt");
CREATE INDEX "WhiteboardFolder_parentId_idx" ON "WhiteboardFolder"("parentId");
CREATE INDEX "WhiteboardFolder_ownerId_idx" ON "WhiteboardFolder"("ownerId");

-- ─── FolderPermission ─────────────────────────────────────────────────
CREATE TABLE "FolderPermission" (
  "id"                 TEXT PRIMARY KEY,
  "folderKind"         TEXT NOT NULL,
  "diagramFolderId"    TEXT,
  "whiteboardFolderId" TEXT,
  "subjectType"        TEXT NOT NULL,
  "subjectId"          TEXT NOT NULL,
  "level"              TEXT NOT NULL,
  "grantedById"        TEXT NOT NULL,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "FolderPermission"
  ADD CONSTRAINT "FolderPermission_diagramFolderId_fkey"
    FOREIGN KEY ("diagramFolderId") REFERENCES "DiagramFolder"("id") ON DELETE CASCADE;
ALTER TABLE "FolderPermission"
  ADD CONSTRAINT "FolderPermission_whiteboardFolderId_fkey"
    FOREIGN KEY ("whiteboardFolderId") REFERENCES "WhiteboardFolder"("id") ON DELETE CASCADE;
ALTER TABLE "FolderPermission"
  ADD CONSTRAINT "FolderPermission_grantedById_fkey"
    FOREIGN KEY ("grantedById") REFERENCES "User"("id");

CREATE UNIQUE INDEX "FolderPermission_diagramFolderId_subject_unique"
  ON "FolderPermission"("diagramFolderId", "subjectType", "subjectId");
CREATE UNIQUE INDEX "FolderPermission_whiteboardFolderId_subject_unique"
  ON "FolderPermission"("whiteboardFolderId", "subjectType", "subjectId");
CREATE INDEX "FolderPermission_diagramFolderId_idx" ON "FolderPermission"("diagramFolderId");
CREATE INDEX "FolderPermission_whiteboardFolderId_idx" ON "FolderPermission"("whiteboardFolderId");
CREATE INDEX "FolderPermission_subject_idx" ON "FolderPermission"("subjectType", "subjectId");

-- ─── Whiteboard.parentFolderId* columns ────────────────────────────────
ALTER TABLE "Whiteboard"
  ADD COLUMN "parentDiagramFolderId"    TEXT,
  ADD COLUMN "parentWhiteboardFolderId" TEXT;

ALTER TABLE "Whiteboard"
  ADD CONSTRAINT "Whiteboard_parentDiagramFolderId_fkey"
    FOREIGN KEY ("parentDiagramFolderId") REFERENCES "DiagramFolder"("id") ON DELETE SET NULL;
ALTER TABLE "Whiteboard"
  ADD CONSTRAINT "Whiteboard_parentWhiteboardFolderId_fkey"
    FOREIGN KEY ("parentWhiteboardFolderId") REFERENCES "WhiteboardFolder"("id") ON DELETE SET NULL;

CREATE INDEX "Whiteboard_parentDiagramFolderId_idx"    ON "Whiteboard"("parentDiagramFolderId");
CREATE INDEX "Whiteboard_parentWhiteboardFolderId_idx" ON "Whiteboard"("parentWhiteboardFolderId");
