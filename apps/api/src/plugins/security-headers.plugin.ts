import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";

// Spec 078 T184 (research R43, FR-043) — the API's security headers. The web
// app sends the same values (apps/web/security-headers.js). Nothing frames an
// API response, so frame protection has no exception here, unlike the web's
// embeddable pages.
// R43: "The API sets the same basic headers in a response hook, with no new
// dependency." A header a route set itself is never overwritten: the hook
// fills only what is missing. Tested in __tests__/headers.test.ts on a bare
// Fastify instance — this file is a small plugin so the real server never has
// to boot for the suite.

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "content-security-policy": "frame-ancestors 'none'",
};

async function securityHeadersPlugin(fastify: FastifyInstance): Promise<void> {
  fastify.addHook("onSend", async (_request, reply) => {
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      if (reply.getHeader(key) === undefined) {
        reply.header(key, value);
      }
    }
  });
}

// fastify-plugin: break encapsulation so the hook applies to every route of
// the root instance, the way db.plugin.ts / auth.plugin.ts do.
export default fp(securityHeadersPlugin, { name: "security-headers" });
