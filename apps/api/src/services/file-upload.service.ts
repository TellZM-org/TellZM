/**
 * Centralised file-upload pipeline:
 *
 *   1. Validate against the workspace's WorkspaceFileSettings policy
 *      (size, allowed extension, magic-byte sniff vs MIME).
 *   2. Optionally POST the bytes to a remote scanner endpoint (e.g. a
 *      ClamAV-as-HTTP wrapper). Reject when `infected: true`.
 *   3. PUT to the workspace's BYO S3 bucket (WorkspaceFileSettings), else the
 *      system-default object store (STORAGE_S3_*), else local disk (dev).
 *   4. Insert an Attachment row pointing at the resulting public URL.
 *
 * Two entry points:
 *   - uploadFromBuffer  → web multipart UI hands us the bytes directly.
 *   - uploadFromUrl     → MCP tools pass a URL; we fetch then validate.
 */

import type { PrismaClient } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { extname } from "node:path";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { isAdministrator } from "./administrators.js";
import { asMissing, openTask } from "./project-access/index.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { safeFetchBytes, safeRequest } from "../lib/safe-fetch.js";
import { checkStorageLimitBeforeUpload } from "./storage-usage.service.js";
import {
  resolveLocalPath,
  putObject,
  getObject,
  deleteObject,
  systemDefaultConfig,
  diskConfig,
  s3ConfigFromSettings,
} from "./storage/object-store.js";
import { getPort } from "../edition/registry.js";

type AttachmentTarget =
  | { kind: "task"; taskId: string }
  | { kind: "comment"; commentId: string }
  // Free-standing workspace upload — no task/comment parent. Used by the
  // media field on space posts and any other data-table attachment cell.
  | { kind: "workspace"; workspaceId: string };

type UploadResult =
  | { error: string; message: string; details?: unknown }
  | { data: AttachmentDTO };

export type AttachmentDTO = {
  id: string;
  taskId: string | null;
  commentId: string | null;
  workspaceId: string | null;
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
};

const MAGIC: Array<{ mime: string; ext: string[]; signature: number[] | "ole2" | "zip" | "riff-webp" }> = [
  { mime: "application/pdf", ext: ["pdf"], signature: [0x25, 0x50, 0x44, 0x46] },
  { mime: "image/png", ext: ["png"], signature: [0x89, 0x50, 0x4e, 0x47] },
  { mime: "image/jpeg", ext: ["jpg", "jpeg"], signature: [0xff, 0xd8, 0xff] },
  { mime: "image/gif", ext: ["gif"], signature: [0x47, 0x49, 0x46, 0x38] },
  { mime: "image/webp", ext: ["webp"], signature: "riff-webp" },
  // OOXML containers are ZIP files internally — docx / xlsx / pptx all start PK\x03\x04
  { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: ["docx"], signature: "zip" },
  { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: ["xlsx"], signature: "zip" },
  // Legacy Office formats use OLE2 compound file.
  { mime: "application/msword", ext: ["doc"], signature: "ole2" },
  { mime: "application/vnd.ms-excel", ext: ["xls"], signature: "ole2" },
];

const TEXT_EXTENSIONS = new Set(["txt", "md", "csv"]);

// ─── Local-disk fallback ────────────────────────────────────
// Used when a workspace has no WorkspaceFileSettings row, i.e. nobody has
// configured S3. Files land under LOCAL_UPLOAD_DIR and are served back by
// the public `/uploads/:workspaceId/:filename` route. Keys are random, so a
// URL is unguessable — the same posture as the obfuscated S3 keys above.

// LOCAL_UPLOAD_DIR / resolveLocalPath live in storage/object-store (the disk
// provider needs the containment check); re-exported for existing importers.
export { LOCAL_UPLOAD_DIR, resolveLocalPath } from "./storage/object-store.js";

/** Marks an Attachment.storageKey as living on local disk rather than S3. */
const LOCAL_KEY_PREFIX = "local:";

/** Marks an Attachment.storageKey as living in the system-default object store. */
export const SYS_KEY_PREFIX = "sys:";

/** Policy applied when there is no settings row to read one from. Mirrors the
 *  schema defaults on WorkspaceFileSettings so local and S3 behave alike. */
