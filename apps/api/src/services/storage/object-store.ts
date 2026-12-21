/**
 * Object-store abstraction: one S3-compatible provider (MinIO by default) and
 * a local-disk provider. Callers pick a StorageConfig (per-workspace BYO →
 * system default → disk) and use put/get/delete without caring which.
 */

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import type { WorkspaceFileSettings } from "@prisma/client";
import { join, resolve as resolvePath, dirname } from "node:path";
import { guardedAgents } from "../../lib/safe-fetch.js";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, rename, rm, unlink, stat } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import type { Readable } from "node:stream";
import { decryptString } from "../../lib/crypto.js";

/** Root for locally stored uploads. Inside the container `/app` is a bind
 *  mount, so the default persists across restarts without a new volume. */
export const LOCAL_UPLOAD_DIR = process.env["LOCAL_UPLOAD_DIR"] ?? "/app/uploads";

/** Resolve a storage key under `root` (default LOCAL_UPLOAD_DIR), refusing
 *  anything that escapes it. */
export function resolveLocalPath(key: string, root: string = LOCAL_UPLOAD_DIR): string | null {
  const base = resolvePath(root);
  const full = resolvePath(join(base, key));
  return full === base || full.startsWith(`${base}/`) ? full : null;
}

export type StorageConfig =
  | {
      kind: "s3";
      endpoint: string | null;
      region: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      forcePathStyle: boolean;
      publicBaseUrl: string | null;
      /** A workspace typed this endpoint in. The operator's own (STORAGE_S3_*) may be inside the network. */
      guardEndpoint: boolean;
    }
  | { kind: "disk"; root: string };

export type PutInput = {
  key: string;
  body: Buffer;
  contentType: string;
  contentDisposition?: string;
};

/** System-default S3 (MinIO) config from STORAGE_S3_*; null when unconfigured. */
export function systemDefaultConfig(): StorageConfig | null {
  const bucket = process.env["STORAGE_S3_BUCKET"];
  if (!bucket) return null;
  const pathStyle = process.env["STORAGE_S3_FORCE_PATH_STYLE"];
  return {
    kind: "s3",
    endpoint: process.env["STORAGE_S3_ENDPOINT"] || null,
    region: process.env["STORAGE_S3_REGION"] || "us-east-1",
    bucket,
    accessKeyId: process.env["STORAGE_S3_ACCESS_KEY_ID"] ?? "",
    secretAccessKey: process.env["STORAGE_S3_SECRET_ACCESS_KEY"] ?? "",
    forcePathStyle: pathStyle === undefined || pathStyle === "" ? true : pathStyle !== "false",
    publicBaseUrl: process.env["FILE_PUBLIC_BASE_URL"] || null,
    guardEndpoint: false,
  };
}

export function diskConfig(root?: string): StorageConfig {
  return { kind: "disk", root: root ?? LOCAL_UPLOAD_DIR };
}

/** Per-workspace BYO settings row → s3 config (secret decrypted in memory). */
export function s3ConfigFromSettings(settings: WorkspaceFileSettings): StorageConfig {
  const secretKey = process.env["ENCRYPTION_KEY"];
  if (!secretKey) throw new Error("ENCRYPTION_KEY not configured");
  const secret = settings.s3SecretAccessKey.startsWith("enc:")
    ? decryptString(settings.s3SecretAccessKey, secretKey)
    : settings.s3SecretAccessKey;
  return {
    kind: "s3",
    endpoint: settings.s3Endpoint,
    region: settings.s3Region,
    bucket: settings.s3Bucket,
    accessKeyId: settings.s3AccessKeyId,
    secretAccessKey: secret,
    forcePathStyle: settings.s3UsePathStyle,
    publicBaseUrl: settings.publicBaseUrl,
    guardEndpoint: true,
  };
}

type S3Config = Extract<StorageConfig, { kind: "s3" }>;

function s3Client(cfg: S3Config): S3Client {
  const clientOpts = {
    region: cfg.region,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    forcePathStyle: cfg.forcePathStyle,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  };
  if (!cfg.guardEndpoint) return new S3Client(clientOpts);
  return new S3Client({ ...clientOpts, requestHandler: guardedAgents(cfg.endpoint) });
}

function isAbsent(err: unknown): boolean {
  const e = err as { name?: string; Code?: string; code?: string } | null;
  return [e?.name, e?.Code, e?.code].some(
    (n) => n === "NoSuchKey" || n === "NotFound" || n === "ENOENT",
  );
}

