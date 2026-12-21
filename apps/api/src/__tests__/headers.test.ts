/**
 * Spec 078 T184 (research R43, FR-043) — the API's security headers.
 *
 * The web app and the API send the same values for transport security,
 * content-type protection, referrer policy, permissions policy and frame
 * protection; the API does it from an `onSend` hook, with no new dependency.
 *
 * The hook lives in plugins/security-headers.plugin.ts so this suite can
 * register it on a bare Fastify instance — the real server in index.ts is
 * never started here.
 *
 * Cases:
 *   H1 — every response carries the headers with the exact values the
 *        web app uses;
 *   H2 — a header a route set itself is NEVER overwritten (the hook only
 *        fills what is missing);
 *   H3 — error and not-found replies carry the headers too (onSend runs on
 *        every reply, not only successful route handlers).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import securityHeadersPlugin from "../plugins/security-headers.plugin.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false });
  await app.register(securityHeadersPlugin);
  app.get("/plain", async () => ({ ok: true }));
  app.get("/custom-content-type", async (_request, reply) => {
    reply.header("X-Content-Type-Options", "keep-mine");
    return { ok: true };
  });
  app.get("/custom-hsts", async (_request, reply) => {
    reply.header("Strict-Transport-Security", "max-age=60");
    return { ok: true };
  });
  app.get("/custom-referrer", async (_request, reply) => {
    reply.header("Referrer-Policy", "no-referrer");
    return { ok: true };
  });
  app.get("/throws", async () => {
    throw new Error("boom");
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("every response carries the basic security headers", () => {
  it("H1: GET /plain sends the exact values the web app uses", async () => {
    const res = await app.inject({ method: "GET", url: "/plain" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    // FR-043 asks for these on both sites: nothing may put the API in a frame.
    expect(res.headers["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    expect(res.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
  });

  it("H3: a 404 not-found reply carries the headers too", async () => {
    const res = await app.inject({ method: "GET", url: "/missing" });
    expect(res.statusCode).toBe(404);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });

  it("H3: an error reply (thrown handler) carries the headers too", async () => {
    const res = await app.inject({ method: "GET", url: "/throws" });
    expect(res.statusCode).toBe(500);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });
});

describe("the hook never overwrites a header a route set", () => {
  it("H2: a route's own X-Content-Type-Options is kept", async () => {
    const res = await app.inject({ method: "GET", url: "/custom-content-type" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("keep-mine");
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });

  it("H2: a route's own Strict-Transport-Security is kept", async () => {
    const res = await app.inject({ method: "GET", url: "/custom-hsts" });
    expect(res.headers["strict-transport-security"]).toBe("max-age=60");
  });

  it("H2: a route's own Referrer-Policy is kept", async () => {
    const res = await app.inject({ method: "GET", url: "/custom-referrer" });
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });
});
