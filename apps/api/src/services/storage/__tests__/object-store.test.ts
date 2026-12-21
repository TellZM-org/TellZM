import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { prisma } from "../../../__tests__/setup.js";
import { encryptString } from "../../../lib/crypto.js";
import {
  systemDefaultConfig,
  diskConfig,
  s3ConfigFromSettings,
  putObject,
  getObject,
  deleteObject,
  ObjectTooLargeError,
} from "../object-store.js";

const ENV_KEYS = [
  "STORAGE_S3_ENDPOINT",
  "STORAGE_S3_REGION",
  "STORAGE_S3_BUCKET",
  "STORAGE_S3_ACCESS_KEY_ID",
  "STORAGE_S3_SECRET_ACCESS_KEY",
  "STORAGE_S3_FORCE_PATH_STYLE",
  "FILE_PUBLIC_BASE_URL",
] as const;

describe("systemDefaultConfig", () => {
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("returns null when STORAGE_S3_BUCKET is unset", () => {
    delete process.env["STORAGE_S3_BUCKET"];
    expect(systemDefaultConfig()).toBeNull();
  });

  it("returns an s3 config with forcePathStyle defaulting true when env is set", () => {
    process.env["STORAGE_S3_BUCKET"] = "tellzm-uploads";
    process.env["STORAGE_S3_ENDPOINT"] = "http://minio:9000";
    process.env["STORAGE_S3_ACCESS_KEY_ID"] = "ak";
    process.env["STORAGE_S3_SECRET_ACCESS_KEY"] = "sk";
    delete process.env["STORAGE_S3_FORCE_PATH_STYLE"];
    delete process.env["STORAGE_S3_REGION"];
    const cfg = systemDefaultConfig();
    expect(cfg).toMatchObject({
      kind: "s3",
      endpoint: "http://minio:9000",
      bucket: "tellzm-uploads",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      forcePathStyle: true,
    });
  });
});

describe("s3ConfigFromSettings", () => {
  it("decrypts the secret and sets forcePathStyle/endpoint/bucket from the row", async () => {
    const prev = process.env["ENCRYPTION_KEY"];
    const key = "ab".repeat(32);
    process.env["ENCRYPTION_KEY"] = key;
    try {
      await run(key);
    } finally {
      if (prev === undefined) delete process.env["ENCRYPTION_KEY"];
      else process.env["ENCRYPTION_KEY"] = prev;
    }
  });
});

async function run(key: string) {
  {
    const company = await prisma.company.create({ data: { name: "C", slug: "os-c" } });
    const ws = await prisma.workspace.create({
      data: { name: "W", slug: "os-w", companyId: company.id },
    });
    const row = await prisma.workspaceFileSettings.create({
      data: {
        workspaceId: ws.id,
        s3Endpoint: "https://s3.example.com",
        s3Region: "eu-west-1",
        s3Bucket: "byo-bucket",
        s3AccessKeyId: "AKIA",
        s3SecretAccessKey: encryptString("plain-secret", key),
        s3UsePathStyle: true,
        publicBaseUrl: "https://cdn.example.com",
      },
    });
    const cfg = s3ConfigFromSettings(row);
    expect(cfg).toEqual({
      kind: "s3",
      endpoint: "https://s3.example.com",
      region: "eu-west-1",
      bucket: "byo-bucket",
      accessKeyId: "AKIA",
      secretAccessKey: "plain-secret",
      forcePathStyle: true,
      publicBaseUrl: "https://cdn.example.com",
      guardEndpoint: true,
    });
  }
}

