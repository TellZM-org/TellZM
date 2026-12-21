-- Soft-delete columns for Workspace.
-- Added so DELETE /workspaces/:id can mark the workspace inactive without
-- needing a recursive cascade-delete across the full child graph (which
-- has dozens of tables, many without ON DELETE CASCADE today).
ALTER TABLE "Workspace"
  ADD COLUMN "deletedAt" TIMESTAMP(3),
  ADD COLUMN "deletedById" TEXT;

CREATE INDEX "Workspace_deletedAt_idx" ON "Workspace"("deletedAt");
