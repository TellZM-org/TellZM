import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";

vi.mock("../storage/object-store.js", async (orig) => {
  const actual = await orig<typeof import("../storage/object-store.js")>();
  return {
    ...actual,
    systemDefaultConfig: vi.fn(),
    s3ConfigFromSettings: vi.fn(),
    putObject: vi.fn(async () => undefined),
    deleteObject: vi.fn(async () => undefined),
  };
});

vi.mock("../../lib/safe-fetch.js", async (orig) => {
  const actual = await orig<typeof import("../../lib/safe-fetch.js")>();
  return { ...actual, safeFetchBytes: vi.fn() };
});

import * as store from "../storage/object-store.js";
import * as safeFetch from "../../lib/safe-fetch.js";
import { uploadFromBuffer, uploadFromUrl, deleteAttachment } from "../file-upload.service.js";
import { setEditionPorts } from "../../edition/registry.js";
import type { FilesPort } from "../../edition/ports.js";

/** An edition that writes complete addresses into content, as the hosted service does. */
const completeAddresses: FilesPort = {
  storesPaths: false,
  uploadBase: (requestBase) => requestBase ?? process.env["FILE_PUBLIC_BASE_URL"] ?? "",
};

const SYS_CFG = {
  kind: "s3", endpoint: "http://minio:9000", region: "us-east-1", bucket: "sys",
  accessKeyId: "a", secretAccessKey: "b", forcePathStyle: true, publicBaseUrl: null, guardEndpoint: false,
} as const;
const BYO_CFG = { ...SYS_CFG, bucket: "byo" } as const;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("attachments through the object store", () => {
  let userId: string;
  let workspaceId: string;
  const savedBase = process.env["FILE_PUBLIC_BASE_URL"];

  beforeEach(async () => {
    setEditionPorts({ files: completeAddresses }, "cloud");
    vi.mocked(store.putObject).mockClear();
    vi.mocked(store.deleteObject).mockClear();
    vi.mocked(safeFetch.safeFetchBytes).mockReset();
    process.env["FILE_PUBLIC_BASE_URL"] = "https://api.test";
    const sfx = Math.random().toString(36).slice(2, 10);
    const user = await prisma.user.create({
      data: { clerkId: `c_${sfx}`, email: `u${sfx}@local`, name: "U", updatedAt: new Date() },
    });
    userId = user.id;
    const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx}` } });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-${sfx}`, companyId: company.id, updatedAt: new Date() },
    });
    workspaceId = ws.id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role: "OWNER" } });
  });

  afterEach(() => {
    if (savedBase === undefined) delete process.env["FILE_PUBLIC_BASE_URL"];
    else process.env["FILE_PUBLIC_BASE_URL"] = savedBase;
  });

  async function upload() {
    return uploadFromBuffer(prisma, userId, { kind: "workspace", workspaceId }, { name: "a.png", bytes: PNG });
  }

  async function addByo() {
    await prisma.workspaceFileSettings.create({
      data: {
        workspaceId, s3Endpoint: "https://s3.example.com", s3Region: "eu-west-1",
        s3Bucket: "byo-bucket", s3AccessKeyId: "AKIA", s3SecretAccessKey: "x",
        s3UsePathStyle: true, publicBaseUrl: "https://cdn.example.com",
      },
    });
    vi.mocked(store.s3ConfigFromSettings).mockReturnValue(BYO_CFG);
  }

  it("a scanner gets the file under its name, and only where the server may send it", async () => {
    let received = "";
    const scanner = http.createServer((request, response) => {
      request.on("data", (part: Buffer) => (received += part.toString("latin1")));
      request.on("end", () => response.end('{"infected":true}'));
    });
    await new Promise<void>((listening) => scanner.listen(0, "127.0.0.1", listening));
    await addByo();
    const scannerUrl = `http://localhost:${(scanner.address() as AddressInfo).port}/scan`;
    await prisma.workspaceFileSettings.update({ where: { workspaceId }, data: { scannerUrl } });
    const name = 'a"\r\nX-Planted: 1\r\n\r\n.png';
    const send = () => uploadFromBuffer(prisma, userId, { kind: "workspace", workspaceId }, { name, bytes: PNG });
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // The answer says nothing about what is behind the address.
      expect(await send()).toEqual({ error: "SCAN_FAILED", message: "The file scanner did not answer" });
      expect(received).toBe("");
      vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "localhost");
      expect(await send()).toMatchObject({ error: "VIRUS_DETECTED" });
      expect(received).toContain('name="file"; filename="a%22%0D%0AX-Planted: 1%0D%0A%0D%0A.png"');
      expect(received).toContain(PNG.toString("latin1"));
    } finally {
      vi.unstubAllEnvs();
      vi.mocked(console.error).mockRestore();
      await new Promise((closed) => scanner.close(closed));
    }
  });

  it("system default: putObject with <ws>/<hex>.png, sys: storageKey, absolute /uploads url", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    const res = await upload();
    if (!("data" in res)) throw new Error(JSON.stringify(res));
    const call = vi.mocked(store.putObject).mock.calls[0]!;
    expect(call[0]).toBe(SYS_CFG);
    const key = call[1].key;
    expect(key).toMatch(new RegExp(`^${workspaceId}/[0-9a-f]{32}\\.png$`));
    expect(res.data.url).toBe(`https://api.test/uploads/${key}`);
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: res.data.id } });
    expect(row.storageKey).toBe(`sys:${key}`);
  });

  it("uploadFromUrl-style call without request host still yields an absolute url", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    const res = await upload(); // no publicBaseUrl, as uploadFromUrl without one
    if (!("data" in res)) throw new Error(JSON.stringify(res));
    expect(res.data.url.startsWith("https://api.test/uploads/")).toBe(true);
  });

  const fetchedPng = () => ({
    ok: true as const, bytes: PNG, contentType: "image/png", finalUrl: "https://example.com/pic.png",
  });

  it("uploadFromUrl with a stubbed fetch and no host persists an absolute FILE_PUBLIC_BASE_URL url", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    vi.mocked(safeFetch.safeFetchBytes).mockResolvedValue(fetchedPng());
    const res = await uploadFromUrl(
      prisma, userId, { kind: "workspace", workspaceId },
      { sourceUrl: "https://example.com/pic.png" },
    );
    if (!("data" in res)) throw new Error(JSON.stringify(res));
    const key = vi.mocked(store.putObject).mock.calls[0]![1].key;
    expect(res.data.url).toBe(`https://api.test/uploads/${key}`);
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: res.data.id } });
    expect(row.url).toBe(`https://api.test/uploads/${key}`);
  });

  describe("uploadFromUrl — the server fetches on the caller's behalf", () => {
    const target = () => ({ kind: "workspace" as const, workspaceId });

    it("SECURITY: authorizes BEFORE fetching — a non-member makes the server fetch nothing", async () => {
      const sfx = Math.random().toString(36).slice(2, 10);
      const outsider = await prisma.user.create({
        data: { clerkId: `c_${sfx}`, email: `o${sfx}@local`, name: "Out", updatedAt: new Date() },
      });
      const res = await uploadFromUrl(prisma, outsider.id, target(), { sourceUrl: "https://example.com/pic.png" });
      expect(res).toMatchObject({ error: "FORBIDDEN" });
      expect(safeFetch.safeFetchBytes).not.toHaveBeenCalled();
    });

    it("SECURITY: a malformed or non-http(s) URL never reaches the fetcher", async () => {
      for (const sourceUrl of ["not a url", "file:///etc/passwd", "ftp://example.com/a.png"]) {
        expect(await uploadFromUrl(prisma, userId, target(), { sourceUrl })).toMatchObject({ error: "BAD_REQUEST" });
      }
      expect(safeFetch.safeFetchBytes).not.toHaveBeenCalled();
    });

    it("bounds the download by the workspace's own upload policy (default 25 MB)", async () => {
      vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
      vi.mocked(safeFetch.safeFetchBytes).mockResolvedValue(fetchedPng());
      await uploadFromUrl(prisma, userId, target(), { sourceUrl: "https://example.com/pic.png" });
      expect(safeFetch.safeFetchBytes).toHaveBeenCalledWith("https://example.com/pic.png", { maxBytes: 26_214_400 });
    });

    it("a workspace that lowered its limit lowers the download cap with it", async () => {
      vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
      await prisma.workspaceFileSettings.create({
        data: {
          workspaceId, s3Endpoint: "https://s3.example.com", s3Region: "eu-west-1", s3Bucket: "b",
          s3AccessKeyId: "AKIA", s3SecretAccessKey: "x", s3UsePathStyle: true, maxFileSizeBytes: 1_000_000,
        },
      });
      vi.mocked(store.s3ConfigFromSettings).mockReturnValue(BYO_CFG);
      vi.mocked(safeFetch.safeFetchBytes).mockResolvedValue(fetchedPng());
      await uploadFromUrl(prisma, userId, target(), { sourceUrl: "https://example.com/pic.png" });
      expect(safeFetch.safeFetchBytes).toHaveBeenCalledWith("https://example.com/pic.png", { maxBytes: 1_000_000 });
    });

    it("SECURITY: a BLOCKED host and an UNREACHABLE host are indistinguishable to the caller (no internal-name oracle)", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const call = async (reason: "BLOCKED_HOST" | "NETWORK") => {
        vi.mocked(safeFetch.safeFetchBytes).mockResolvedValue({ ok: false, reason, message: `internal ${reason}` });
        return uploadFromUrl(prisma, userId, target(), { sourceUrl: "http://postgres.service.internal:5432/x?token=secret" });
      };
      const blocked = await call("BLOCKED_HOST");
      const unreachable = await call("NETWORK");

      expect(blocked).toEqual(unreachable);
      expect(blocked).toMatchObject({ error: "FETCH_FAILED", message: "Could not fetch a file from that URL." });
      // …but the operator sees the probe, with the host only (no path/query/credentials).
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(warn.mock.calls[0]);
      expect(logged).toContain("postgres.service.internal");
      expect(logged).not.toContain("secret");
      warn.mockRestore();
    });

    it.each([
      ["BLOCKED_HOST", "FETCH_FAILED"],
      ["BAD_URL", "BAD_REQUEST"],
      ["TOO_LARGE", "FILE_TOO_LARGE"],
      ["TIMEOUT", "FETCH_FAILED"],
      ["NETWORK", "FETCH_FAILED"],
      ["TOO_MANY_REDIRECTS", "FETCH_FAILED"],
      ["HTTP_STATUS", "FETCH_FAILED"],
    ] as const)("maps a %s fetch failure to %s, and stores nothing", async (reason, expected) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined); // BLOCKED_HOST logs
      vi.mocked(safeFetch.safeFetchBytes).mockResolvedValue({ ok: false, reason, message: "x", status: 502 });
      const res = await uploadFromUrl(prisma, userId, target(), { sourceUrl: "https://example.com/pic.png" });
      warn.mockRestore();
      expect(res).toMatchObject({ error: expected });
      expect(store.putObject).not.toHaveBeenCalled();
      expect(await prisma.attachment.count({ where: { workspaceId } })).toBe(0);
    });
  });

  it("system store with no host and FILE_PUBLIC_BASE_URL unset refuses with STORAGE_FAILED", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    delete process.env["FILE_PUBLIC_BASE_URL"];
    const res = await upload();
    expect(res).toMatchObject({ error: "STORAGE_FAILED" });
    expect((res as { message: string }).message).toContain("FILE_PUBLIC_BASE_URL");
    expect(store.putObject).not.toHaveBeenCalled();
    expect(await prisma.attachment.count({ where: { workspaceId } })).toBe(0);

    vi.mocked(safeFetch.safeFetchBytes).mockResolvedValue(fetchedPng());
    const viaUrl = await uploadFromUrl(
      prisma, userId, { kind: "workspace", workspaceId },
      { sourceUrl: "https://example.com/pic.png" },
    );
    expect(viaUrl).toMatchObject({ error: "STORAGE_FAILED" });
  });

  it("BYO: bare storageKey and direct bucket url, never /uploads", async () => {
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    await addByo();
    const res = await upload();
    if (!("data" in res)) throw new Error(JSON.stringify(res));
    const key = vi.mocked(store.putObject).mock.calls[0]![1].key;
    expect(vi.mocked(store.putObject).mock.calls[0]![0]).toBe(BYO_CFG);
    expect(res.data.url).toBe(`https://cdn.example.com/${key}`);
    expect(res.data.url).not.toContain("/uploads");
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: res.data.id } });
    expect(row.storageKey).toBe(key);
  });

  it("deleteAttachment routes sys: to system store, bare to BYO, local: to disk", async () => {
    const mk = (storageKey: string) =>
      prisma.attachment.create({
        data: {
          workspaceId, name: "a.png", url: "https://x/y", mimeType: "image/png",
          sizeBytes: 1, storageKey, uploadedBy: userId,
        },
      });

    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    const sys = await mk(`sys:${workspaceId}/k1.png`);
    await deleteAttachment(prisma, userId, sys.id);
    expect(store.deleteObject).toHaveBeenCalledWith(SYS_CFG, `${workspaceId}/k1.png`);

    vi.mocked(store.deleteObject).mockClear();
    const local = await mk(`local:${workspaceId}/k2.png`);
    await deleteAttachment(prisma, userId, local.id);
    expect(store.deleteObject).not.toHaveBeenCalled();

    await addByo();
    const byo = await mk(`${workspaceId}/k3.png`);
    await deleteAttachment(prisma, userId, byo.id);
    expect(store.deleteObject).toHaveBeenCalledWith(BYO_CFG, `${workspaceId}/k3.png`);
    expect(await prisma.attachment.count({ where: { workspaceId } })).toBe(0);
  });
});
