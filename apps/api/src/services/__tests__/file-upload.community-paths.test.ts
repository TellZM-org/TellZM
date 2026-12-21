import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { communityFiles } from "../../edition/community/files.js";
import { setEditionPorts } from "../../edition/registry.js";

vi.mock("../storage/object-store.js", async (orig) => {
  const actual = await orig<typeof import("../storage/object-store.js")>();
  return {
    ...actual,
    systemDefaultConfig: vi.fn(),
    putObject: vi.fn(async () => undefined),
  };
});

import * as store from "../storage/object-store.js";
import { uploadFromBuffer } from "../file-upload.service.js";
import { absoluteFileUrl } from "../../lib/public-urls.js";

const SYS_CFG = {
  kind: "s3",
  endpoint: "http://minio:9000",
  region: "us-east-1",
  bucket: "sys",
  accessKeyId: "a",
  secretAccessKey: "b",
  forcePathStyle: true,
  publicBaseUrl: null,
  guardEndpoint: false,
} as const;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("community edition upload paths", () => {
  let userId: string;
  let workspaceId: string;
  const saved: Record<string, string | undefined> = {};

  beforeEach(async () => {
    setEditionPorts({ files: communityFiles }, "community");
    vi.mocked(store.putObject).mockClear();
    vi.mocked(store.systemDefaultConfig).mockReturnValue(SYS_CFG);
    saved["FILE_PUBLIC_BASE_URL"] = process.env["FILE_PUBLIC_BASE_URL"];
    saved["API_PUBLIC_BASE_URL"] = process.env["API_PUBLIC_URL"];
    delete process.env["FILE_PUBLIC_BASE_URL"];
    process.env["API_PUBLIC_URL"] = "https://api.new";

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
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("persists /uploads/… without FILE_PUBLIC_BASE_URL", async () => {
    const res = await uploadFromBuffer(prisma, userId, { kind: "workspace", workspaceId }, {
      name: "a.png",
      bytes: PNG,
    });
    if (!("data" in res)) throw new Error(JSON.stringify(res));
    const key = vi.mocked(store.putObject).mock.calls[0]![1].key;
    expect(res.data.url).toBe(`/uploads/${key}`);
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: res.data.id } });
    expect(row.url).toBe(`/uploads/${key}`);
  });

  it("absoluteFileUrl tracks a domain change for assistant-style answers", async () => {
    const res = await uploadFromBuffer(prisma, userId, { kind: "workspace", workspaceId }, {
      name: "a.png",
      bytes: PNG,
    });
    if (!("data" in res)) throw new Error(JSON.stringify(res));
    process.env["FILE_PUBLIC_BASE_URL"] = "https://api.changed";
    expect(absoluteFileUrl(res.data.url)).toBe(
      `https://api.changed${res.data.url}`,
    );
  });
});
