/**
 * Regression tests for the MCP-host allow-list in auth.plugin.ts (hotfix 078,
 * H2). Written before the fix; the fix is in, so every case must pass. The
 * history below explains what the allow-list replaced.
 *
 * Before the fix, auth.plugin.ts returned early for ANY request whose Host
 * header is `mcp.tellzm.com`:
 *
 *     const host = (request.headers.host ?? "").toLowerCase().split(":")[0];
 *     if (host === "mcp.tellzm.com") return;
 *
 * That is an unconditional bypass: every route on the API — not just the
 * assistant (MCP/OAuth) surface — is reachable anonymously by anyone who can
 * set a Host header. The fix replaced the unconditional `return` with an
 * allow-list of exact MATCHED ROUTE PATTERNS that belong to the assistant
 * host; everything else on that host gets 404.
 *
 * This file pins both halves of that contract:
 *   - M1/M2/M4 (failed before the fix): ordinary routes (gallery, tasks)
 *     were served anonymously on the MCP host.
 *   - M3/M5/M6/M7/M8/M9 (passed before and after): the assistant
 *     surface (well-known discovery, MCP wire endpoints, OAuth endpoints,
 *     health) plus the api-host control — unchanged behaviour the allow-list
 *     must not break.
 *
 * Harness: mirrors auth-unarchived-user.test.ts — bare `Fastify()`, real
 * `prisma` (from __tests__/setup.js) and a real ioredis handle on
 * REDIS_URL, the REAL auth plugin, then the four assistant route modules in
 * the order index.ts registers them (oauth → mcp-whoami → mcp-catalog →
 * mcp). All four register cleanly in a test app; none needed stubbing.
 * The health routes are defined inline in index.ts and cannot be imported,
 * so they (plus the gallery/tasks routes, whose modules pull in far more of
 * the API than this file needs) are stubbed at the same method+path patterns,
 * with `200 { leaked: true }` bodies standing in for "the route handler ran".
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import cors from "@fastify/cors";
import { prisma } from "../../__tests__/setup.js";
import authPlugin, { isMcpHostRoute } from "../auth.plugin.js";
import oauthRoute from "../../routes/oauth.route.js";
import mcpWhoamiRoute from "../../routes/mcp-whoami.route.js";
import mcpCatalogRoute from "../../routes/mcp-catalog.route.js";
import mcpRoute from "../../routes/mcp.route.js";

process.env["CLERK_SECRET_KEY"] ??= "sk_test_auth_mcp_host_suite";

/** Cloud layout — pinned by T012; env is read when public-urls helpers run. */
const DEDICATED_APP_URL = "https://tellzm.com";
const DEDICATED_API_URL = "https://api.tellzm.com";
const DEDICATED_MCP_ORIGIN = "https://mcp.tellzm.com";
const MCP_HOST = "mcp.tellzm.com";
const API_HOST = "api.tellzm.com";

const SHARED_ORIGIN = "https://shared.example.test";
const SHARED_HOST = "shared.example.test";

const PUBLIC_URL_ENV_KEYS = ["APP_URL", "API_PUBLIC_URL", "MCP_PUBLIC_ORIGIN"] as const;
let savedPublicUrlEnv: Record<string, string | undefined> = {};

function applyDedicatedCloudPublicUrls(): void {
  process.env["APP_URL"] = DEDICATED_APP_URL;
  process.env["API_PUBLIC_URL"] = DEDICATED_API_URL;
  process.env["MCP_PUBLIC_ORIGIN"] = DEDICATED_MCP_ORIGIN;
}