export async function putObject(cfg: StorageConfig, input: PutInput): Promise<void> {
  if (cfg.kind === "disk") {
    const full = resolveLocalPath(input.key, cfg.root);
    if (!full) throw new Error("Refusing to write outside the upload directory");
    await mkdir(dirname(full), { recursive: true });
    // In one step: two writers at once would leave a file made of both, and a
    // reader would get half of one.
    const half = `${full}.${randomUUID()}.part`;
    try {
      await writeFile(half, input.body);
      await rename(half, full);
    } catch (err) {
      await rm(half, { force: true });
      throw err;
    }
    return;
  }
  await s3Client(cfg).send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: input.key,
      Body: input.body,
      ContentType: input.contentType,
      ...(input.contentDisposition ? { ContentDisposition: input.contentDisposition } : {}),
    }),
  );
}

export type PutStreamInput = {
  key: string;
  body: Readable;
  contentType: string;
};

/**
 * Write a stream to the store without buffering it whole in memory — the
 * bytes flow from the caller's stream straight into the S3 PUT or the disk
 * file (spec 078 T130: the data-export archive is streamed, never built in
 * memory). For S3 the bytes pass through a temporary file, see below.
 */
export async function putObjectStream(cfg: StorageConfig, input: PutStreamInput): Promise<void> {
  if (cfg.kind === "disk") {
    const full = resolveLocalPath(input.key, cfg.root);
    if (!full) throw new Error("Refusing to write outside the upload directory");
    await mkdir(dirname(full), { recursive: true });
    await pipeline(input.body, createWriteStream(full));
    return;
  }
  // An S3 PUT needs the length up front: handing the SDK a stream of unknown
  // length fails against a real store ("Invalid value undefined for header
  // x-amz-decoded-content-length" — measured against MinIO, 2026-12-12). The
  // stream is therefore spooled to a temporary file first and sent from
  // there with its size; memory use stays flat either way.
  const spool = join(tmpdir(), `put-stream-${randomUUID()}`);
  try {
    await pipeline(input.body, createWriteStream(spool));
    const { size } = await stat(spool);
    await s3Client(cfg).send(
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: input.key,
        Body: createReadStream(spool),
        ContentLength: size,
        ContentType: input.contentType,
      }),
    );
  } finally {
    await unlink(spool).catch(() => undefined);
  }
}

/**
 * Read an object as a stream (the download path for data-export archives).
 * Returns null when the object is absent. The stream must be consumed or
 * destroyed by the caller.
 */
export async function getObjectStream(cfg: StorageConfig, key: string): Promise<Readable | null> {
  if (cfg.kind === "disk") {
    const full = resolveLocalPath(key, cfg.root);
    if (!full) return null;
    try {
      await stat(full);
    } catch {
      return null;
    }
    return createReadStream(full);
  }
  try {
    const res = await s3Client(cfg).send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
    if (!res.Body) return null;
    return res.Body as Readable;
  } catch (err) {
    if (isAbsent(err)) return null;
    throw err;
  }
}

/** Thrown by `getObject` when the object is larger than the caller's `maxBytes`. */export class ObjectTooLargeError extends Error {
  constructor(readonly size: number, readonly maxBytes: number) {
    super(`object is ${size} bytes, over the ${maxBytes}-byte limit`);
    this.name = "ObjectTooLargeError";
  }
}

/**
 * Read an object into memory. `maxBytes` (optional) makes the size check happen
 * BEFORE the body is buffered, from the store's own declared length — so a
 * caller that only wants small objects is never made to allocate a huge one
 * (e.g. a BYO bucket object replaced after upload). Without it the whole object
 * is read, as before.
 */
export async function getObject(
  cfg: StorageConfig,
  key: string,
  opts?: { maxBytes?: number },
): Promise<{ body: Buffer; contentType: string | null } | null> {
  const maxBytes = opts?.maxBytes;
  if (cfg.kind === "disk") {
    const full = resolveLocalPath(key, cfg.root);
    if (!full) return null;
    try {
      if (maxBytes !== undefined) {
        const { size } = await stat(full);
        if (size > maxBytes) throw new ObjectTooLargeError(size, maxBytes);
      }
      return { body: await readFile(full), contentType: null };
    } catch (err) {
      if (isAbsent(err)) return null;
      throw err;
    }
  }
  try {
    const res = await s3Client(cfg).send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
    if (!res.Body) return null;
    if (maxBytes !== undefined && typeof res.ContentLength === "number" && res.ContentLength > maxBytes) {
      // Release the connection without reading the body.
      (res.Body as { destroy?: () => void }).destroy?.();
      throw new ObjectTooLargeError(res.ContentLength, maxBytes);
    }
    const bytes = await res.Body.transformToByteArray();
    return { body: Buffer.from(bytes), contentType: res.ContentType ?? null };
  } catch (err) {
    if (isAbsent(err)) return null;
    throw err;
  }
}

/** Best-effort: an absent object (or any delete failure) is not an error. */
export async function deleteObject(cfg: StorageConfig, key: string): Promise<void> {
  try {
    if (cfg.kind === "disk") {
      const full = resolveLocalPath(key, cfg.root);
      if (full) await unlink(full);
      return;
    }
    await s3Client(cfg).send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
  } catch {
    /* best-effort */
  }
}