describe("disk provider", () => {
  it("putObject→getObject round-trips, then deleteObject removes it", async () => {
    const root = await mkdtemp(join(tmpdir(), "objstore-"));
    try {
      const cfg = diskConfig(root);
      await putObject(cfg, { key: "ws1/a.txt", body: Buffer.from("hello"), contentType: "text/plain" });
      const got = await getObject(cfg, "ws1/a.txt");
      expect(got?.body.toString()).toBe("hello");
      await deleteObject(cfg, "ws1/a.txt");
      expect(await getObject(cfg, "ws1/a.txt")).toBeNull();
      await expect(deleteObject(cfg, "ws1/a.txt")).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("getObject returns null for a missing key", async () => {
    const root = await mkdtemp(join(tmpdir(), "objstore-"));
    try {
      expect(await getObject(diskConfig(root), "nope/missing.bin")).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses keys that escape the root", async () => {
    const root = await mkdtemp(join(tmpdir(), "objstore-"));
    try {
      const cfg = diskConfig(root);
      await expect(
        putObject(cfg, { key: "../evil.txt", body: Buffer.from("x"), contentType: "text/plain" }),
      ).rejects.toThrow();
      expect(await getObject(cfg, "../evil.txt")).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("s3 provider", () => {
  afterEach(() => vi.restoreAllMocks());

  const cfg = {
    kind: "s3" as const,
    endpoint: "http://minio:9000",
    region: "us-east-1",
    bucket: "b",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    forcePathStyle: true,
    publicBaseUrl: null,
    guardEndpoint: false,
  };

  it("getObject returns null on S3 NoSuchKey", async () => {
    vi.spyOn(S3Client.prototype, "send").mockRejectedValue({ name: "NoSuchKey" } as never);
    expect(await getObject(cfg, "k")).toBeNull();
  });

  it("getObject returns body and contentType on success", async () => {
    vi.spyOn(S3Client.prototype, "send").mockResolvedValue({
      Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) },
      ContentType: "image/png",
    } as never);
    const got = await getObject(cfg, "k");
    expect(got?.body).toEqual(Buffer.from([1, 2, 3]));
    expect(got?.contentType).toBe("image/png");
  });

  it("deleteObject swallows errors (best-effort)", async () => {
    vi.spyOn(S3Client.prototype, "send").mockRejectedValue(new Error("boom") as never);
    await expect(deleteObject(cfg, "k")).resolves.toBeUndefined();
  });

  describe("maxBytes — refuse an over-size object BEFORE buffering it", () => {
    it("rejects on the declared ContentLength without ever reading the body", async () => {
      const transform = vi.fn(async () => new Uint8Array(10));
      const destroy = vi.fn();
      vi.spyOn(S3Client.prototype, "send").mockResolvedValue({
        Body: { transformToByteArray: transform, destroy },
        ContentLength: 50_000_000,
        ContentType: "image/png",
      } as never);

      const err = await getObject(cfg, "k", { maxBytes: 1_000_000 }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ObjectTooLargeError);
      expect(err).toMatchObject({ size: 50_000_000, maxBytes: 1_000_000 });
      expect(transform).not.toHaveBeenCalled(); // never allocated
      expect(destroy).toHaveBeenCalledTimes(1); // connection released
    });

    it("reads normally when the object is within the limit (and at exactly the limit)", async () => {
      vi.spyOn(S3Client.prototype, "send").mockResolvedValue({
        Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) },
        ContentLength: 3,
      } as never);
      expect((await getObject(cfg, "k", { maxBytes: 1000 }))?.body).toEqual(Buffer.from([1, 2, 3]));
      expect((await getObject(cfg, "k", { maxBytes: 3 }))?.body).toEqual(Buffer.from([1, 2, 3]));
    });

    it("without maxBytes behaviour is unchanged, however large the object claims to be", async () => {
      vi.spyOn(S3Client.prototype, "send").mockResolvedValue({
        Body: { transformToByteArray: async () => new Uint8Array([9]) },
        ContentLength: 999_999_999,
      } as never);
      expect((await getObject(cfg, "k"))?.body).toEqual(Buffer.from([9]));
    });

    it("a store that does not report ContentLength falls through to a normal read", async () => {
      vi.spyOn(S3Client.prototype, "send").mockResolvedValue({
        Body: { transformToByteArray: async () => new Uint8Array([7]) },
      } as never);
      expect((await getObject(cfg, "k", { maxBytes: 1 }))?.body).toEqual(Buffer.from([7]));
    });

    it("an absent object is still null, not a size error", async () => {
      vi.spyOn(S3Client.prototype, "send").mockRejectedValue({ name: "NoSuchKey" } as never);
      expect(await getObject(cfg, "k", { maxBytes: 10 })).toBeNull();
    });
  });
});

describe("disk provider — maxBytes", () => {
  it("rejects a file over the limit and reads one within it", async () => {
    const root = await mkdtemp(join(tmpdir(), "objstore-"));
    try {
      const cfg = diskConfig(root);
      await putObject(cfg, { key: "ws1/big.bin", body: Buffer.alloc(2048), contentType: "application/octet-stream" });

      await expect(getObject(cfg, "ws1/big.bin", { maxBytes: 1024 })).rejects.toBeInstanceOf(ObjectTooLargeError);
      expect((await getObject(cfg, "ws1/big.bin", { maxBytes: 2048 }))?.body.length).toBe(2048);
      expect((await getObject(cfg, "ws1/big.bin"))?.body.length).toBe(2048);
      expect(await getObject(cfg, "ws1/absent.bin", { maxBytes: 10 })).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
