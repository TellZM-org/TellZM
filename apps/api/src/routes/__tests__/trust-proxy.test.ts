import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import { trustOneProxy } from "../../lib/trust-proxy.js";

async function ipSeenFrom(remoteAddress: string): Promise<string> {
  const app = Fastify({ trustProxy: trustOneProxy });
  app.get("/whoami", async (request) => ({ ip: request.ip }));
  const res = await app.inject({ method: "GET", url: "/whoami", headers: { "x-forwarded-for": "1.1.1.1, 9.9.9.9" }, remoteAddress });
  await app.close();
  return res.json<{ ip: string }>().ip;
}

/**
 * trustOneProxy — Traefik is the sole reverse proxy hop. Fastify must trust
 * exactly one X-Forwarded-For entry so request.ip is the real client IP
 * Traefik saw, not a client-forged leftmost address.
 */
describe("Fastify trustProxy: trustOneProxy", () => {
  it("request.ip resolves to the Traefik-appended (rightmost trusted) client", async () => {
    const app = Fastify({ trustProxy: trustOneProxy });
    app.get("/whoami", async (request) => ({ ip: request.ip }));
    await app.ready();

    // Client forges "1.1.1.1"; Traefik appends the real peer "9.9.9.9".
    // With trustOneProxy only the last hop is trusted → 9.9.9.9.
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

  it.each(["10.0.0.2", "::ffff:172.18.0.5", "127.0.0.1", "::1", "fd12::7", "100.64.0.3"])("a proxy at %s is trusted", async (peer) => {
    expect(await ipSeenFrom(peer)).toBe("9.9.9.9");
  });

  it.each(["8.8.8.8", "2001:4860:4860::8888"])("a visitor at %s who reaches the API directly cannot choose an address", async (peer) => {
    expect(await ipSeenFrom(peer)).toBe(peer);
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
