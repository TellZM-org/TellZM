import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { isPublicAddress, safeFetchBytes } from "../safe-fetch.js";

/**
 * The URL-upload fetcher is an SSRF boundary: a caller supplies the URL and the
 * server makes the request from inside our network. These tests pin the two
 * halves of that boundary — which addresses are refused, and that the refusal
 * holds on every hop (redirects), at connect time (DNS), and under resource
 * limits (size, time) — against a real local server.
 */

describe("isPublicAddress", () => {
  it.each([
    "8.8.8.8", "1.1.1.1", "93.184.216.34", "172.15.255.255", "172.32.0.1",
    "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111", "2001:4860:4860::8888",
    // SIIT form with a PUBLIC embedded IPv4 is judged by that IPv4, like ::ffff:a.b.c.d
    "::ffff:0:8.8.8.8", "100:0:0:1::1",
  ])("allows the public address %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });

  it.each([
    // IPv4: this-network, private, CGNAT, loopback, link-local (cloud metadata), reserved, multicast, broadcast
    "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255",
    "192.168.0.1", "192.168.255.255", "100.64.0.1", "100.127.255.255", "127.0.0.1",
    "127.255.255.254", "169.254.169.254", "169.254.0.1", "192.0.0.1", "198.18.0.1",
    "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    // IPv6: unspecified, loopback, ULA, link-local, multicast, documentation
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "ff02::1", "2001:db8::1",
    // IPv4 hidden inside IPv6 — the classic filter bypass
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:a00:1",
    "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "64:ff9b::7f00:1", "::127.0.0.1",
    // Less common spellings of "not the internet": deprecated site-local, SIIT-translated IPv4, discard-only
    "fec0::1", "feff:ffff::1", "::ffff:0:7f00:1", "::ffff:0:a00:1", "::ffff:0:169.254.169.254", "100::1", "100::ffff:ffff:ffff:ffff",
  ])("refuses the non-public address %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it("refuses anything that is not a well-formed IP (fail closed)", () => {
    for (const junk of ["", "not-an-ip", "999.1.1.1", "1.2.3", "1.2.3.4.5", "::g", "12345::1", "1:2:3:4:5:6:7:8:9"]) {
      expect(isPublicAddress(junk), junk).toBe(false);
    }
  });
});