function restorePublicUrlEnv(): void {
  for (const key of PUBLIC_URL_ENV_KEYS) {
    const value = savedPublicUrlEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
// A workspace-slug-shaped single segment that is NOT one of mcp.route.ts's
// RESERVED_ROOT_PATHS ("", "oauth", "register", ".well-known", "mcp").
const WORKSPACE_SLUG = "acme-workspace";

// How many times the M11 /tasks stub handlers ran — must stay 0 on a 404.
const tasksStubCalls = { post: 0, patch: 0, delete: 0 };

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379");

// The auth plugin's 401 body — the shape a bypassed route must NEVER return.
function isAuthPlugin401Body(body: Record<string, unknown>): boolean {
  const err = body["error"] as { code?: unknown; message?: unknown } | undefined;
  return (
    err?.code === "UNAUTHORIZED" &&
    err?.message === "Invalid or missing authentication token"
  );
}

function jsonBody(res: { body: string }): Record<string, unknown> {
  try {
    return JSON.parse(res.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(authPlugin);
  // Same order as src/index.ts: oauth, mcp-whoami, mcp-catalog, mcp.
  await app.register(oauthRoute);
  await app.register(mcpWhoamiRoute);
  await app.register(mcpCatalogRoute);
  await app.register(mcpRoute);

  // Stands-in for ordinary API routes with no auth check of their own
  // (the real modules register dozens of routes this file doesn't need).
  // A 200 here means "the request reached a route handler" — exactly what
  // the MCP-host bypass must stop allowing.
  app.get("/gallery/page-templates", async () => ({ leaked: true }));
  // Single-segment: must not be mistaken for the MCP pattern /:workspaceSlug.
  app.get("/tasks", async () => ({ leaked: true }));
  // M11 — the other verbs /tasks would carry in the real API. The counters
  // prove the 404 came from the auth plugin, not from a handler that ran
  // and merely answered 404 itself.
  app.post("/tasks", async () => {
    tasksStubCalls.post += 1;
    return { leaked: true };
  });
  app.patch("/tasks/abc", async () => {
    tasksStubCalls.patch += 1;
    return { leaked: true };
  });
  app.delete("/tasks/abc", async () => {
    tasksStubCalls.delete += 1;
    return { leaked: true };
  });
  // The three health routes are inline in index.ts — registered here as the
  // same method+path patterns with the same 200 { status: "ok" } shape.
  app.get("/health", async () => ({ status: "ok" }));
  app.get("/health/ready", async () => ({ status: "ok" }));
  app.get("/health/live", async () => ({ status: "ok" }));
  await app.ready();
  return app;
}

let app: FastifyInstance;

beforeAll(async () => {
  for (const key of PUBLIC_URL_ENV_KEYS) savedPublicUrlEnv[key] = process.env[key];
  applyDedicatedCloudPublicUrls();
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);
  restorePublicUrlEnv();
});

/** M1/M2/M4 — the hole. Each of these FAILS today (200 + leaked body). */
describe("ordinary routes on the MCP host are not anonymously reachable", () => {
  it("M1: GET /gallery/page-templates with Host mcp.tellzm.com and no token gets 404, not the handler body", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/gallery/page-templates",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("leaked");
  });

  it("M2: GET /tasks (single segment) with Host mcp.tellzm.com and no token gets 404, not the handler body", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/tasks",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("leaked");
  });

  it("M4a: the bypass matches the host case-insensitively — Host MCP.TELLZM.COM gets 404 too", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/gallery/page-templates",
      headers: { host: "MCP.TELLZM.COM" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("leaked");
  });

  it("M4b: the bypass ignores the port — Host mcp.tellzm.com:443 gets 404 too", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/gallery/page-templates",
      headers: { host: "mcp.tellzm.com:443" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("leaked");
  });

  /** Must PASS today: an unknown path is a plain Fastify 404 either way. */
  it("M3: GET /no/such/route is 404 on the MCP host", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/no/such/route",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
  });
});

/**
 * M6 — every MCP wire endpoint the assistant route files define, with no
 * Authorization header. Each response must come from the ROUTE HANDLER:
 * the JSON-RPC handlers 401 with their own `WWW-Authenticate` header and
 * `Missing Bearer token` message (the auth plugin would say "Invalid or
 * missing authentication token"); the transport-discovery GETs 405 with
 * `allow: POST`; the catalog is public and 200s.
 */
