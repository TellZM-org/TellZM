import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "../../__tests__/setup.js";
import { guardedAgents } from "../../lib/safe-fetch.js";
import { putObject } from "../storage/object-store.js";
import { upsertSettings } from "../file-settings.service.js";

async function adminFixture(): Promise<{ workspaceId: string; userId: string }> {
  const n = Math.random().toString(36).slice(2, 8);
  const company = await prisma.company.create({ data: { name: `C ${n}`, slug: `fs-${n}` } });
  const workspace = await prisma.workspace.create({ data: { name: "W", slug: `w-${n}`, companyId: company.id } });
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${n}`, email: `admin-${n}@example.test`, name: "A" },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER", isActive: true },
  });
  process.env["ENCRYPTION_KEY"] = "ab".repeat(32);
  return { workspaceId: workspace.id, userId: user.id };
}

describe("file settings outbound URLs", () => {
  beforeEach(() => {
    process.env["ENCRYPTION_KEY"] = "ab".repeat(32);
  });

  it("refuses a private scannerUrl with a field-specific message", async () => {
    const { workspaceId, userId } = await adminFixture();
    const result = await upsertSettings(prisma, workspaceId, userId, {
      s3Bucket: "b",
      s3AccessKeyId: "ak",
      s3SecretAccessKey: "secret-value-here-32",
      scannerUrl: "http://127.0.0.1:9999/scan",
    });
    expect(result).toMatchObject({
      error: "BAD_REQUEST",
      message: expect.stringContaining("scannerUrl"),
    });
    expect(result).toMatchObject({
      message: expect.stringContaining("OUTBOUND_ALLOWED_HOSTS"),
    });
  });
});

/** Settings that were stored before addresses were checked reach the client without a save. */
describe("the object store of a workspace", () => {
  let server: http.Server;
  let hits = 0;
  beforeEach(async () => {
    hits = 0;
    server = http.createServer((request, response) => {
      hits += 1;
      request.resume();
      request.on("end", () => response.end());
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise((closed) => server.close(closed));
  });

  const put = (host: string, guardEndpoint: boolean) =>
    putObject(
      {
        kind: "s3",
        endpoint: `http://${host}:${(server.address() as AddressInfo).port}`,
        region: "us-east-1",
        bucket: "b",
        accessKeyId: "a",
        secretAccessKey: "s",
        forcePathStyle: true,
        publicBaseUrl: null,
        guardEndpoint,
      },
      { key: "key", body: Buffer.from("x"), contentType: "text/plain" },
    );

  it.each(["127.0.0.1", "localhost"])("sends nothing to %s", async (host) => {
    await expect(put(host, true)).rejects.toThrow("address not allowed");
    expect(hits).toBe(0);
  });

  it("reaches a name the operator allowed, and the operator's own store", async () => {
    await put("127.0.0.1", false);
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "localhost");
    await put("localhost", true);
    expect(hits).toBe(2);
  });

  it("takes a public address", () => {
    expect(() => guardedAgents("https://203.0.114.7")).not.toThrow();
    expect(() => guardedAgents(null)).not.toThrow();
  });
});
