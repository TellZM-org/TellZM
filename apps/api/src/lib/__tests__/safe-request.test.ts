import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { isPublicAddress, safeFetchBytes, safeRequest } from "../safe-fetch.js";

/**
 * safeRequest is the any-method SSRF boundary behind the three outbound HTTP
 * call sites (generic-REST adapter, outbound-events deliverEvent, webhook
 * worker). These tests pin: the address is what is judged (literal + at
 * connect time), a redirected non-GET is never re-sent, the body is capped,
 * and OUTBOUND_ALLOWED_HOSTS admits exactly the named private hosts.
 */

const LOOPBACK_OK = { isAllowedAddress: (ip: string) => ip === "127.0.0.1" };

type CapturedRequest = {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
};

describe("safeRequest", () => {
  let server: http.Server;
  let base: string;
  const hits = new Map<string, number>();
  const captured: CapturedRequest[] = [];
  let other: http.Server;
  let otherBase: string;
  const otherCaptured: CapturedRequest[] = [];
  const hit = (p: string) => hits.set(p, (hits.get(p) ?? 0) + 1);

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const p = req.url ?? "/";
      hit(p);
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        captured.push({
          method: req.method ?? "",
          url: p,
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        if (p === "/ok") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        } else if (p === "/echo") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "created-1", echoed: true }));
        } else if (p === "/redir") {
          res.writeHead(302, { location: "/ok" });
          res.end();
        } else if (p === "/redir-cross") {
          res.writeHead(302, { location: `${otherBase}/landed` });
          res.end();
        } else if (p === "/redir-post") {
          res.writeHead(302, { location: "/echo" });
          res.end();
        } else if (p === "/big") {
          res.writeHead(200, { "content-length": "2000000" });
          res.end(Buffer.alloc(2_000_000));
        } else {
          res.writeHead(500);
          res.end("boom");
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // A second server on another port: another ORIGIN for the redirect tests.
    other = http.createServer((req, res) => {
      otherCaptured.push({ method: req.method ?? "", url: req.url ?? "/", headers: req.headers, body: "" });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ landed: true }));
    });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    other.closeAllConnections();
    await new Promise<void>((r) => other.close(() => r()));
  });

  afterEach(() => {
    hits.clear();
    captured.length = 0;
    otherCaptured.length = 0;
    delete process.env["OUTBOUND_ALLOWED_HOSTS"];
  });

  it("performs a GET against an allowed address and returns status, headers, bytes, finalUrl", async () => {
    const r = await safeRequest(`${base}/ok`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe(200);
    expect(r.bytes.toString("utf8")).toBe(JSON.stringify({ ok: true }));
    expect(r.headers["content-type"]).toBe("application/json");
    expect(r.finalUrl).toBe(`${base}/ok`);
    expect(hits.get("/ok")).toBe(1);
  });

  it("sends the POST body and headers verbatim; the server receives them", async () => {
    const body = JSON.stringify({ hello: "world" });
    const r = await safeRequest(`${base}/echo`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-marker": "abc123" },
      body,
      maxBytes: 1024,
      ...LOOPBACK_OK,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe(200);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.method).toBe("POST");
    expect(captured[0]!.body).toBe(body);
    expect(captured[0]!.headers["x-test-marker"]).toBe("abc123");
    expect(captured[0]!.headers["content-type"]).toBe("application/json");
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://10.0.0.5/",
    "http://192.168.1.1/",
  ])("SSRF: refuses the literal private address %s", async (url) => {
    const r = await safeRequest(url, { maxBytes: 1024 });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
  });

  it("SSRF: the strict default refuses our own loopback test server", async () => {
    const r = await safeRequest(`${base}/ok`, { maxBytes: 1024 });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
    expect(hits.size).toBe(0);
  });

  it("SSRF: refuses a NAME that resolves to a private address (judged at connect time)", async () => {
    const r = await safeRequest(`http://localhost:${new URL(base).port}/ok`, { maxBytes: 1024 });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
    expect(hits.size).toBe(0);
  });

  it("a 302 on POST is a RESULT carrying the status (T225), and the redirect target is never re-sent", async () => {
    const r = await safeRequest(`${base}/redir-post`, {
      method: "POST",
      body: JSON.stringify({ secret: "payload" }),
      headers: { "content-type": "application/json" },
      maxBytes: 1024,
      ...LOOPBACK_OK,
    });
    // Spec 078 T225 — the 3xx answer is a result the caller interprets (the
    // webhook worker records the delivery row from it), not a failure.
    expect(r).toMatchObject({ ok: true, status: 302 });
    expect(hits.get("/echo") ?? 0).toBe(0);
    expect(captured.some((c) => c.url === "/echo")).toBe(false);
  });

  it("a GET redirect is still followed (each hop re-validated)", async () => {
    const r = await safeRequest(`${base}/redir`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.finalUrl).toBe(`${base}/ok`);
    expect(hits.get("/ok")).toBe(1);
  });

  it("a redirect to ANOTHER origin carries none of the caller's credentials", async () => {
    const r = await safeRequest(`${base}/redir-cross`, {
      maxBytes: 1024,
      headers: { Authorization: "Bearer s3cret", "X-API-Key": "k-123", Cookie: "sid=1", Accept: "application/json" },
      ...LOOPBACK_OK,
    });
    expect(r.ok).toBe(true);
    // The first host got the credentials it was meant to get…
    expect(captured[0]?.headers["authorization"]).toBe("Bearer s3cret");
    // …the redirect target got none of them, only content negotiation.
    expect(otherCaptured).toHaveLength(1);
    const landed = otherCaptured[0]!.headers;
    expect(landed["authorization"]).toBeUndefined();
    expect(landed["x-api-key"]).toBeUndefined();
    expect(landed["cookie"]).toBeUndefined();
    expect(landed["accept"]).toBe("application/json");
  });

  it("control: a redirect within the SAME origin keeps the caller's headers", async () => {
    const r = await safeRequest(`${base}/redir`, {
      maxBytes: 1024,
      headers: { Authorization: "Bearer s3cret" },
      ...LOOPBACK_OK,
    });
    expect(r.ok).toBe(true);
    const followed = captured.find((c) => c.url === "/ok");
    expect(followed?.headers["authorization"]).toBe("Bearer s3cret");
  });

  it("refuses a response body over maxBytes", async () => {
    const r = await safeRequest(`${base}/big`, { maxBytes: 1_000_000, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "TOO_LARGE" });
  });

  it("reports any HTTP status as a result (callers decide what 4xx/5xx mean)", async () => {
    const r = await safeRequest(`${base}/500`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.status).toBe(500);
      expect(r.bytes.toString("utf8")).toBe("boom");
    }
  });

  it("refuses a non-http(s) or malformed URL", async () => {
    for (const url of ["ftp://example.com/", "file:///etc/passwd", "not a url", ""]) {
      expect(await safeRequest(url, { maxBytes: 1024 })).toMatchObject({ ok: false, reason: "BAD_URL" });
    }
  });

  describe("OUTBOUND_ALLOWED_HOSTS", () => {
    it("lets ONE named private host through even though it resolves to loopback", async () => {
      process.env["OUTBOUND_ALLOWED_HOSTS"] = "localhost";
      const r = await safeRequest(`http://localhost:${new URL(base).port}/ok`, { maxBytes: 1024 });
      expect(r.ok).toBe(true);
      expect(hits.get("/ok")).toBe(1);
    });

    it("lets an exact listed host through by its literal name", async () => {
      process.env["OUTBOUND_ALLOWED_HOSTS"] = "127.0.0.1";
      const r = await safeRequest(`${base}/ok`, { maxBytes: 1024 });
      expect(r.ok).toBe(true);
    });

    it("admits no OTHER host: an unlisted name resolving private stays blocked", async () => {
      process.env["OUTBOUND_ALLOWED_HOSTS"] = "localhost";
      const r = await safeRequest(`${base}/ok`, { maxBytes: 1024 });
      expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
      expect(hits.size).toBe(0);
    });

    it("does not unlock unlisted literal private addresses", async () => {
      process.env["OUTBOUND_ALLOWED_HOSTS"] = "localhost";
      const r = await safeRequest("http://10.0.0.5/", { maxBytes: 1024 });
      expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
    });

    it("matches case-insensitively (host names are case-insensitive in URLs)", async () => {
      process.env["OUTBOUND_ALLOWED_HOSTS"] = "LOCALHOST";
      const r = await safeRequest(`http://localhost:${new URL(base).port}/ok`, { maxBytes: 1024 });
      expect(r.ok).toBe(true);
    });
  });

  it("safeFetchBytes keeps its GET-only download behaviour (control)", async () => {
    const r = await safeFetchBytes(`${base}/ok`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bytes.length).toBeGreaterThan(0);
  });

  it("isPublicAddress stays as the strict default predicate (control)", () => {
    expect(isPublicAddress("127.0.0.1")).toBe(false);
    expect(isPublicAddress("8.8.8.8")).toBe(true);
  });
});