describe("MCP wire endpoints keep serving anonymously on the MCP host", () => {
  const wirePosts = [
    { url: "/", note: "legacy root JSON-RPC endpoint" },
    { url: `/${WORKSPACE_SLUG}`, note: "per-workspace JSON-RPC endpoint" },
    { url: "/mcp", note: "same-host JSON-RPC endpoint" },
    { url: "/mcp/rpc", note: "dev fallback JSON-RPC endpoint" },
  ];

  it.each(wirePosts)(
    "M6: POST $url ($note) answers 401 + WWW-Authenticate from the route handler, not the auth plugin",
    async ({ url }) => {
      const res = await app.inject({
        method: "POST",
        url,
        headers: { host: MCP_HOST, "content-type": "application/json" },
        payload: {},
      });
      expect(res.statusCode).toBe(401);
      expect(res.headers["www-authenticate"]).toContain("Bearer");
      const body = jsonBody(res);
      const meta = body["_meta"] as
        | { error?: { code?: unknown; message?: unknown } }
        | undefined;
      expect(meta?.error?.code).toBe("UNAUTHORIZED");
      expect(meta?.error?.message).toBe("Missing Bearer token");
      expect(isAuthPlugin401Body(body)).toBe(false);
      expect(res.headers["www-authenticate"]).toBe(
        `Bearer realm="mcp.tellzm.com", resource_metadata="${DEDICATED_MCP_ORIGIN}/.well-known/oauth-protected-resource"`,
      );
    },
  );

  const transport405s = [
    { url: "/", note: "root SSE probe" },
    { url: `/${WORKSPACE_SLUG}`, note: "per-workspace SSE probe" },
    { url: "/mcp", note: "/mcp SSE probe" },
  ];

  it.each(transport405s)(
    "M6: GET $url ($note) answers 405 allow:POST from the route handler",
    async ({ url }) => {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { host: MCP_HOST },
      });
      expect(res.statusCode).toBe(405);
      expect(res.headers["allow"]).toBe("POST");
    },
  );

  it("M6: GET /mcp/whoami answers 401 + WWW-Authenticate from the route handler, not the auth plugin", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/mcp/whoami",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("Bearer");
    const body = jsonBody(res);
    const err = body["error"] as { code?: unknown; message?: unknown } | undefined;
    expect(err?.code).toBe("UNAUTHORIZED");
    expect(err?.message).toBe("Missing Bearer token");
    expect(isAuthPlugin401Body(body)).toBe(false);
  });

  it("M6: GET /mcp/catalog answers 200 from the route handler (public catalog)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/mcp/catalog",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(200);
    const body = jsonBody(res);
    expect(body["success"]).toBe(true);
  });
});

/**
 * M5 — RFC 8414 / RFC 9728 discovery documents, served at origin root by
 * oauth.route.ts (plus the /oauth/.well-known/ aliases). Must stay public.
 */
describe("OAuth discovery stays public on the MCP host", () => {
  const discovery = [
    { url: "/.well-known/oauth-authorization-server", key: "authorization_endpoint" },
    { url: "/.well-known/oauth-protected-resource", key: "authorization_servers" },
    { url: "/oauth/.well-known/oauth-authorization-server", key: "authorization_endpoint" },
    { url: "/oauth/.well-known/oauth-protected-resource", key: "authorization_servers" },
  ];

  it.each(discovery)("M5: GET $url is 200 and serves the $key metadata", async ({ url, key }) => {
    const res = await app.inject({
      method: "GET",
      url,
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(200);
    const body = jsonBody(res);
    expect(body[key]).toBeDefined();
  });

  it("M5: GET /.well-known/oauth-protected-resource/mcp matches the resource document without /mcp", async () => {
    const base = await app.inject({
      method: "GET",
      url: "/.well-known/oauth-protected-resource",
      headers: { host: MCP_HOST },
    });
    const mcp = await app.inject({
      method: "GET",
      url: "/.well-known/oauth-protected-resource/mcp",
      headers: { host: MCP_HOST },
    });
    expect(base.statusCode).toBe(200);
    expect(mcp.statusCode).toBe(200);
    expect(jsonBody(mcp)).toEqual(jsonBody(base));
  });

  it("M5: GET /.well-known/openid-configuration is 404 without a redirect", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/.well-known/openid-configuration",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
    expect(res.headers["location"]).toBeUndefined();
    const body = jsonBody(res);
    expect(body["success"]).toBe(false);
  });

  it("M5: discovery documents use the dedicated MCP public origin (cloud layout)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/.well-known/oauth-authorization-server",
      headers: { host: MCP_HOST },
    });
    const body = jsonBody(res);
    expect(body["issuer"]).toBe(DEDICATED_MCP_ORIGIN);
    expect(body["authorization_endpoint"]).toBe(`${DEDICATED_MCP_ORIGIN}/oauth/authorize`);
    expect(body["token_endpoint"]).toBe(`${DEDICATED_MCP_ORIGIN}/oauth/token`);

    const resourceRes = await app.inject({
      method: "GET",
      url: "/.well-known/oauth-protected-resource",
      headers: { host: MCP_HOST },
    });
    const resourceBody = jsonBody(resourceRes);
    expect(resourceBody["resource"]).toBe(DEDICATED_MCP_ORIGIN);
    expect(resourceBody["authorization_servers"]).toEqual([DEDICATED_MCP_ORIGIN]);
  });
});

