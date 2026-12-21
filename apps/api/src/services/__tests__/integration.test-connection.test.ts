import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "b7".repeat(32);
process.env["ENCRYPTION_KEY"] ??= KEY;

import { prisma } from "../../__tests__/setup.js";
import "../../integrations/slack/adapter.js";
import { createIntegration, testConnection } from "../integration.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

let workspaceId: string;
let ownerId: string;

beforeEach(async () => {
  process.env["ENCRYPTION_KEY"] = KEY;
  const s = sfx();
  const owner = await prisma.user.create({
    data: { clerkId: `c_slack_${s}`, email: `slack-${s}@local`, name: "Owner" },
  });
  ownerId = owner.id;
  const ws = await prisma.workspace.create({
    data: {
      name: `WS ${s}`,
      slug: `ws-${s}`,
      company: { create: { name: `Co ${s}`, slug: `co-${s}` } },
      members: { create: { userId: owner.id, role: "OWNER", isActive: true } },
    },
  });
  workspaceId = ws.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("testConnection for Slack", () => {
  it("reports invalid tokens from auth.test", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        json: async () => ({ ok: false, error: "invalid_auth" }),
      }),
    );

    const created = await createIntegration(prisma, workspaceId, ownerId, {
      provider: "SLACK",
      name: "slack",
      config: {},
      credentials: { accessToken: "bad-token" },
    });
    expect("error" in created).toBe(false);
    if ("error" in created) throw new Error("seed failed");

    const result = await testConnection(prisma, created.data.id, ownerId);
    expect(result).toMatchObject({
      data: { connected: false, message: expect.stringContaining("invalid_auth") },
    });
  });
});
