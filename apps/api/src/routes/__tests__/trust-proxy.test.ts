import { describe, it, expect } from "vitest";
import Fastify from "fastify";

/**
 * trustProxy: 1 — Traefik is the sole reverse proxy hop. Fastify must trust
 * exactly one X-Forwarded-For entry so request.ip is the real client IP
 * Traefik saw, not a client-forged leftmost address.
 */
describe("Fastify trustProxy: 1", () => {
  it("request.ip resolves to the Traefik-appended (rightmost trusted) client", async () => {
    const app = Fastify({ trustProxy: 1 });
    app.get("/whoami", async (request) => ({ ip: request.ip }));
    await app.ready();

    // Client forges "1.1.1.1"; Traefik appends the real peer "9.9.9.9".
    // With trustProxy: 1 only the last hop is trusted → 9.9.9.9.
    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { "x-forwarded-for": "1.1.1.1, 9.9.9.9" },
      remoteAddress: "10.0.0.2", // the reverse proxy
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ip: "9.9.9.9" });
    await app.close();
  });

  it("trustProxy: true would trust the whole chain (do NOT use in prod)", async () => {
    const app = Fastify({ trustProxy: true });
    app.get("/whoami", async (request) => ({ ip: request.ip }));
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/whoami",
      headers: { "x-forwarded-for": "1.1.1.1, 9.9.9.9" },
      remoteAddress: "10.0.0.2",
    });
    // Documents the spoof risk of trustProxy: true — leftmost wins.
    expect(res.json()).toEqual({ ip: "1.1.1.1" });
    await app.close();
  });
});
