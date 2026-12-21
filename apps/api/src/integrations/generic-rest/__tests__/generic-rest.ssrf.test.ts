/**
 * Spec 078 T218 — the generic-REST adapter is one of three places where OUR
 * server requests a URL a workspace user typed. Its requests now go through
 * lib/safe-fetch's safeRequest: the address is judged (literal + at connect
 * time), bodies are capped at 10 MB per page, and a blocked address is a
 * normal adapter error (the sync worker records it and does not retry).
 *
 * The same file pins the SAVE-TIME refusals: a generic-REST integration's
 * config (baseUrl+endpoint) and an outbound webhook endpoint's URL are
 * checked when stored, so the user learns about a private address while
 * typing it, not at sync time.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

// createIntegration runs the billing gate; the entitlements surface is out of
// scope here (same pattern as demo-restrictions.test.ts).
vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return {
    ...actual,
    assertCanCreate: vi.fn(async () => ({ ok: true as const })),
  };
});

process.env["ENCRYPTION_KEY"] ??= "a".repeat(64);

import { prisma } from "../../../__tests__/setup.js";
import { genericRestAdapter } from "../adapter.js";
import {
  createIntegration,
  updateIntegration,
  createWebhookEndpoint,
} from "../../../services/integration.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);
const BLOCKED_MESSAGE = "The URL points to an address that is not allowed";

// ─── Call site: the adapter's own HTTP requests ──────────────────────────────

describe("generic-rest adapter SSRF (T218)", () => {
  let server: http.Server;
  let base: string;
  const hits = new Map<string, number>();
  const hit = (p: string) => hits.set(p, (hits.get(p) ?? 0) + 1);

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const p = req.url ?? "/";
      hit(p);
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (p.startsWith("/items")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify([{ id: "r1", name: "one" }, { id: "r2", name: "two" }]));
        } else if (p.startsWith("/push")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "created-9", name: "pushed" }));
        } else {
          res.writeHead(404);
          res.end();
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  afterEach(() => {
    hits.clear();
    delete process.env["OUTBOUND_ALLOWED_HOSTS"];
  });

  it("BEFORE-behaviour probe: fetchRecords reaches a loopback URL when unguarded", async () => {
    process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
    const records = await genericRestAdapter.fetchRecords(
      { baseUrl: base, endpoint: "/items", entityName: "item" } as never,
      {},
    );
    expect(records).toHaveLength(2);
    expect(hits.get("/items")).toBe(1);
  });

  it("fetchRecords to a private address makes NO request and throws the blocked message", async () => {
    await expect(
      genericRestAdapter.fetchRecords(
        { baseUrl: base, endpoint: "/items", entityName: "item" } as never,
        {},
      ),
    ).rejects.toThrow(BLOCKED_MESSAGE);
    expect(hits.size).toBe(0);
  });

  it("pushRecord to a private address makes NO request and throws the blocked message", async () => {
    await expect(
      genericRestAdapter.pushRecord(
        { name: "x" },
        { baseUrl: base, endpoint: "/push", entityName: "item" },
        {},
      ),
    ).rejects.toThrow(BLOCKED_MESSAGE);
    expect(hits.size).toBe(0);
  });

  it("control: pushRecord to an allowed address still POSTs the record and returns it", async () => {
    process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
    const rec = await genericRestAdapter.pushRecord(
      { name: "x" },
      { baseUrl: base, endpoint: "/push", entityName: "item" },
      {},
    );
    expect(rec.id).toBe("created-9");
    expect(hits.get("/push")).toBe(1);
  });

  it("the cloud metadata address is refused", async () => {
    await expect(
      genericRestAdapter.fetchRecords(
        { baseUrl: "http://169.254.169.254", endpoint: "/latest/meta-data/", entityName: "item" } as never,
        {},
      ),
    ).rejects.toThrow(BLOCKED_MESSAGE);
  });
});

// ─── Save time: integration config URLs ──────────────────────────────────────

describe("save-time URL validation — generic-rest integration config", () => {
  let workspaceId: string;
  let userId: string;

  // setup.ts truncates the DB before every test, so seed per test.
  beforeEach(async () => {
    const s = sfx();
    const user = await prisma.user.create({
      data: { clerkId: `c_ssrf_int_${s}`, email: `ssrf-int-${s}@local`, name: "SSRF Integration" },
    });
    userId = user.id;
    const ws = await prisma.workspace.create({
      data: {
        name: `WS ssrf ${s}`,
        slug: `ws-ssrf-${s}`,
        company: { create: { name: `Co ${s}`, slug: `co-${s}` } },
        members: { create: { userId: user.id, role: "ADMIN" } },
      },
    });
    workspaceId = ws.id;
  });

  const baseConfig = () => ({
    provider: "GENERIC_REST",
    name: "REST integration",
    credentials: { apiKey: "k" },
  });

  afterEach(async () => {
    await prisma.integration.deleteMany({});
    await prisma.webhookEndpoint.deleteMany({});
  });

  it("createIntegration refuses a literal private baseUrl", async () => {
    const result = await createIntegration(prisma, workspaceId, userId, {
      ...baseConfig(),
      config: { baseUrl: "http://169.254.169.254/v1", endpoint: "/items" },
    });
    expect(result).toMatchObject({ error: "VALIDATION_ERROR", message: BLOCKED_MESSAGE });
    expect(await prisma.integration.count({ where: { workspaceId } })).toBe(0);
  });

  it("createIntegration refuses a private address smuggled through endpoint (userinfo trick)", async () => {
    const result = await createIntegration(prisma, workspaceId, userId, {
      ...baseConfig(),
      config: { baseUrl: "https://api.example.com", endpoint: "@10.0.0.5/steal" },
    });
    expect(result).toMatchObject({ error: "VALIDATION_ERROR", message: BLOCKED_MESSAGE });
  });

  it("createIntegration accepts a host NAME (judged at connect time)", async () => {
    const result = await createIntegration(prisma, workspaceId, userId, {
      ...baseConfig(),
      config: { baseUrl: "https://api.example.com", endpoint: "/items" },
    });
    expect("data" in result).toBe(true);
  });

  it("updateIntegration refuses a patch that points baseUrl at a private address", async () => {
    const created = await createIntegration(prisma, workspaceId, userId, {
      ...baseConfig(),
      config: { baseUrl: "https://api.example.com", endpoint: "/items" },
    });
    if (!("data" in created)) throw new Error("control create failed");
    const result = await updateIntegration(prisma, created.data.id, userId, {
      config: { baseUrl: "http://127.0.0.1:5432", endpoint: "/items" },
    });
    expect(result).toMatchObject({ error: "VALIDATION_ERROR", message: BLOCKED_MESSAGE });
    // The stored config is untouched.
    const stored = await prisma.integration.findUniqueOrThrow({ where: { id: created.data.id } });
    expect((stored.config as Record<string, unknown>)["baseUrl"]).toBe("https://api.example.com");
  });

  it("updateIntegration accepts a public config (control)", async () => {
    const created = await createIntegration(prisma, workspaceId, userId, {
      ...baseConfig(),
      config: { baseUrl: "https://api.example.com", endpoint: "/items" },
    });
    if (!("data" in created)) throw new Error("control create failed");
    const result = await updateIntegration(prisma, created.data.id, userId, {
      config: { baseUrl: "https://other.example.com", endpoint: "/v2/items" },
    });
    expect("data" in result).toBe(true);
  });

  it("createWebhookEndpoint refuses an outbound (isInbound: false) endpoint with a private URL", async () => {
    const result = await createWebhookEndpoint(prisma, workspaceId, userId, {
      name: "out",
      events: ["task.created"],
      url: "http://10.0.0.5:6379/",
      isInbound: false,
    });
    expect(result).toMatchObject({ error: "VALIDATION_ERROR", message: BLOCKED_MESSAGE });
    expect(await prisma.webhookEndpoint.count({ where: { workspaceId } })).toBe(0);
  });

  it("createWebhookEndpoint accepts an outbound endpoint with a host NAME (control)", async () => {
    const result = await createWebhookEndpoint(prisma, workspaceId, userId, {
      name: "out",
      events: ["task.created"],
      url: "https://hooks.example.net/sink",
      isInbound: false,
    });
    expect("data" in result).toBe(true);
  });

  it("createWebhookEndpoint still accepts an INBOUND endpoint with a private URL (not contacted by us)", async () => {
    const result = await createWebhookEndpoint(prisma, workspaceId, userId, {
      name: "in",
      events: ["task.created"],
      url: "http://127.0.0.1/x",
    });
    expect("data" in result).toBe(true);
  });
});
