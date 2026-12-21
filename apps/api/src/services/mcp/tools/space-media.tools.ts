/**
 * MCP tools for images and files on SPACE ENTRIES.
 *
 * A space entry keeps its media in an `attachment` field: a list of
 * `{ attachmentId, url, filename, sizeBytes, mimeType }` that the web media
 * cell renders as thumbnails and file chips. Until now the only way in over MCP
 * was to hand-assemble that structure through `update_space_entry` — with no
 * way to produce the bytes or the attachment id — and the only way out was a
 * URL a model cannot open. These two tools close the loop:
 *
 *   add_space_entry_media  (space.write)  upload by URL or base64 → append to the field
 *   get_space_entry_media  (space.read)   list files + URLs; optionally return the
 *                                         images themselves as MCP image content
 *
 * Tenancy. The generic MCP gate only checks the CALLER (workspace switch, role,
 * revoked tools) — never that the entry id belongs to the connection's
 * workspace — so these tools establish it themselves, fail-closed:
 *   - the entry must sit in a live table that is a live SPACE of the
 *     connection's workspace — one query, so "someone else's entry" and "no
 *     such entry" cost the same and read the same;
 *   - every attachment the tools return or read must be a live ROW owned by
 *     this workspace with no task/comment parent. Attachment values on an entry
 *     are client-writable (`update_space_entry` only checks their shape), so an
 *     entry can forge a reference to another workspace's attachment — or to a
 *     task attachment from a project the caller cannot open. The row, not the
 *     value, decides what exists, and everything returned (URL included) is
 *     taken from the row, so a tampered url or filename never reaches the model.
 */
import { fireAndForget } from "../../../lib/fire-and-forget.js";
import type { Attachment } from "@prisma/client";
import type { AttachmentValue, BaseField, FieldValue } from "@axon/shared-types";
import * as fileUploadService from "../../file-upload.service.js";
import * as recordService from "../../base/base-record.service.js";
import type { ToolContext, ToolDefinition, McpImage } from "./types.js";
import { stringArg, boolArg, withImages } from "./types.js";
import { spaceFields } from "./spaces.tools.js";
import { assertEntryReadable, assertTableWrite, loadEntryInWorkspace } from "./space-tenancy.js";

/** The media cell's own default when a field sets no `maxFiles`. */
const DEFAULT_MAX_FILES = 10;

/**
 * What may be returned inline as an image content block. The per-image cap sits
 * under Claude's 5 MB limit on the BASE64 form (base64 is ~4/3 the raw size), so
 * an inlined image can never make the client's next model request fail.
 */
const MAX_INLINE_IMAGES = 4;
const MAX_INLINE_IMAGE_BYTES = 3.75 * 1024 * 1024;
const MAX_INLINE_TOTAL_BYTES = 8 * 1024 * 1024;
const INLINE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Concurrent read-modify-write attempts before giving up on an entry. */
const MAX_APPEND_ATTEMPTS = 3;

/** Upload-pipeline failures the caller can fix by changing the file. */
const INVALID_FILE_CODES = new Set([
  "FILE_TOO_LARGE",
  "EXTENSION_NOT_ALLOWED",
  "CONTENT_MISMATCH",
  "BAD_REQUEST",
  "VIRUS_DETECTED",
  "FETCH_FAILED",
]);

const isAttachmentField = (f: BaseField): boolean => f.type === "attachment";

/** Resolve `field` (id or case-insensitive name) to ONE attachment field. */
function pickAttachmentField(fields: BaseField[], wanted: string | undefined): BaseField {
  const attachments = fields.filter(isAttachmentField);

  if (wanted) {
    const key = wanted.trim().toLowerCase();
    const byId = fields.find((f) => f.id === wanted);
    const matches = byId ? [byId] : fields.filter((f) => f.name.trim().toLowerCase() === key);
    if (matches.length === 0) {
      const have = attachments.map((f) => f.name).join(", ") || "none";
      throw new Error(`Invalid request: no field matches "${wanted}". Attachment fields: ${have}.`);
    }
    if (matches.length > 1) {
      throw new Error(`Invalid request: "${wanted}" matches several fields — pass the field id instead.`);
    }
    const f = matches[0]!;
    if (!isAttachmentField(f)) {
      throw new Error(`Invalid request: field '${f.name}' is not an attachment field (type ${f.type}).`);
    }
    return f;
  }

  if (attachments.length === 0) {
    throw new Error(
      "Invalid request: this space has no attachment (media) field. Add a field of type 'attachment' first.",
    );
  }
  if (attachments.length > 1) {
    const names = attachments.map((f) => f.name).join(", ");
    throw new Error(
      `Invalid request: this space has several attachment fields (${names}) — pass \`field\` to choose one.`,
    );
  }
  return attachments[0]!;
}