/**
 * M7 — every OAuth endpoint (read off oauth.route.ts: register, client-info,
 * authorize, token, revoke) with an empty/minimal body. Each must reach its
 * route handler and return today's status — never a blanket 404 and never
 * the auth plugin's 401 body.
 */
describe("OAuth endpoints reach their handlers with empty bodies on the MCP host", () => {
  /** Guard shared by every M7 case: neither a 404 nor the auth plugin's 401. */
  function expectNot404AndNotAuth401(res: { statusCode: number; body: string }): void {
    expect(res.statusCode).not.toBe(404);
    if (res.statusCode === 401) {
      expect(isAuthPlugin401Body(jsonBody(res))).toBe(false);
    }
  }

  it("M7: POST /register with an empty body returns 400 invalid_redirect_uri from the handler", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/register",
      headers: { host: MCP_HOST, "content-type": "application/json" },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expectNot404AndNotAuth401(res);
    const body = jsonBody(res);
    expect(body["error"]).toBe("invalid_redirect_uri");
  });

  it("M7: GET /oauth/client-info without client_id returns 400 VALIDATION from the handler", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oauth/client-info",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(400);
    expectNot404AndNotAuth401(res);
    const body = jsonBody(res);
    const err = body["error"] as { code?: unknown } | undefined;
    expect(err?.code).toBe("VALIDATION");
  });

  it("M7: GET /oauth/authorize without params returns 400 unsupported_response_type from the handler", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oauth/authorize",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(400);
    expectNot404AndNotAuth401(res);
    const body = jsonBody(res);
    expect(body["error"]).toBe("unsupported_response_type");
  });

  it("M7: POST /oauth/token with no body returns 400 invalid_request from the handler", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(400);
    expectNot404AndNotAuth401(res);
    const body = jsonBody(res);
    expect(body["error"]).toBe("invalid_request");
  });

  it("M7: POST /oauth/revoke with an empty body returns 200 from the handler", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/oauth/revoke",
      headers: { host: MCP_HOST, "content-type": "application/json" },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expectNot404AndNotAuth401(res);
  });
});

/** M8 — health stays public on the MCP host (stubs for index.ts's inline routes). */
describe("health routes stay public on the MCP host", () => {
  it.each(["/health", "/health/ready", "/health/live"] as const)(
    "M8: GET %s answers 200 { status: ok }",
    async (url) => {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { host: MCP_HOST },
      });
      expect(res.statusCode).toBe(200);
      expect(jsonBody(res)["status"]).toBe("ok");
    },
  );
});

/** M9 — control: on the normal API host the auth plugin still does its job. */
describe("control — a different host still enforces bearer auth", () => {
  it("M9: GET /gallery/page-templates on the API host is 401 with the auth plugin body", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/gallery/page-templates",
      headers: { host: API_HOST },
    });
    expect(res.statusCode).toBe(401);
    expect(isAuthPlugin401Body(jsonBody(res))).toBe(true);
  });

  it("M9: GET /health on the API host is 200 (public route)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { host: API_HOST },
    });
    expect(res.statusCode).toBe(200);
    expect(jsonBody(res)["status"]).toBe("ok");
  });

  it("M9: GET /.well-known/oauth-authorization-server on the API host is 401 today (not in PUBLIC_PREFIXES — pinned as-is)", async () => {
    // Behaviour note: the discovery documents are only public on the MCP
    // host; on api.tellzm.com the auth plugin 401s them today because
    // "/.well-known/" is not in PUBLIC_PREFIXES. This case pins whatever the
    // plugin does today so the allow-list change cannot silently move it.
    const res = await app.inject({
      method: "GET",
      url: "/.well-known/oauth-authorization-server",
      headers: { host: API_HOST },
    });
    expect(res.statusCode).toBe(401);
    expect(isAuthPlugin401Body(jsonBody(res))).toBe(true);
  });
});

