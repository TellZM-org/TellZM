-- Feature 057 split: separate "whiteboard" (Excalidraw) and "diagram" (drawio)
-- entities, sharing the same table with a kind discriminator.

ALTER TABLE "Whiteboard" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'whiteboard';

CREATE INDEX "Whiteboard_workspaceId_kind_deletedAt_idx"
  ON "Whiteboard" ("workspaceId", "kind", "deletedAt");
