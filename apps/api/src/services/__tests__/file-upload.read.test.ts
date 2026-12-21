import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";

vi.mock("../storage/object-store.js", async (orig) => {
  const actual = await orig<typeof import("../storage/object-store.js")>();
  return {
    ...actual,
    systemDefaultConfig: vi.fn(),
    s3ConfigFromSettings: vi.fn(),
    getObject: vi.fn(),
  };
});

import * as store from "../storage/object-store.js";
import { readAttachmentBytes, detectImageMime } from "../file-upload.service.js";

const SYS_CFG = {
  kind: "s3", endpoint: "http://minio:9000", region: "us-east-1", bucket: "sys", guardEndpoint: false,
  accessKeyId: "a", secretAccessKey: "b", forcePathStyle: true, publicBaseUrl: null,
} as const;
const BYO_CFG = { ...SYS_CFG, bucket: "byo" } as const;
const BYTES = Buffer.from("png-bytes");

describe("readAttachmentBytes — routes by storageKey prefix", () => {
  let workspaceId: string;

  beforeEach(async () => {
    vi.mocked(store.getObject).mockReset();
    vi.mocked(store.systemDefaultConfig).mockReset();
    vi.mocked(store.s3ConfigFromSettings).mockReset();
    const sfx = Math.random().toString(36).slice(2, 10);
    const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx}` } });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-${sfx}`, companyId: company.id, updatedAt: new Date() },
    });
    workspaceId = ws.id;
  });

  it("sys: reads the key (prefix stripped) from the system store", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    vi.mocked(store.getObject).mockResolvedValue({ body: BYTES, contentType: "image/png" });

    const out = await readAttachmentBytes(prisma, { storageKey: "sys:ws1/abc.png", workspaceId });

    expect(out?.body).toEqual(BYTES);
    expect(store.getObject).toHaveBeenCalledWith(SYS_CFG, "ws1/abc.png");
  });

  it("sys: with no system store configured → null (cannot read), no throw", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(null);
    const out = await readAttachmentBytes(prisma, { storageKey: "sys:ws1/abc.png", workspaceId });
    expect(out).toBeNull();
    expect(store.getObject).not.toHaveBeenCalled();
  });

  it("local: reads the key (prefix stripped) from the disk store", async () => {
    vi.mocked(store.getObject).mockResolvedValue({ body: BYTES, contentType: null });

    const out = await readAttachmentBytes(prisma, { storageKey: "local:ws1/abc.png", workspaceId });

    expect(out?.body).toEqual(BYTES);
    const [cfg, key] = vi.mocked(store.getObject).mock.calls[0]!;
    expect((cfg as { kind: string }).kind).toBe("disk");
    expect(key).toBe("ws1/abc.png");
  });

  it("bare key reads from the workspace's own BYO bucket", async () => {
    await prisma.workspaceFileSettings.create({
      data: {
        workspaceId, s3Endpoint: "https://s3.example.com", s3Region: "eu-west-1",
        s3Bucket: "byo-bucket", s3AccessKeyId: "AKIA", s3SecretAccessKey: "x", s3UsePathStyle: true,
      },
    });
    vi.mocked(store.s3ConfigFromSettings).mockReturnValue(BYO_CFG);
    vi.mocked(store.getObject).mockResolvedValue({ body: BYTES, contentType: "image/png" });

    const out = await readAttachmentBytes(prisma, { storageKey: "ws1/abc.png", workspaceId });

    expect(out?.body).toEqual(BYTES);
    expect(store.getObject).toHaveBeenCalledWith(BYO_CFG, "ws1/abc.png");
  });

  it("bare key but the workspace has no BYO settings → null", async () => {
    const out = await readAttachmentBytes(prisma, { storageKey: "ws1/abc.png", workspaceId });
    expect(out).toBeNull();
    expect(store.getObject).not.toHaveBeenCalled();
  });

  it("no storageKey (legacy/absent row) → null", async () => {
    expect(await readAttachmentBytes(prisma, { storageKey: null, workspaceId })).toBeNull();
  });

  it("maxBytes is passed to the store — and ONLY when given, so un-bounded callers are unchanged", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    vi.mocked(store.getObject).mockResolvedValue({ body: BYTES, contentType: null });

    await readAttachmentBytes(prisma, { storageKey: "sys:ws1/abc.png", workspaceId }, { maxBytes: 1234 });
    expect(store.getObject).toHaveBeenLastCalledWith(SYS_CFG, "ws1/abc.png", { maxBytes: 1234 });

    await readAttachmentBytes(prisma, { storageKey: "sys:ws1/abc.png", workspaceId });
    expect(store.getObject).toHaveBeenLastCalledWith(SYS_CFG, "ws1/abc.png"); // exactly two args
  });

  it("an object over maxBytes (the store throws ObjectTooLargeError) → null, not a throw", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    vi.mocked(store.getObject).mockRejectedValue(new store.ObjectTooLargeError(9_000_000, 1000));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      readAttachmentBytes(prisma, { storageKey: "sys:ws1/abc.png", workspaceId }, { maxBytes: 1000 }),
    ).resolves.toBeNull();
    warn.mockRestore();
  });

  it("a store that REJECTS (MinIO down, AccessDenied, timeout) → null, never a throw — sys:", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    vi.mocked(store.getObject).mockRejectedValue(new Error("connect ECONNREFUSED minio:9000"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      readAttachmentBytes(prisma, { storageKey: "sys:ws1/abc.png", workspaceId }),
    ).resolves.toBeNull();
    // Operators still see it — and the log carries no storage key (it embeds the workspace id).
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls[0])).not.toContain("ws1/abc.png");
    warn.mockRestore();
  });

  it("a rejecting store → null for local: and BYO keys too", async () => {
    vi.mocked(store.getObject).mockRejectedValue(new Error("EACCES"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await readAttachmentBytes(prisma, { storageKey: "local:ws1/abc.png", workspaceId })).toBeNull();

    await prisma.workspaceFileSettings.create({
      data: {
        workspaceId, s3Endpoint: "https://s3.example.com", s3Region: "eu-west-1",
        s3Bucket: "byo-bucket", s3AccessKeyId: "AKIA", s3SecretAccessKey: "x", s3UsePathStyle: true,
      },
    });
    vi.mocked(store.s3ConfigFromSettings).mockReturnValue(BYO_CFG);
    expect(await readAttachmentBytes(prisma, { storageKey: "ws1/abc.png", workspaceId })).toBeNull();
    warn.mockRestore();
  });

  it("BYO credentials that cannot be built (bad/missing ENCRYPTION_KEY) → null, not a throw", async () => {
    await prisma.workspaceFileSettings.create({
      data: {
        workspaceId, s3Endpoint: "https://s3.example.com", s3Region: "eu-west-1",
        s3Bucket: "byo-bucket", s3AccessKeyId: "AKIA", s3SecretAccessKey: "enc:garbage", s3UsePathStyle: true,
      },
    });
    vi.mocked(store.s3ConfigFromSettings).mockImplementation(() => {
      throw new Error("ENCRYPTION_KEY not configured");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await readAttachmentBytes(prisma, { storageKey: "ws1/abc.png", workspaceId })).toBeNull();
    warn.mockRestore();
  });

  it("object absent in the store → null (not a throw)", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    vi.mocked(store.getObject).mockResolvedValue(null);
    expect(
      await readAttachmentBytes(prisma, { storageKey: "sys:ws1/gone.png", workspaceId }),
    ).toBeNull();
  });
});

describe("detectImageMime — what the BYTES are, not what a row claims", () => {
  const bytes = (...b: number[]) => Uint8Array.from(b);

  it.each([
    ["png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0), "image/png"],
    ["jpeg", bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10), "image/jpeg"],
    ["gif", bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61), "image/gif"],
    ["webp", bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50), "image/webp"],
  ])("recognises %s", (_n, b, mime) => {
    expect(detectImageMime(b)).toBe(mime);
  });

  it("is null for non-images, including formats the upload sniffer knows but that are not images", () => {
    expect(detectImageMime(Buffer.from("%PDF-1.4 hello"))).toBeNull(); // pdf
    expect(detectImageMime(bytes(0x50, 0x4b, 0x03, 0x04, 0, 0))).toBeNull(); // zip/docx
    expect(detectImageMime(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull(); // svg is never inlined
    expect(detectImageMime(Buffer.from("plain text"))).toBeNull();
    expect(detectImageMime(new Uint8Array())).toBeNull();
  });
});