describe("safeFetchBytes", () => {
  let server: http.Server;
  let base: string;
  const hits = new Map<string, number>();
  const hit = (p: string) => hits.set(p, (hits.get(p) ?? 0) + 1);

  // The strict default would (correctly) refuse our loopback test server, so the
  // tests that need to reach it inject a predicate that allows only 127.0.0.1.
  const LOOPBACK_OK = { isAllowedAddress: (ip: string) => ip === "127.0.0.1" };
  const BODY = Buffer.from("hello-bytes");

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const p = req.url ?? "/";
      hit(p);
      if (p === "/ok") {
        res.writeHead(200, { "content-type": "image/png", "content-length": String(BODY.length) });
        res.end(BODY);
      } else if (p === "/redir") {
        res.writeHead(302, { location: "/ok" });
        res.end();
      } else if (p === "/loop") {
        res.writeHead(302, { location: "/loop" });
        res.end();
      } else if (p === "/to-private") {
        res.writeHead(302, { location: "http://10.0.0.1/secret" });
        res.end();
      } else if (p === "/to-metadata") {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
      } else if (p === "/to-file") {
        res.writeHead(302, { location: "file:///etc/passwd" });
        res.end();
      } else if (p === "/big") {
        res.writeHead(200, { "content-length": "2000000" });
        res.end(Buffer.alloc(2_000_000));
      } else if (p === "/endless") {
        // No content-length: a server that never stops talking.
        res.writeHead(200);
        const t = setInterval(() => res.write(Buffer.alloc(64 * 1024)), 1);
        req.on("close", () => clearInterval(t));
      } else if (p === "/slow") {
        // Accepts the request and never answers.
      } else if (p === "/404") {
        res.writeHead(404);
        res.end("nope");
      } else {
        res.writeHead(500);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => hits.clear());

  // ── the boundary itself ───────────────────────────────────────────────────

  it("fetches a public-looking URL and returns the bytes, content type and final URL", async () => {
    const r = await safeFetchBytes(`${base}/ok`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.bytes.equals(BODY)).toBe(true);
    expect(r.contentType).toBe("image/png");
    expect(r.finalUrl).toBe(`${base}/ok`);
  });

  it.each([
    "http://127.0.0.1:1/", "http://[::1]:1/", "http://[::ffff:7f00:1]:1/",
    "http://169.254.169.254/latest/meta-data/", "http://10.0.0.5/", "http://192.168.1.1/",
    "http://0.0.0.0:1/", "http://[fd00::1]/",
  ])("SSRF: refuses the literal address %s without connecting (strict default)", async (url) => {
    const r = await safeFetchBytes(url, { maxBytes: 1024 });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
  });

  it("SSRF: refuses non-canonical IPv4 spellings that WHATWG normalises (decimal, hex, octal, short)", async () => {
    for (const url of ["http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://127.1/"]) {
      const r = await safeFetchBytes(url, { maxBytes: 1024 });
      expect(r, url).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
    }
  });

  it("SSRF: refuses a NAME that resolves to a private address (checked at connect time, not just parse time)", async () => {
    // `localhost` resolves to loopback on every host; the strict default must refuse it.
    const r = await safeFetchBytes(`http://localhost:${new URL(base).port}/ok`, { maxBytes: 1024 });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
    expect(hits.get("/ok") ?? 0).toBe(0); // the server never saw a request
  });

  it("SSRF: the address that is validated is the address that is connected to (DNS-rebinding guard)", async () => {
    // Allow nothing: even though `localhost` resolves, the connect-time lookup must reject it.
    const r = await safeFetchBytes(`http://localhost:${new URL(base).port}/ok`, {
      maxBytes: 1024,
      isAllowedAddress: () => false,
    });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
    expect(hits.size).toBe(0);
  });

  it.each(["ftp://example.com/a.png", "file:///etc/passwd", "gopher://example.com/", "javascript:alert(1)", "not a url", ""])(
    "refuses a non-http(s) or malformed URL: %s",
    async (url) => {
      expect(await safeFetchBytes(url, { maxBytes: 1024 })).toMatchObject({ ok: false, reason: "BAD_URL" });
    },
  );

  // ── redirects are re-validated on EVERY hop ───────────────────────────────

  it("follows a redirect to an allowed address", async () => {
    const r = await safeFetchBytes(`${base}/redir`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.finalUrl).toBe(`${base}/ok`);
  });

  it("SSRF: a redirect to a private IP is refused and never requested", async () => {
    const r = await safeFetchBytes(`${base}/to-private`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
  });

  it("SSRF: a redirect to the cloud metadata address is refused", async () => {
    const r = await safeFetchBytes(`${base}/to-metadata`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "BLOCKED_HOST" });
  });

  it("SSRF: a redirect to a non-http scheme is refused", async () => {
    const r = await safeFetchBytes(`${base}/to-file`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "BAD_URL" });
  });

  it("gives up on a redirect loop instead of following it forever", async () => {
    const r = await safeFetchBytes(`${base}/loop`, { maxBytes: 1024, maxRedirects: 3, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "TOO_MANY_REDIRECTS" });
    expect(hits.get("/loop")).toBe(4); // the original + 3 redirects, then stop
  });

  // ── resource limits ───────────────────────────────────────────────────────

  it("refuses an oversized body announced by content-length before reading it", async () => {
    const r = await safeFetchBytes(`${base}/big`, { maxBytes: 1_000_000, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "TOO_LARGE" });
  });

  it("aborts a body that never ends once it passes maxBytes (no unbounded memory)", async () => {
    const r = await safeFetchBytes(`${base}/endless`, { maxBytes: 256 * 1024, timeoutMs: 5000, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "TOO_LARGE" });
  });

  it("times out on a server that accepts and never answers", async () => {
    const started = Date.now();
    const r = await safeFetchBytes(`${base}/slow`, { maxBytes: 1024, timeoutMs: 250, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "TIMEOUT" });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("reports a non-2xx status with the code", async () => {
    const r = await safeFetchBytes(`${base}/404`, { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "HTTP_STATUS", status: 404 });
  });

  it("reports a connection failure as NETWORK, not a throw", async () => {
    const r = await safeFetchBytes("http://127.0.0.1:1/", { maxBytes: 1024, ...LOOPBACK_OK });
    expect(r).toMatchObject({ ok: false, reason: "NETWORK" });
  });
});