function defaultLocalSettings() {
  return {
    maxFileSizeBytes: 26214400, // 25 MB
    allowedExtensions: [
      "pdf", "doc", "docx", "xls", "xlsx", "csv", "txt", "md",
      "png", "jpg", "jpeg", "gif", "webp",
    ],
    scannerUrl: null as string | null,
  };
}

async function putLocal(key: string, bytes: Buffer): Promise<{ error: string } | null> {
  const full = resolveLocalPath(key);
  if (!full) return { error: "Refusing to write outside the upload directory" };
  try {
    await mkdir(full.slice(0, full.lastIndexOf("/")), { recursive: true });
    await writeFile(full, bytes);
    return null;
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Local write failed" };
  }
}

function matchesSignature(buf: Uint8Array, sig: typeof MAGIC[number]["signature"]): boolean {
  if (sig === "zip") {
    return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  }
  if (sig === "ole2") {
    return (
      buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0 &&
      buf[4] === 0xa1 && buf[5] === 0xb1 && buf[6] === 0x1a && buf[7] === 0xe1
    );
  }
  if (sig === "riff-webp") {
    return (
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    );
  }
  return sig.every((b, i) => buf[i] === b);
}

function sniffType(buf: Uint8Array, fallbackExt: string): { mime: string; ext: string } | null {
  for (const rule of MAGIC) {
    if (matchesSignature(buf, rule.signature)) {
      // For ZIP-based formats both .docx and .xlsx share the same magic;
      // the filename extension breaks the tie.
      if (rule.signature === "zip" && rule.ext.includes(fallbackExt)) {
        return { mime: rule.mime, ext: fallbackExt };
      }
      if (rule.signature !== "zip") return { mime: rule.mime, ext: rule.ext[0]! };
    }
  }
  // Plain-text formats have no magic; trust extension after a size + UTF-8 sanity check.
  if (TEXT_EXTENSIONS.has(fallbackExt)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(buf.slice(0, Math.min(buf.length, 4096)));
      const mime = fallbackExt === "csv" ? "text/csv" : "text/plain";
      return { mime, ext: fallbackExt };
    } catch {
      return null;
    }
  }
  return null;
}

const SCANNER_FAILURE = "The file scanner did not answer";

async function scanIfConfigured(scannerUrl: string | null, bytes: Buffer, name: string): Promise<{ infected: boolean } | { error: string }> {
  if (!scannerUrl) return { infected: false };
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)]), name);
  const encoded = new Response(form);
  const res = await safeRequest(scannerUrl, {
    method: "POST",
    headers: { "content-type": encoded.headers.get("content-type")! },
    body: Buffer.from(await encoded.arrayBuffer()),
    maxBytes: 1024 * 1024,
    timeoutMs: 30_000,
  });
  if (!res.ok) {
    console.error("[file-scan] scanner request failed", res.reason, res.message);
    return { error: SCANNER_FAILURE };
  }
  if (res.status < 200 || res.status >= 300) {
    console.error("[file-scan] scanner HTTP status", res.status);
    return { error: SCANNER_FAILURE };
  }
  try {
    const json = JSON.parse(res.bytes.toString("utf8")) as { infected?: boolean };
    return { infected: Boolean(json.infected) };
  } catch (err) {
    console.error("[file-scan] scanner response was not JSON", err);
    return { error: SCANNER_FAILURE };
  }
}

async function resolveTargetWorkspace(
  prisma: PrismaClient,
  target: AttachmentTarget,
  userId: string,
): Promise<{ workspaceId: string; taskId: string | null; commentId: string | null } | { error: string; message: string }> {
  if (target.kind === "workspace") {
    const member = await prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: target.workspaceId, userId },
        isActive: true,
        workspace: { deletedAt: null },
      },
    });
    if (!member) {
      return { error: "FORBIDDEN", message: "Workspace not accessible" };
    }
    return { workspaceId: target.workspaceId, taskId: null, commentId: null };
  }
  if (target.kind === "task") {
    const access = await openTask(prisma, target.taskId, userId, "edit_tasks");
    if ("error" in access) return access;
    return { workspaceId: access.task.workspaceId, taskId: target.taskId, commentId: null };
  }
  const comment = await prisma.comment.findUnique({
    where: { id: target.commentId },
    include: { task: { select: { id: true, workspaceId: true } } },
  });
  if (!comment) return { error: "NOT_FOUND", message: "Comment not found" };
  const access = await openTask(prisma, comment.taskId, userId, "take_part");
  if ("error" in access) return asMissing(access, "Comment not found");
  return { workspaceId: comment.task.workspaceId, taskId: comment.task.id, commentId: comment.id };
}

