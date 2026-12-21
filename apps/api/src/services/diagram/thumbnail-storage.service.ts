/**
 * Object-store-backed storage for whiteboard / diagram thumbnails
 * (key `thumbnails/<whiteboardId>.svg`). Falls back to disk under
 * `THUMBNAIL_DIR` (default `<api-cwd>/data/thumbnails`) when no system store
 * is configured.
 *
 * IDs are CUIDs — URL-safe by construction — so no escaping is needed before
 * joining into the path.
 *
 * All writes are atomic via write-to-temp + rename, so a partial write never
 * leaves a half-flushed file at the canonical path.
 */
import path from "node:path";
import {
  deleteObject,
  diskConfig,
  getObject,
  putObject,
  systemDefaultConfig,
  type StorageConfig,
} from "../storage/object-store.js";

let resolvedDir: string | null = null;

function getThumbnailDir(): string {
  if (resolvedDir) return resolvedDir;
  const override = process.env["THUMBNAIL_DIR"];
  resolvedDir = override
    ? path.resolve(override)
    : path.resolve(process.cwd(), "data", "thumbnails");
  return resolvedDir;
}

// System object store (MinIO) when configured, else local disk (dev/test),
// which keeps honoring THUMBNAIL_DIR.
function thumbnailConfig(): StorageConfig {
  return systemDefaultConfig() ?? diskConfig(getThumbnailDir());
}

function thumbnailKey(whiteboardId: string): string {
  return `thumbnails/${whiteboardId}.svg`;
}

export async function writeThumbnail(
  whiteboardId: string,
  svg: string,
): Promise<void> {
  await putObject(thumbnailConfig(), {
    key: thumbnailKey(whiteboardId),
    body: Buffer.from(svg, "utf8"),
    contentType: "image/svg+xml",
  });
}

export async function readThumbnail(
  whiteboardId: string,
): Promise<string | null> {
  const obj = await getObject(thumbnailConfig(), thumbnailKey(whiteboardId));
  return obj ? obj.body.toString("utf8") : null;
}

export async function deleteThumbnail(whiteboardId: string): Promise<void> {
  await deleteObject(thumbnailConfig(), thumbnailKey(whiteboardId));
}
