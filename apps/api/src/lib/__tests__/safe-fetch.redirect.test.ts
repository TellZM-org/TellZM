/**
 * Spec 078 T225 — safeRequest used to report a 3xx answer to a non-GET
 * request as a FAILURE (TOO_MANY_REDIRECTS carrying the status), so the
 * webhook worker wrote no delivery row for it and BullMQ retried a delivery
 * that could never succeed. The redirect answer is now a RESULT — the same
 * contract as any other status ("the caller decides what it means") — while
 * keeping the guarantee that the redirect target is never requested.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { safeRequest } from "../safe-fetch.js";

const LOOPBACK_OK = { isAllowedAddress: (ip: string) => ip === "127.0.0.1" };

describe("safeRequest — a 3xx answer to a non-GET is a result, not a failure (T225)", () => {
  let server: http.Server;
  let base: string;
  const hits = new Map<string, number>();
  const hit = (p: string) => hits.set(p, (hits.get(p) ?? 0) + 1);

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const p = req.url ?? "/";
      hit(p);
      if (p === "/moved") {
        res.writeHead(301, { location: "/landed" });
        res.end();
      } else if (p === "/see-other") {
        res.writeHead(303, { location: "/landed" });
        res.end();
      } else if (p === "/landed") {
        res.writeHead(200);
        res.end("should never be reached by a POST");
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

  afterEach(() => hits.clear());

  it("a 301 on POST arrives as ok:true with status 301 and the target is never requested", async () => {
    const r = await safeRequest(`${base}/moved`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "x" }),
      maxBytes: 1024,
      ...LOOPBACK_OK,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe(301);
    expect(r.finalUrl).toBe(`${base}/moved`);
    expect(hits.get("/landed") ?? 0).toBe(0);
  });

  it("the same for a 303", async () => {
    const r = await safeRequest(`${base}/see-other`, {
      method: "POST",
      body: "x",
      maxBytes: 1024,
      ...LOOPBACK_OK,
    });
    expect(r).toMatchObject({ ok: true, status: 303 });
    expect(hits.get("/landed") ?? 0).toBe(0);
  });

  it("a GET redirect is still followed (control)", async () => {
    const r = await safeRequest(`${base}/moved`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: true, status: 200 });
    expect(hits.get("/landed")).toBe(1);
  });
});
