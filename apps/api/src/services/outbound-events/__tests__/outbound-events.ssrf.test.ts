/**
 * Spec 078 T218 — deliverEvent (outbound-events) is one of three places where
 * OUR server requests a URL a workspace user chose. The POST now goes through
 * lib/safe-fetch's safeRequest: a private address makes NO request and is
 * recorded like a network failure (a WebhookDelivery row with no status and
 * the blocked message) — but it must NOT be retried: deliverEvent returns
 * ok:false instead of throwing, so BullMQ schedules no further attempt.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { prisma } from "../../../__tests__/setup.js";
import { deliverEvent } from "../outbound-events.service.js";
import { encryptString } from "../../../lib/crypto.js";
import { signBody } from "../../../lib/outbound-webhook-signer.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);
const BLOCKED_MESSAGE = "The URL points to an address that is not allowed";

describe("deliverEvent SSRF (T218)", () => {
  let server: http.Server;
  let base: string;
  const hits = new Map<string, number>();
  const captured: { headers: http.IncomingHttpHeaders; body: string }[] = [];

  let workspaceId: string;

  let projectId: string;
  let endpointId: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const p = req.url ?? "/";
      hits.set(p, (hits.get(p) ?? 0) + 1);
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        captured.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(200);
        res.end("accepted");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(async () => {
    const s = sfx();
    const user = await prisma.user.create({
      data: { clerkId: `c_ssrf_out_${s}`, email: `ssrf-out-${s}@local`, name: "SSRF Outbound" },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: `WS ssrf out ${s}`,
        slug: `ws-ssrf-out-${s}`,
        company: { create: { name: `Co ${s}`, slug: `co-${s}` } },
        members: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    workspaceId = ws.id;
    projectId = (await prisma.project.create({ data: { workspaceId, name: "Open", slug: `open-${s}` } })).id;
    const ep = await prisma.webhookEndpoint.create({
      data: {
        workspaceId,
        name: "probe endpoint",
        secret: "sec_" + sfx(),
        url: `${base}/sink`,
        events: ["task.created"],
        isInbound: false,
        isActive: true,
        subscriptionEventType: "task.created",
        createdById: user.id,
      },
    });
    endpointId = ep.id;
  });

  afterEach(async () => {
    hits.clear();
    captured.length = 0;
    delete process.env["OUTBOUND_ALLOWED_HOSTS"];
    await prisma.webhookDelivery.deleteMany({});
    await prisma.webhookEndpoint.deleteMany({});
  });

  const payload = () => ({
    event: "task.created",
    workspaceId,
    emittedAt: new Date().toISOString(),
    attemptNumber: 1,
    data: { id: "t1", projectId },
  });

  it("BEFORE-behaviour probe: the delivery reaches a loopback URL when unguarded", async () => {
    process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
    const result = await deliverEvent(prisma, endpointId, payload());
    expect(result).toEqual({ ok: true, status: 200 });
    expect(hits.get("/sink")).toBe(1);
  });

  it("a private address makes NO request and is recorded with no status", async () => {
    const result = await deliverEvent(prisma, endpointId, payload());
    expect(result).toEqual({ ok: false, status: null, error: BLOCKED_MESSAGE });
    expect(hits.size).toBe(0); // no HTTP call at all
    const row = await prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId } });
    expect(row.statusCode).toBeNull();
    expect(row.response).toBe(BLOCKED_MESSAGE);
    expect(row.deliveredAt).toBeNull();
  });

  it("a blocked address is a FINAL failure: no throw, so BullMQ schedules no retry", async () => {
    await expect(deliverEvent(prisma, endpointId, payload())).resolves.toMatchObject({
      ok: false,
      status: null,
    });
    // The failure still counts toward the endpoint's failure lifecycle.
    const ep = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } });
    expect(ep.failureCount).toBe(1);
    expect(ep.disabledAt).toBeNull();
  });

  it("control: an allowed address behaves as before — request made, row with the status", async () => {
    process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
    const result = await deliverEvent(prisma, endpointId, payload());
    expect(result).toEqual({ ok: true, status: 200 });
    expect(hits.get("/sink")).toBe(1);
    expect(captured).toHaveLength(1);
    // Signature and delivery headers are byte-for-byte as today.
    expect(captured[0]!.headers["x-axon-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(captured[0]!.headers["x-axon-delivery"]).toBeTruthy();
    const row = await prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId } });
    expect(row.statusCode).toBe(200);
    expect(row.deliveredAt).not.toBeNull();
  });

  it("signs with the encrypted secret when the row has one (not the plain column)", async () => {
    process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
    const key = "b7f1e2c3d4a5968778695a4b3c2d1e0fb7f1e2c3d4a5968778695a4b3c2d1e0f";
    const previous = process.env["ENCRYPTION_KEY"];
    process.env["ENCRYPTION_KEY"] = key;
    try {
      const realSecret = `wbk_${sfx()}`;
      await prisma.webhookEndpoint.update({
        where: { id: endpointId },
        data: { secret: "stale-plain-value", secretEnc: encryptString(realSecret, key) },
      });
      const result = await deliverEvent(prisma, endpointId, payload());
      expect(result).toEqual({ ok: true, status: 200 });
      const sent = captured[0]!;
      expect(sent.headers["x-axon-signature"]).toBe(signBody(realSecret, sent.body));
      expect(sent.headers["x-axon-signature"]).not.toBe(signBody("stale-plain-value", sent.body));
    } finally {
      if (previous === undefined) delete process.env["ENCRYPTION_KEY"];
      else process.env["ENCRYPTION_KEY"] = previous;
    }
  });
});
