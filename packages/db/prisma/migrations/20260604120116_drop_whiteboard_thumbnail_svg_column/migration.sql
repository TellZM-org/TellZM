-- Drops the legacy `Whiteboard.thumbnailSvg` column. Thumbnail SVG bytes
-- have lived on the API container's local disk since the
-- 20260603200727_add_workspace_mcp_policy → file-storage cutover, served
-- via the public /thumbnails/:id.svg route. The previous one-shot script
-- (apps/api/src/scripts/migrate-thumbnails-to-disk.ts) already drained
-- every row's column value to disk on UAT and prod; this migration just
-- removes the now-unused column.

ALTER TABLE "Whiteboard" DROP COLUMN "thumbnailSvg";