export async function uploadFromBuffer(
  prisma: PrismaClient,
  userId: string,
  target: AttachmentTarget,
  file: {
    name: string;
    bytes: Buffer;
    mimeHint?: string;
    /** Origin the returned URL should point at when falling back to local
     *  disk — the caller passes the request's own host so the link works
     *  without an extra env var. Ignored when S3 is configured. */
    publicBaseUrl?: string;
  },
): Promise<UploadResult> {
  const targetCtx = await resolveTargetWorkspace(prisma, target, userId);
  if ("error" in targetCtx) return targetCtx;

  // No settings row means no remote storage is configured. Rather than
  // refusing the upload, fall back to local disk under the same policy
  // defaults — every validation below still runs. Read BEFORE the gate:
  // files going to the workspace's OWN bucket (a WorkspaceFileSettings row)
  // do not consume platform storage and are never gated.
  const stored = await prisma.workspaceFileSettings.findUnique({
    where: { workspaceId: targetCtx.workspaceId },
  });

  // Spec 078 T166 — the storage gate runs BEFORE any byte is written, so a
  // refusal leaves the object store and the attachment table untouched.
  // Existing files stay readable and downloadable whatever the usage.
  // Platform-stored uploads only (see above).
  if (stored === null) {
    const gate = await checkStorageLimitBeforeUpload(prisma, targetCtx.workspaceId, file.bytes.length);
    if (!gate.ok) {
      return { error: gate.error.error, message: gate.error.message, details: gate.error.details };
    }
  }
  const settings = stored ?? defaultLocalSettings();

  if (file.bytes.length === 0) return { error: "BAD_REQUEST", message: "Empty file" };
  if (file.bytes.length > settings.maxFileSizeBytes) {
    const mb = (settings.maxFileSizeBytes / (1024 * 1024)).toFixed(1);
    return { error: "FILE_TOO_LARGE", message: `File exceeds the ${mb} MB limit` };
  }

  const ext = extname(file.name).slice(1).toLowerCase();
  if (!settings.allowedExtensions.includes(ext)) {
    return {
      error: "EXTENSION_NOT_ALLOWED",
      message: `.${ext} is not in the allowed list (${settings.allowedExtensions.join(", ")})`,
    };
  }

  const sniffed = sniffType(file.bytes, ext);
  if (!sniffed) {
    return {
      error: "CONTENT_MISMATCH",
      message: "File content does not match its extension — refusing to upload",
    };
  }
  // Reject when extension and sniffed extension disagree (e.g. .docx renamed from .exe).
  if (!sniffed.ext.includes(ext) && sniffed.ext !== ext) {
    return {
      error: "CONTENT_MISMATCH",
      message: `File magic bytes suggest .${sniffed.ext}, not the declared .${ext}`,
    };
  }

  const scan = await scanIfConfigured(settings.scannerUrl, file.bytes, file.name);
  if ("error" in scan) {
    return { error: "SCAN_FAILED", message: scan.error };
  }
  if (scan.infected) {
    return { error: "VIRUS_DETECTED", message: "Scanner flagged this file as malicious" };
  }

  // Generate an obfuscated storage key — workspaceId/uuid.ext — so users
  // can't enumerate other workspaces' files via the bucket URL even when
  // the bucket is public-read.
  const key = `${targetCtx.workspaceId}/${randomBytes(16).toString("hex")}.${sniffed.ext}`;

  let url: string;
  let storageKey: string;

  const contentDisposition = `inline; filename="${encodeURIComponent(file.name)}"`;
  const systemCfg = stored === null ? systemDefaultConfig() : null;

  if (stored !== null) {
    // BYO bucket: bare key, direct-bucket URL.
    const cfg = stored;
    try {
      await putObject(s3ConfigFromSettings(stored), {
        key,
        body: file.bytes,
        contentType: sniffed.mime,
        contentDisposition,
      });
    } catch (err) {
      return {
        error: "STORAGE_FAILED",
        message: err instanceof Error ? err.message : "S3 upload failed",
      };
    }
    const publicBase = cfg.publicBaseUrl?.replace(/\/$/, "")
      ?? (cfg.s3Endpoint
        ? `${cfg.s3Endpoint.replace(/\/$/, "")}/${cfg.s3Bucket}`
        : `https://${cfg.s3Bucket}.s3.${cfg.s3Region}.amazonaws.com`);
    url = `${publicBase}/${key}`;
    storageKey = key;
  } else if (systemCfg !== null) {
    // System-default object store: served back through the /uploads route.
    // Where complete addresses are stored, one must be known: content keeps it.
    const files = getPort("files");
    const base = files.uploadBase(file.publicBaseUrl);
    if (base === "" && !files.storesPaths) {
      return {
        error: "STORAGE_FAILED",
        message:
          "FILE_PUBLIC_BASE_URL (the API public origin) must be set to store uploads via the system object store",
      };
    }
    try {
      await putObject(systemCfg, {
        key,
        body: file.bytes,
        contentType: sniffed.mime,
        contentDisposition,
      });
    } catch (err) {
      return {
        error: "STORAGE_FAILED",
        message: err instanceof Error ? err.message : "Object store upload failed",
      };
    }
    storageKey = `${SYS_KEY_PREFIX}${key}`;
    url = `${base}/uploads/${key}`;
  } else {
    // Dev only: nothing configured, fall back to local disk.
    const failure = await putLocal(key, file.bytes);
    if (failure) return { error: "STORAGE_FAILED", message: failure.error };
    storageKey = `${LOCAL_KEY_PREFIX}${key}`;
    url = `${getPort("files").uploadBase(file.publicBaseUrl)}/uploads/${key}`;
  }

  const row = await prisma.attachment.create({
    data: {
      taskId: targetCtx.taskId,
      commentId: targetCtx.commentId,
      workspaceId: targetCtx.workspaceId,
      name: file.name,
      url,
      mimeType: sniffed.mime,
      sizeBytes: file.bytes.length,
      storageKey,
      uploadedBy: userId,
    },
  });
  return { data: rowToDTO(row) };
}