/**
 * M10–M12 — follow-up refusals on the assistant host: the signed-in consent
 * route, non-GET verbs on ordinary routes, and paths that only LOOK like
 * assistant paths. The 404 must come from the auth plugin before any
 * handler runs — never from a bypassed handler.
 */
describe("more assistant-host requests are refused before any handler runs", () => {
  it("M10: POST /internal/oauth-consent with no credentials gets 404 — the handler must not run", async () => {
    // If the handler ever ran, it would answer 401 "Not authenticated"
    // (its own check), so a 404 with the plugin's NOT_FOUND code proves
    // the auth plugin blocked the request.
    const res = await app.inject({
      method: "POST",
      url: "/internal/oauth-consent",
      headers: { host: MCP_HOST, "content-type": "application/json" },
      payload: {},
    });
    expect(res.statusCode).toBe(404);
    const body = jsonBody(res);
    const err = body["error"] as { code?: unknown; message?: unknown } | undefined;
    expect(err?.code).toBe("NOT_FOUND");
    expect(err?.message).toBe("Not found");
  });

  it("M11: POST /tasks with no credentials gets 404 and the stub handler never runs", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/tasks",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("leaked");
    expect(tasksStubCalls.post).toBe(0);
  });

  it("M11: PATCH /tasks/abc with no credentials gets 404 and the stub handler never runs", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/tasks/abc",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("leaked");
    expect(tasksStubCalls.patch).toBe(0);
  });

  it("M11: DELETE /tasks/abc with no credentials gets 404 and the stub handler never runs", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: "/tasks/abc",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("leaked");
    expect(tasksStubCalls.delete).toBe(0);
  });

  it("M12: GET /oauth/does-not-exist gets 404 (matches no route)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oauth/does-not-exist",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
  });

  it("M12: GET /mcp/does-not-exist gets 404 (matches no route)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/mcp/does-not-exist",
      headers: { host: MCP_HOST },
    });
    expect(res.statusCode).toBe(404);
  });
});

/**
 * B — drift guard that cannot go stale: a dedicated app registers ONLY the
 * four real assistant route modules (same order as src/index.ts), collecting
 * every registered pattern with an onRoute hook added BEFORE the modules.
 * Every collected pattern must be on the auth plugin's assistant-host
 * allow-list, except exactly /internal/oauth-consent (the signed-in route
 * the web app calls on the main API host). A route added to any of those
 * modules later fails here until someone consciously extends the
 * allow-list. Fastify's automatic HEAD duplicates for GET routes and the
 * "*" catch-all are ignored.
 */
describe("the assistant-host allow-list covers every route the assistant modules register", () => {
  it("B: isMcpHostRoute(pattern) is true for every registered pattern except /internal/oauth-consent", async () => {
    const patterns: string[] = [];
    const collectorApp = Fastify();
    collectorApp.addHook("onRoute", (routeOptions) => {
      if (routeOptions.method === "HEAD") return;
      const url: string | undefined = routeOptions.url;
      if (url === undefined || url === "*") return;
      patterns.push(url);
    });
    await collectorApp.register(oauthRoute);
    await collectorApp.register(mcpWhoamiRoute);
    await collectorApp.register(mcpCatalogRoute);
    await collectorApp.register(mcpRoute);
    await collectorApp.ready();
    await collectorApp.close();

    // The exception must be real — a silent rename would otherwise make the
    // filter below vacuously pass.
    expect(patterns).toContain("/internal/oauth-consent");
    const offList = patterns.filter(
      (p) => p !== "/internal/oauth-consent" && !isMcpHostRoute(p),
    );
    expect(offList).toEqual([]);
  });
});

/**
 * M13 — browser preflight on the assistant host. A browser-based assistant
 * client (origin https://claude.ai) preflights POST /mcp with OPTIONS.
 * @fastify/cors registered BEFORE the auth plugin — the same order and the
 * same options as src/index.ts — answers a valid preflight from its own
 * onRequest hook with 204 before the auth plugin's assistant-host 404 rule
 * can run. This pins that the 404 rule does not break that preflight.
 */