function maxFilesOf(field: BaseField): number {
  const cfg: unknown = field.config;
  if (cfg && typeof cfg === "object" && "maxFiles" in cfg) {
    const n = (cfg as { maxFiles?: unknown }).maxFiles;
    if (typeof n === "number" && n > 0) return n;
  }
  return DEFAULT_MAX_FILES;
}

const maxFilesMessage = (field: BaseField, have: number, max: number): string =>
  `Invalid request: '${field.name}' already holds ${have} of ${max} files (maxFiles). Remove one first.`;

type StoredMedia = { attachmentId: string } & Record<string, unknown>;

/** The attachment items in a cell value — a list, or the legacy single object. */
function storedMedia(value: unknown): StoredMedia[] {
  const items: unknown[] = Array.isArray(value) ? value : value ? [value] : [];
  return items.filter(
    (v): v is StoredMedia =>
      typeof v === "object" && v !== null && typeof (v as { attachmentId?: unknown }).attachmentId === "string",
  );
}

type MediaRef = { field: BaseField; row: Attachment };

/**
 * The entry's media as it ACTUALLY exists: one entry per referenced attachment
 * that is a live row, owned by this workspace, with no task/comment parent.
 * Forged, foreign, deleted or task-bound references simply find no row.
 */
async function resolveMedia(
  ctx: ToolContext,
  fields: BaseField[],
  values: Record<string, unknown>,
): Promise<MediaRef[]> {
  const refs = fields.flatMap((field) =>
    storedMedia(values[field.id]).map((item) => ({ field, attachmentId: item.attachmentId })),
  );
  const ids = [...new Set(refs.map((r) => r.attachmentId))];
  if (ids.length === 0) return [];
  const rows = await ctx.prisma.attachment.findMany({
    where: {
      id: { in: ids },
      workspaceId: ctx.connection.workspaceId,
      taskId: null,
      commentId: null,
      deletedAt: null,
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return refs.flatMap((r) => {
    const row = byId.get(r.attachmentId);
    return row ? [{ field: r.field, row }] : [];
  });
}

/** What the model is told about one attachment — every field taken from the ROW. */
const describeRow = (row: Attachment) => ({
  attachmentId: row.id,
  filename: row.name,
  mimeType: row.mimeType,
  sizeBytes: row.sizeBytes,
  url: row.url,
});

/** Strict base64 → bytes. Accepts a `data:<mime>[;params];base64,` prefix and the URL-safe alphabet. */
function decodeBase64(raw: string): Buffer {
  const cleaned = raw
    .replace(/^data:[^,]*;base64,/i, "")
    .replace(/\s+/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  if (cleaned.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new Error("Invalid dataBase64: not valid base64.");
  }
  return Buffer.from(cleaned, "base64");
}

/**
 * Word upload-pipeline errors so they surface with the right MCP code — and keep
 * infrastructure detail (S3 SDK text, scanner endpoints) out of what a model
 * reads. Operators still get the raw reason in the server log.
 */
function describeUploadError(e: { error: string; message: string }): string {
  if (INVALID_FILE_CODES.has(e.error)) return `Invalid file: ${e.message}`;
  if (e.error === "FORBIDDEN") return `Forbidden: ${e.message}`;
  console.warn("[space-media] upload failed", { code: e.error, message: e.message });
  if (e.error === "STORAGE_FAILED") return "Upload failed: the file could not be stored. Try again later.";
  if (e.error === "SCAN_FAILED") return "Upload failed: the virus scanner is unavailable. Try again later.";
  return "Upload failed. Try again later.";
}

// ─── Serialising appends to one entry ──────────────────────────────────────

const entryLocks = new Map<string, Promise<void>>();

/**
 * Run `fn` after every earlier call for the same entry has finished.
 *
 * An append is read-modify-write on one JSON field, and `patchRecord` replaces
 * that field wholesale — so two overlapping appends both read the same list and
 * the second write silently drops the first's file. Assistants routinely issue
 * parallel calls ("attach these three screenshots"), so this is the main path,
 * not an edge case. The slow part (the upload) happens OUTSIDE this lock; only
 * the short read→write→verify runs inside it.
 *
 * In-process on purpose: a database lock would pin a pooled connection while
 * the work inside needs a second one, which can starve the pool under load.
 *
 * ASSUMPTION — one API process. `tellzm-api` runs a single Railway replica
 * (numReplicas = 1), so this serialises every writer. The verify-after-write in
 * `appendInLock` narrows, but does NOT close, the window against a writer in
 * ANOTHER process: it can still overwrite the field between our check and its
 * own write. If the API is ever scaled past one replica, make the append a
 * compare-and-swap on the record's `updatedAt` instead (an `expectedUpdatedAt`
 * option on `patchRecord`, retrying from a fresh read on conflict).
 */
async function withEntryLock<T>(entryId: string, fn: () => Promise<T>): Promise<T> {
  const previous = entryLocks.get(entryId) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => mine);
  entryLocks.set(entryId, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    fireAndForget(tail.then(() => {
      if (entryLocks.get(entryId) === tail) entryLocks.delete(entryId);
    }), "space-media:lock-cleanup");
  }
}

/**
 * Append `added` to the entry's media field. Re-reads the entry INSIDE the lock
 * (so it sees every earlier append), re-checks `maxFiles` against that fresh
 * list, writes, then verifies the write stuck — a writer in another process can
 * still overwrite the field between our write and now, and a retry converges.
 * Returns the entry's values as last read.
 */
async function appendInLock(
  ctx: ToolContext,
  entryId: string,
  field: BaseField,
  added: AttachmentValue,
  max: number,
): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < MAX_APPEND_ATTEMPTS; attempt++) {
    const fresh = await loadEntryInWorkspace(ctx, entryId); // also re-proves tenancy / not deleted
    const existing = storedMedia(fresh.values[field.id]);
    if (existing.some((i) => i.attachmentId === added.attachmentId)) return fresh.values;
    if (existing.length >= max) throw new Error(maxFilesMessage(field, existing.length, max));

    const saved = await recordService.patchRecord(
      ctx.prisma,
      entryId,
      // The same widening the web media cell uses for this exact value.
      { [field.id]: [...existing, added] as unknown as FieldValue },
      { actorId: ctx.connection.userId },
    );
    if ("error" in saved) {
      throw new Error(saved.error === "NOT_FOUND" ? "Entry not found" : `Invalid request: ${saved.message}`);
    }

    const check = await loadEntryInWorkspace(ctx, entryId);
    if (storedMedia(check.values[field.id]).some((i) => i.attachmentId === added.attachmentId)) {
      return check.values;
    }
  }
  throw new Error("The entry is being modified by another request. Try again.");
}

/**
 * Throw away an upload the entry did not take — but ONLY if the entry does not
 * reference it. A failure can surface after the write already landed (a throw in
 * a post-save hook), and deleting the file then would leave the entry pointing
 * at nothing.
 *
 * Returns the entry's values when the entry DOES reference the file (the write
 * landed despite the error, so the file is kept), or null when it was discarded.
 */
async function discardUnlessReferenced(
  ctx: ToolContext,
  entryId: string,
  field: BaseField,
  attachmentId: string,
): Promise<Record<string, unknown> | null> {
  try {
    const current = await loadEntryInWorkspace(ctx, entryId).catch(() => null);
    if (current && storedMedia(current.values[field.id]).some((i) => i.attachmentId === attachmentId)) {
      return current.values;
    }
    await fileUploadService.deleteAttachment(ctx.prisma, ctx.connection.userId, attachmentId);
  } catch {
    // Best effort: an orphaned object is harmless; masking the real error is not.
  }
  return null;
}

export function getSpaceMediaTools(): ToolDefinition[] {
  return [
    {
      name: "add_space_entry_media",
      description:
        "Upload an image or file onto a space entry's media (attachment) field. Give the bytes as `sourceUrl` (the server downloads it) or `dataBase64` (base64 of the file; a data: URL prefix is accepted) — exactly one. The file goes through the workspace upload policy (extension, size, magic-byte check, optional virus scan) and is stored in the workspace's object storage; it is then appended to the field exactly as if uploaded in the web UI, so it renders as a thumbnail. `field` (id or name) is optional when the space has exactly one attachment field. Honours the field's maxFiles (default 10). Safe to call several times in parallel on one entry — every file is kept. Returns the added attachment and the field's media list. Base64 requests are capped at ~5 MB total, so files over ~3.5 MB must go by sourceUrl; sourceUrl must be a public http(s) address (internal and private addresses are refused).",
      requiredScope: "space.write",
      inputSchema: {
        type: "object",
        properties: {
          entryId: { type: "string", description: "The space entry to attach to" },
          field: {
            type: "string",
            description:
              "Attachment field id or name (case-insensitive). Optional when the space has exactly one attachment field.",
          },
          sourceUrl: { type: "string", description: "Public http(s) URL to download the file from. Use this OR dataBase64." },
          dataBase64: { type: "string", description: "The file bytes, base64-encoded. Use this OR sourceUrl." },
          filename: {
            type: "string",
            description:
              "File name with extension (e.g. cat.png). Required with dataBase64; an optional override with sourceUrl.",
          },
        },
        required: ["entryId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entryId = stringArg(args, "entryId");
        if (!entryId) throw new Error("entryId is required");
        const sourceUrl = stringArg(args, "sourceUrl");
        const dataBase64 = stringArg(args, "dataBase64");
        const filename = stringArg(args, "filename");

        if (Boolean(sourceUrl) === Boolean(dataBase64)) {
          throw new Error("Invalid request: provide exactly one of sourceUrl or dataBase64.");
        }
        if (dataBase64 && !filename) throw new Error("filename is required with dataBase64.");
        const bytes = dataBase64 ? decodeBase64(dataBase64) : null;

        // Everything THIS tool can check is checked before a byte is stored. (The
        // record service can still refuse afterwards — e.g. a field the entry's
        // content type does not permit — which is why a failed save cleans up.)
        const entry = await loadEntryInWorkspace(ctx, entryId);
        await assertTableWrite(ctx, entry.tableId, { kind: "edit", entryIds: [entryId] });
        const fields = await spaceFields(ctx.prisma, entry.tableId);
        const field = pickAttachmentField(fields, stringArg(args, "field"));
        const max = maxFilesOf(field);
        const have = storedMedia(entry.values[field.id]).length;
        if (have >= max) throw new Error(maxFilesMessage(field, have, max));

        const target = { kind: "workspace" as const, workspaceId: ctx.connection.workspaceId };
        const uploaded = bytes
          ? await fileUploadService.uploadFromBuffer(ctx.prisma, ctx.connection.userId, target, {
              name: filename!,
              bytes,
            })
          : await fileUploadService.uploadFromUrl(ctx.prisma, ctx.connection.userId, target, {
              sourceUrl: sourceUrl!,
              ...(filename ? { name: filename } : {}),
            });
        if ("error" in uploaded) throw new Error(describeUploadError(uploaded));

        const att = uploaded.data;
        const added: AttachmentValue = {
          attachmentId: att.id,
          url: att.url,
          filename: att.name,
          sizeBytes: att.sizeBytes,
          mimeType: att.mimeType,
        };

        let finalValues: Record<string, unknown>;
        try {
          finalValues = await withEntryLock(entryId, () => appendInLock(ctx, entryId, field, added, max));
        } catch (err) {
          const landed = await discardUnlessReferenced(ctx, entryId, field, att.id);
          if (!landed) throw err;
          // The write went through and the entry holds the file; something after
          // it (a hook, an event) threw. Reporting failure would invite the model
          // to retry and attach a duplicate, so report what is actually true.
          console.warn("[space-media] append landed despite an error", {
            entryId, err: err instanceof Error ? err.message : String(err),
          });
          finalValues = landed;
        }

        // Report what now exists, from the rows — not the stored values, which a
        // forged item would otherwise reach the model through.
        const media = await resolveMedia(ctx, [field], finalValues);
        return {
          entryId,
          field: { id: field.id, name: field.name },
          added: { attachmentId: att.id, filename: att.name, mimeType: att.mimeType, sizeBytes: att.sizeBytes, url: att.url },
          media: media.map((m) => describeRow(m.row)),
        };
      },
    },

    {
      name: "get_space_entry_media",
      description:
        "List the files and images attached to a space entry's media (attachment) field(s), with filename, type, size and public URL. Set `inline: true` to ALSO receive the images themselves as image content you can look at (png/jpeg/gif/webp; up to 4 images of up to 3.75 MB each per call — larger or non-image files stay URL-only, with a note saying why). Inline images are only delivered on a direct call, not inside batch/query. `field` limits to one field; `attachmentId` fetches a single file. URLs are unguessable but public: anyone holding one can open the file.",
      requiredScope: "space.read",
      inputSchema: {
        type: "object",
        properties: {
          entryId: { type: "string", description: "The space entry to read media from" },
          field: { type: "string", description: "Only this attachment field (id or name). Default: all attachment fields." },
          attachmentId: { type: "string", description: "Only this one attachment (must be on the entry)." },
          inline: {
            type: "boolean",
            description: "Also return the images themselves as image content (default false: metadata + URLs only).",
          },
        },
        required: ["entryId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entryId = stringArg(args, "entryId");
        if (!entryId) throw new Error("entryId is required");
        const attachmentId = stringArg(args, "attachmentId");
        const inline = boolArg(args, "inline") ?? false;

        const entry = await assertEntryReadable(ctx, entryId);
        const fields = await spaceFields(ctx.prisma, entry.tableId);
        const wantedField = stringArg(args, "field");
        const targets = wantedField ? [pickAttachmentField(fields, wantedField)] : fields.filter(isAttachmentField);

        let media = await resolveMedia(ctx, targets, entry.values);
        if (attachmentId) {
          media = media.filter((m) => m.row.id === attachmentId);
          if (media.length === 0) throw new Error("Attachment not found on this entry");
        }

        const images: McpImage[] = [];
        let inlineBytes = 0;
        const items: Array<Record<string, unknown>> = [];

        for (const { field, row } of media) {
          const isImage = INLINE_IMAGE_MIMES.has(row.mimeType);
          let inlined = false;
          let note: string | undefined;

          if (inline) {
            if (!isImage) {
              note = "Not an image — only png/jpeg/gif/webp can be returned inline; use the url.";
            } else if (ctx.canReturnImages === false) {
              note = "Inline images are only returned on a direct call, not inside batch/query — call get_space_entry_media directly, or use the url.";
            } else if (row.sizeBytes > MAX_INLINE_IMAGE_BYTES) {
              note = "Too large to return inline (over 3.75 MB) — use the url.";
            } else if (images.length >= MAX_INLINE_IMAGES) {
              note = `Not inlined: more than ${MAX_INLINE_IMAGES} images requested — pass attachmentId to fetch the rest.`;
            } else if (inlineBytes + row.sizeBytes > MAX_INLINE_TOTAL_BYTES) {
              note = "Not inlined: the total inline size limit for one call was reached — pass attachmentId for the rest.";
            } else {
              // `maxBytes` makes the store refuse an over-size object BEFORE
              // buffering it — the row's size is only a claim (a BYO bucket object
              // can be replaced after upload), and reading first would allocate it.
              const stored = await fileUploadService.readAttachmentBytes(ctx.prisma, row, {
                maxBytes: MAX_INLINE_IMAGE_BYTES,
              });
              if (!stored) {
                note = "Image bytes are unavailable right now — use the url.";
              } else if (stored.body.length > MAX_INLINE_IMAGE_BYTES) {
                // Defence in depth for a store that cannot report length up front.
                note = "Too large to return inline (over 3.75 MB) — use the url.";
              } else {
                // Judge the bytes in hand, not the row: what we label an image must be one.
                const mime = fileUploadService.detectImageMime(stored.body);
                if (!mime || !INLINE_IMAGE_MIMES.has(mime)) {
                  note = "The stored bytes are not a recognised image — use the url.";
                } else {
                  images.push({ data: stored.body.toString("base64"), mimeType: mime });
                  inlineBytes += stored.body.length;
                  inlined = true;
                }
              }
            }
          }

          items.push({
            field: { id: field.id, name: field.name },
            ...describeRow(row),
            isImage,
            inlined,
            ...(note ? { note } : {}),
          });
        }

        return withImages({ entryId, media: items, imageBlocks: images.length }, images);
      },
    },
  ];
}