/** The one outward answer for "we could not get a file from that URL" (blocked or unreachable). */
const GENERIC_FETCH_FAILED = "Could not fetch a file from that URL.";

export async function uploadFromUrl(
  prisma: PrismaClient,
  userId: string,
  target: AttachmentTarget,
  input: { sourceUrl: string; name?: string; publicBaseUrl?: string },
): Promise<UploadResult> {
  let parsed: URL;
  try {
    parsed = new URL(input.sourceUrl);
  } catch {
    return { error: "BAD_REQUEST", message: "sourceUrl is not a valid URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { error: "BAD_REQUEST", message: "sourceUrl must be http(s)" };
  }

  // Authorize BEFORE the server makes any request on the caller's behalf: an
  // unauthorized caller must not be able to make us fetch anything, and the
  // workspace's own upload policy supplies the size cap for the download.
  const targetCtx = await resolveTargetWorkspace(prisma, target, userId);
  if ("error" in targetCtx) return targetCtx;
  const policy = await prisma.workspaceFileSettings.findUnique({
    where: { workspaceId: targetCtx.workspaceId },
    select: { maxFileSizeBytes: true },
  });
  const maxBytes = policy?.maxFileSizeBytes ?? defaultLocalSettings().maxFileSizeBytes;

  // The fetcher judges the resolved ADDRESS (not the hostname text), re-checks
  // every redirect hop, and streams the body against `maxBytes` — see
  // lib/safe-fetch.ts. A hostname regex here could not do any of that.
  const fetched = await safeFetchBytes(input.sourceUrl, { maxBytes });
  if (!fetched.ok) {
    if (fetched.reason === "BAD_URL") {
      return { error: "BAD_REQUEST", message: fetched.message };
    }
    if (fetched.reason === "TOO_LARGE") {
      const mb = (maxBytes / (1024 * 1024)).toFixed(1);
      return { error: "FILE_TOO_LARGE", message: `File exceeds the ${mb} MB limit` };
    }
    // A blocked address and an unreachable one get the SAME answer. Telling them
    // apart would let a caller probe which internal hostnames exist (a private
    // name resolves and is refused; a typo does not resolve). The real reason
    // goes to the log, where a probing attempt is also visible to operators.
    if (fetched.reason === "BLOCKED_HOST") {
      console.warn("[file-upload] refused URL fetch to a non-public address", {
        workspaceId: targetCtx.workspaceId, userId, host: parsed.hostname,
      });
      return { error: "FETCH_FAILED", message: GENERIC_FETCH_FAILED };
    }
    if (fetched.reason === "NETWORK") return { error: "FETCH_FAILED", message: GENERIC_FETCH_FAILED };
    return { error: "FETCH_FAILED", message: fetched.message };
  }
  const bytes = fetched.bytes;
  const name =
    input.name?.trim() ||
    parsed.pathname.split("/").pop()?.split("?")[0] ||
    "download";
  return uploadFromBuffer(prisma, userId, target, {
    name,
    bytes,
    ...(input.publicBaseUrl ? { publicBaseUrl: input.publicBaseUrl } : {}),
  });
}

export async function deleteAttachment(
  prisma: PrismaClient,
  userId: string,
  attachmentId: string,
): Promise<{ error: string; message: string } | { data: { deleted: true } }> {
  const att = await prisma.attachment.findUnique({
    where: { id: attachmentId },
    include: {
      task: { select: { workspaceId: true } },
      comment: { include: { task: { select: { workspaceId: true } } } },
    },
  });
  if (!att) return { error: "NOT_FOUND", message: "Attachment not found" };

  const workspaceId =
    att.workspaceId ?? att.task?.workspaceId ?? att.comment?.task?.workspaceId ?? null;
  if (!workspaceId) return { error: "NOT_FOUND", message: "Workspace not resolved" };
  const taskId = att.taskId ?? att.comment?.taskId ?? null;
  if (taskId !== null) {
    const access = await openTask(prisma, taskId, userId, "take_part");
    if ("error" in access) return asMissing(access, "Attachment not found");
  }

  // Author can always delete — but only as an ACTIVE member of the
  // attachment's LIVE workspace (spec 078 R5); a deactivated uploader is
  // answered like a missing attachment. A file of a task goes with the right to change the task (spec 088); other
  // files of somebody else need an admin on the same active-membership terms. A file in a comment carries the task, too.
  if (att.uploadedBy !== userId && att.taskId !== null && att.commentId === null) {
    const access = await openTask(prisma, att.taskId, userId, "edit_tasks");
    if ("error" in access) return asMissing(access, "Attachment not found");
  } else if (att.uploadedBy !== userId) {
    if (!(await isAdministrator(prisma, { workspaceId, userId }))) {
      return { error: "FORBIDDEN", message: "Only the uploader, an owner or an admin can delete" };
    }
  } else {
    const active = await isActiveWorkspaceMember(prisma, workspaceId, userId);
    if (!active) return { error: "NOT_FOUND", message: "Attachment not found" };
  }

  // Best-effort object delete — the row is the source of truth either way,
  // and orphaned bytes can be GC'd later.
  if (att.storageKey?.startsWith(SYS_KEY_PREFIX)) {
    const cfg = systemDefaultConfig();
    if (cfg) {
      try {
        await deleteObject(cfg, att.storageKey.slice(SYS_KEY_PREFIX.length));
      } catch {
        // Row deletion still wins.
      }
    }
  } else if (att.storageKey?.startsWith(LOCAL_KEY_PREFIX)) {
    const full = resolveLocalPath(att.storageKey.slice(LOCAL_KEY_PREFIX.length));
    if (full) {
      try {
        await unlink(full);
      } catch {
        // Already gone, or the volume moved — deleting the row still wins.
      }
    }
  } else if (att.storageKey) {
    const settings = await prisma.workspaceFileSettings.findUnique({ where: { workspaceId } });
    if (settings) {
      try {
        await deleteObject(s3ConfigFromSettings(settings), att.storageKey);
      } catch {
        // Continue with row deletion even if object delete fails.
      }
    }
  }
  await prisma.attachment.delete({ where: { id: attachmentId } });
  return { data: { deleted: true } };
}

/**
 * Read an attachment's stored bytes back from wherever its `storageKey` says
 * they live — the same three-way split `deleteAttachment` uses:
 *   `sys:`   → the system-default object store (MinIO)
 *   `local:` → the dev/legacy disk store
 *   bare     → the workspace's own BYO bucket (WorkspaceFileSettings)
 *
 * Callers that must not hand out unguessable-but-public URLs (the MCP tools
 * that return image content to a model) read through this instead of
 * fetching the attachment's URL, which would loop back through our own API
 * and fail for a BYO bucket that is not public.
 *
 * Authorization is the caller's job: this trusts the row it is given. It
 * returns `null` — never throws — when the bytes cannot be produced: no key,
 * no store configured for that prefix, object gone, OR the store itself failing
 * (MinIO down, a BYO bucket answering AccessDenied, rotated credentials, a
 * missing ENCRYPTION_KEY). `getObject` only maps "absent" to null and rethrows
 * everything else, so the catch below is what keeps one unreadable object from
 * failing an otherwise good response.
 */
export async function readAttachmentBytes(
  prisma: PrismaClient,
  att: { storageKey: string | null; workspaceId: string | null },
  /** `maxBytes`: refuse (→ null) an object larger than this WITHOUT buffering it. */
  opts?: { maxBytes?: number },
): Promise<{ body: Buffer; contentType: string | null } | null> {
  const { storageKey } = att;
  if (!storageKey) return null;
  // Pass the option through only when given, so un-bounded callers are unchanged.
  const read = (cfg: Parameters<typeof getObject>[0], key: string) =>
    opts ? getObject(cfg, key, opts) : getObject(cfg, key);

  try {
    if (storageKey.startsWith(SYS_KEY_PREFIX)) {
      const cfg = systemDefaultConfig();
      if (!cfg) return null;
      return await read(cfg, storageKey.slice(SYS_KEY_PREFIX.length));
    }
    if (storageKey.startsWith(LOCAL_KEY_PREFIX)) {
      return await read(diskConfig(), storageKey.slice(LOCAL_KEY_PREFIX.length));
    }
    if (!att.workspaceId) return null;
    const settings = await prisma.workspaceFileSettings.findUnique({
      where: { workspaceId: att.workspaceId },
    });
    if (!settings) return null;
    return await read(s3ConfigFromSettings(settings), storageKey);
  } catch (err) {
    // Operators need to see a failing store; the caller only needs "unavailable".
    console.warn("[file-upload] readAttachmentBytes failed", {
      prefix: storageKey.split(":")[0]?.slice(0, 5),
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * The image MIME type these bytes actually are, judged by magic bytes alone —
 * or null if they are not a png/jpeg/gif/webp. Used where bytes are about to be
 * handed to a model as an image: the row's stored `mimeType` was sniffed at
 * upload, but a BYO bucket object can be replaced afterwards, so what is
 * returned must be re-judged from the bytes in hand.
 */
export function detectImageMime(bytes: Uint8Array): string | null {
  for (const rule of MAGIC) {
    if (rule.mime.startsWith("image/") && matchesSignature(bytes, rule.signature)) return rule.mime;
  }
  return null;
}

export async function listAttachmentsForTask(
  prisma: PrismaClient,
  userId: string,
  taskId: string,
): Promise<{ error: string; message: string } | { data: AttachmentDTO[] }> {
  const access = await openTask(prisma, taskId, userId, "read");
  if ("error" in access) return access;
  const rows = await prisma.attachment.findMany({
    where: { taskId, deletedAt: null },
    orderBy: { createdAt: "desc" },
  });
  return { data: rows.map(rowToDTO) };
}

function rowToDTO(row: {
  id: string;
  taskId: string | null;
  commentId: string | null;
  workspaceId: string | null;
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: Date;
}): AttachmentDTO {
  return {
    id: row.id,
    taskId: row.taskId,
    commentId: row.commentId,
    workspaceId: row.workspaceId,
    name: row.name,
    url: row.url,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    uploadedBy: row.uploadedBy,
    createdAt: row.createdAt.toISOString(),
  };
}