describe("a browser preflight on the assistant host is answered by CORS, not the 404 rule", () => {
  it("M13: OPTIONS /mcp from https://claude.ai gets 204 with access-control-allow-origin", async () => {
    const preflightApp = Fastify();
    preflightApp.decorate("prisma", prisma);
    preflightApp.decorate("redis", redis);
    // Same options as src/index.ts's cors registration.
    await preflightApp.register(cors, {
      origin: (origin, cb) => {
        // Allow no-origin requests (curl, server-to-server).
        if (!origin) return cb(null, true);
        const appUrl = process.env["APP_URL"];
        const allowed = [
          ...(appUrl ? [appUrl] : []),
          "http://localhost:3000",
          // MCP web clients
          "https://claude.ai",
          "https://www.claude.ai",
          "https://chat.openai.com",
          "https://chatgpt.com",
        ];
        if (allowed.includes(origin)) return cb(null, true);
        return cb(new Error("Not allowed by CORS"), false);
      },
      credentials: true,
      // X-Auth-Policy-Warning (policy-enforcement.plugin.ts, warn mode) must
      // be readable by the web app's JS across the tellzm.com ->
      // api.tellzm.com cross-origin boundary.
      exposedHeaders: ["X-Auth-Policy-Warning"],
    });
    await preflightApp.register(authPlugin);
    await preflightApp.register(oauthRoute);
    await preflightApp.register(mcpWhoamiRoute);
    await preflightApp.register(mcpCatalogRoute);
    await preflightApp.register(mcpRoute);
    await preflightApp.ready();

    try {
      const res = await preflightApp.inject({
        method: "OPTIONS",
        url: "/mcp",
        headers: {
          host: MCP_HOST,
          origin: "https://claude.ai",
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization,content-type",
        },
      });
      expect(res.statusCode).toBe(204);
      expect(res.headers["access-control-allow-origin"]).toBe("https://claude.ai");
    } finally {
      await preflightApp.close();
    }
  });
});

/**
 * Single-origin layout (community): MCP_PUBLIC_ORIGIN unset — the assistant
 * wire lives at /mcp on the app host; ordinary routes are not 404'd there.
 */
describe("single shared origin assistant layout", () => {
  let sharedApp: FastifyInstance;

  beforeAll(async () => {
    process.env["APP_URL"] = SHARED_ORIGIN;
    process.env["API_PUBLIC_URL"] = `${SHARED_ORIGIN}/api`;
    delete process.env["MCP_PUBLIC_ORIGIN"];
    sharedApp = await buildApp();
  });

  afterAll(async () => {
    await sharedApp.close();
    applyDedicatedCloudPublicUrls();
  });

  it("GET /gallery/page-templates on the shared host is 401, not 404", async () => {
    const res = await sharedApp.inject({
      method: "GET",
      url: "/gallery/page-templates",
      headers: { host: SHARED_HOST },
    });
    expect(res.statusCode).toBe(401);
    expect(isAuthPlugin401Body(jsonBody(res))).toBe(true);
  });

  it("POST / on the shared host is 404 (MCP wire is /mcp, not root)", async () => {
    const res = await sharedApp.inject({
      method: "POST",
      url: "/",
      headers: { host: SHARED_HOST, "content-type": "application/json" },
      payload: {},
    });
    expect(res.statusCode).toBe(404);
  });

  it("POST /mcp on the shared host 401s with installation metadata", async () => {
    const res = await sharedApp.inject({
      method: "POST",
      url: "/mcp",
      headers: { host: SHARED_HOST, "content-type": "application/json" },
      payload: {},
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toBe(
      `Bearer realm="${SHARED_HOST}", resource_metadata="${SHARED_ORIGIN}/.well-known/oauth-protected-resource"`,
    );
  });

  it("OAuth discovery on the shared host points at the same origin", async () => {
    const res = await sharedApp.inject({
      method: "GET",
      url: "/.well-known/oauth-authorization-server",
      headers: { host: SHARED_HOST },
    });
    expect(res.statusCode).toBe(200);
    const body = jsonBody(res);
    expect(body["issuer"]).toBe(SHARED_ORIGIN);
    expect(body["authorization_endpoint"]).toBe(`${SHARED_ORIGIN}/oauth/authorize`);

    const resourceRes = await sharedApp.inject({
      method: "GET",
      url: "/.well-known/oauth-protected-resource",
      headers: { host: SHARED_HOST },
    });
    expect(jsonBody(resourceRes)["resource"]).toBe(`${SHARED_ORIGIN}/mcp`);
  });
});
