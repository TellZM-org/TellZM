/**
 * Spec 078 T225 — the workflow webhook worker's delivery accounting.
 *
 * Three findings, one fix shape (mirroring deliverEvent in
 * outbound-events.service.ts):
 *   - a malformed stored URL (BAD_URL) can never succeed, so it is recorded
 *     (WebhookDelivery row) and NOT retried — the job resolves without
 *     throwing, like a blocked address;
 *   - failures now count toward the endpoint's auto-disable
 *     (failureCount / disabledAt at the same 50-failure threshold; a success
 *     resets the counter), which the worker never did;
 *   - a 3xx answer to the POST delivery now arrives as a result (see
 *     safe-fetch.redirect.test.ts), so the delivery IS recorded with the 3xx
 *     status and counted as a failure;
 *   - a signing secret that cannot be decrypted used to throw BEFORE any row
 *     was written, so the endpoint never counted a failure and was never
 *     switched off — the attempt is now recorded and counted before the throw.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

const ENCRYPTION_KEY = "b7f1e2c3d4a5968778695a4b3c2d1e0fb7f1e2c3d4a5968778695a4b3c2d1e0f";
process.env["ENCRYPTION_KEY"] ??= ENCRYPTION_KEY;

import { prisma } from "../../__tests__/setup.js";
import { processWebhookJob } from "../webhook.worker.js";
import { deliverEvent } from "../../services/outbound-events/outbound-events.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);
const BAD_URL_MESSAGE = "The URL is not a valid http(s) address";

const job = { id: "job-acct-1", attemptsMade: 0 };

describe("webhook worker — delivery accounting (T225)", () => {
  let server: http.Server;
  let base: string;
  const hits = new Map<string, number>();

  let workspaceId: string;
  let userId: string;
  let endpointId: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const p = req.url ?? "/";
      hits.set(p, (hits.get(p) ?? 0) + 1);
      if (p === "/moved") {
        res.writeHead(301, { location: "/elsewhere" });
        res.end();
      } else {
        res.writeHead(200);
        res.end("ok");
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(async () => {
    process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
    const s = sfx();
    const user = await prisma.user.create({
      data: { clerkId: `c_wha_${s}`, email: `wha-${s}@local`, name: "Acct Owner" },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: `WS wha ${s}`,
        slug: `ws-wha-${s}`,
        company: { create: { name: `Co wha ${s}`, slug: `co-wha-${s}` } },
        members: { create: { userId: user.id, role: "OWNER" } },
      },
    });
    workspaceId = ws.id;
    userId = user.id;
  });

  afterEach(async () => {
    hits.clear();
    delete process.env["OUTBOUND_ALLOWED_HOSTS"];
    await prisma.webhookDelivery.deleteMany({});
    await prisma.webhookEndpoint.deleteMany({});
  });

  async function makeEndpoint(data: {
    url?: string;
    secret?: string;
    secretEnc?: string | null;
    failureCount?: number;
  }) {
    const ep = await prisma.webhookEndpoint.create({
      data: {
        workspaceId,
        name: "acct endpoint",
        secret: data.secret ?? "sec_x",
        secretEnc: data.secretEnc ?? null,
        url: data.url ?? `${base}/sink`,
        events: ["workflow.action"],
        isInbound: false,
        isActive: true,
        failureCount: data.failureCount ?? 0,
        createdById: userId,
      },
    });
    endpointId = ep.id;
    return ep.id;
  }

  const run = (id: string) =>
    processWebhookJob({ endpointId: id, event: "workflow.action", payload: { n: 1 } }, job);

  const rowOf = (id: string) =>
    prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId: id } });
  const epRow = (id: string) =>
    prisma.webhookEndpoint.findUniqueOrThrow({ where: { id } });

  it("a malformed stored URL is recorded and NOT retried — the job resolves without throwing", async () => {
    const id = await makeEndpoint({ url: "not a url at all" });

    await expect(run(id)).resolves.toMatchObject({ delivered: false, blocked: true });

    expect(hits.size).toBe(0);
    const row = await rowOf(id);
    expect(row.statusCode).toBeNull();
    expect(row.response).toBe(BAD_URL_MESSAGE);
    expect((await epRow(id)).failureCount).toBe(1);
  });

  it("a 3xx answer to the POST delivery is recorded with its status and counts as a failure", async () => {
    const id = await makeEndpoint({ url: `${base}/moved` });

    await expect(run(id)).rejects.toThrow(/301/);

    expect(hits.get("/moved")).toBe(1);
    expect(hits.get("/elsewhere") ?? 0).toBe(0);
    const row = await rowOf(id);
    expect(row.statusCode).toBe(301);
    expect(row.deliveredAt).toBeNull();
    expect((await epRow(id)).failureCount).toBe(1);
  });

  it("a secret that cannot be decrypted is recorded and counted before the job throws", async () => {
    const id = await makeEndpoint({ secret: "stale-plain", secretEnc: "not-an-enc-string" });

    await expect(run(id)).rejects.toThrow(/cannot resolve signing secret/);

    expect(hits.size).toBe(0);
    const row = await rowOf(id);
    expect(row.statusCode).toBeNull();
    expect((await epRow(id)).failureCount).toBe(1);
  });

  it("failures accumulate and switch the endpoint off at the threshold; a delivery to a disabled endpoint is skipped", async () => {
    const id = await makeEndpoint({ url: "still not a url" });

    for (let i = 1; i <= 50; i++) {
      await expect(run(id)).resolves.toMatchObject({ delivered: false, blocked: true });
      const ep = await epRow(id);
      expect(ep.failureCount).toBe(i);
    }
    expect((await epRow(id)).disabledAt).not.toBeNull();

    // The next job (queued before the disable landed) is dropped without a row.
    await expect(run(id)).resolves.toMatchObject({ skipped: true });
    expect(await prisma.webhookDelivery.count({ where: { endpointId: id } })).toBe(50);
  });

  it("a successful delivery resets the failure counter (control)", async () => {
    const id = await makeEndpoint({ failureCount: 49 });

    const result = await run(id);

    expect(result).toMatchObject({ delivered: true, statusCode: 200 });
    const ep = await epRow(id);
    expect(ep.failureCount).toBe(0);
    expect(ep.disabledAt).toBeNull();
    expect((await rowOf(id)).deliveredAt).not.toBeNull();
  });

  it("deliverEvent (event subscriptions): an undecryptable secret is recorded and counted before the throw", async () => {
    const id = await makeEndpoint({ secret: "stale-plain", secretEnc: "also-not-enc" });
    const table = await prisma.baseTable.create({ data: { workspaceId, name: "Answers", createdById: userId } });
    const form = await prisma.form.create({ data: { workspaceId, slug: `f-${table.id}`, name: "Intake", tableId: table.id, createdById: userId, fields: [], fieldMappings: [] } });

    await expect(
      deliverEvent(prisma, id, {
        event: "form.submitted",
        workspaceId,
        emittedAt: new Date().toISOString(),
        attemptNumber: 1,
        data: { n: 1, formId: form.id },
      }),
    ).rejects.toThrow(/cannot resolve signing secret/);

    expect(hits.size).toBe(0);
    const row = await rowOf(id);
    expect(row.statusCode).toBeNull();
    expect(row.deliveredAt).toBeNull();
    expect((await epRow(id)).failureCount).toBe(1);
  });
});
