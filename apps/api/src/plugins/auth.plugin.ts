import fp from "fastify-plugin";
import { requestHostIsDedicatedMcpHost, usesDedicatedMcpHost } from "../lib/public-urls.js";
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import type { User } from "@axon/db";
import { error } from "../lib/response.js";
import { verifyInternalToken } from "../lib/internal-token.js";
import { ensurePersonalWorkspace } from "../services/personal-workspace.service.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { resolveToken as resolveDemoToken } from "../edition/demo.js";
import { resolveConnectionByAccessToken } from "../services/oauth.service.js";
import { isWorkspaceAllowedForConnection } from "../services/oauth-workspace-policy.js";
import { onUserSeen } from "../edition/site.js";
import { ACQUISITION_HEADER } from "@axon/shared-types";
import {
  isConfigured as authIsConfigured,
  provisionUser as authProvisionUser,
  verifySessionToken as authVerifySessionToken,
} from "../edition/auth.js";
import { AuthProvisionError } from "../edition/ports.js";
import { isEditionPublicRoute } from "../edition/public-routes.js";

/**
 * Spec 078 T231 — which Redis reads in this plugin are CACHE reads, and what a
 * failed one does. The user cache and the personal-workspace flag are caches:
 * a read that is refused or times out (the shared client's command timeout) is
 * a miss, and the database answers instead. Nothing that decides ADMISSION is
 * read from Redis here. Demo tokens, assistant (`ax_`) tokens and internal
 * tokens are resolved from the database or checked by signature, so a Redis
 * outage cannot turn a failed credential check into an accepted one.
 */
type CacheRead = { ok: true; value: string | null } | { ok: false };

async function readAuthCache(
  redis: Redis,
  key: string,
  label: string,
  log: FastifyBaseLogger,
): Promise<CacheRead> {
  try {
    return { ok: true, value: await redis.get(key) };
  } catch (err) {
    log.warn({ err, cache: label }, "auth cache read failed; using the database");
    return { ok: false };
  }
}

/** A cache write never delays or fails the request that triggered it. */
function writeAuthCache(label: string, log: FastifyBaseLogger, write: () => Promise<unknown>): void {
  write().catch((err: unknown) => {
    log.warn({ err, cache: label }, "auth cache write failed; continuing");
  });
}

/** A cache entry that does not parse is a miss, not a 401 for every request. */
function parseCachedUser(raw: string): User | null {
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

/**
 * Provision the personal workspace after the response, flag read included.
 * A failed flag read skips provisioning this time: during a Redis outage the
 * work it would trigger would otherwise repeat on every request.
 */
function provisionPersonalWorkspaceLazily(fastify: FastifyInstance, flagKey: string, userId: string): void {
  fireAndForget(
    (async () => {
      const flag = await readAuthCache(fastify.redis, flagKey, "personal-workspace", fastify.log);
      if (!flag.ok || flag.value) return;
      await ensurePersonalWorkspace(fastify.prisma, userId);
      writeAuthCache("personal-workspace", fastify.log, () =>
        fastify.redis.set(flagKey, "1", "EX", 3600),
      );
    })(),
    "auth:ensure-personal-workspace",
  );
}

export type AuthClaims = {
  /** Clerk's factor verification age: [firstFactor, secondFactor] in seconds.
   *  A second element of -1 means no second factor has ever been verified. */
  fva: [number, number] | null;
  /** Clerk session id — keys the SSO-origin marker written by the SAML SP. */
  sid: string | null;
};

/**
 * Which authentication path resolved `request.user`.
 *
 * "clerk" — a human, browser-originated person session (Clerk on the cloud
 * product, the built-in provider in the community edition); SSO/MFA policy
 * applies to it.
 * "machine" — a non-human caller (guest-demo session, internal short-lived
 * token, or an `ax_` MCP OAuth access token used against the REST API). It
 * has no second factor to enrol and no SSO session to establish, so
 * policy-enforcement.plugin.ts exempts it explicitly rather than inferring
 * the exemption from `authClaims` being empty — inference from absence would
 * also (wrongly) exempt a genuine Clerk user whose claims happened to be
 * missing, which is the opposite of what the exemption is for.
 */
export type AuthKind = "clerk" | "machine";

/** Pull the claims policy enforcement needs off an already-verified payload.
 *  Anything malformed becomes null: a policy check must never read a
 *  attacker-shaped claim as evidence of compliance. */
export function extractAuthClaims(payload: { fva?: unknown; sid?: unknown; [key: string]: unknown }): AuthClaims {
  const rawFva = payload.fva;
  const fva =
    Array.isArray(rawFva) && rawFva.length === 2 &&
    typeof rawFva[0] === "number" && typeof rawFva[1] === "number"
      ? ([rawFva[0], rawFva[1]] as [number, number])
      : null;
  const rawSid = payload.sid;
  return { fva, sid: typeof rawSid === "string" && rawSid ? rawSid : null };
}

declare module "fastify" {
  interface FastifyRequest {
    authClaims?: AuthClaims | null;
    authKind?: AuthKind | null;
  }
}

const PUBLIC_ROUTES = [
  { method: "GET", path: "/health" },
  // Spec 078 T105 (research R19) — readiness + liveness probes are public:
  // the hosting platform, the deploy smoke step and the uptime monitor poll
  // them anonymously (scripts/deploy-uat.sh, scripts/promote-validate.sh).
  // /health/ready still answers 503 when a dependency is degraded, and
  // /health/live carries no dependency state, so public-ness leaks nothing.
  { method: "GET", path: "/health/ready" },
  { method: "GET", path: "/health/live" },
  // MCP JSON-RPC endpoint (exact path — the `/mcp/` prefix below covers
  // sub-paths like /mcp/whoami, but the bare `/mcp` JSON-RPC surface needs
  // its own match). The endpoint handles its own Bearer-token auth via
  // resolveConnectionByAccessToken in mcp.route.ts.
  { method: "GET", path: "/mcp" },
  { method: "POST", path: "/mcp" },
  { method: "DELETE", path: "/mcp" },
  // Spec 078 phase 9 (T155) — the one-click unsubscribe surface. GET only
  // redirects to the web confirmation page (mail scanners follow it; it
  // changes nothing and never verifies the token, so its answer reveals
  // nothing). POST — the List-Unsubscribe-Post one-click target — is in
  // PUBLIC_POST_ROUTES below; both are rate-limited in the route.
  { method: "GET", path: "/email/unsubscribe" },
];

const PUBLIC_PREFIXES = [
  "/webhooks/",
  "/oauth/",
  "/mcp/",
  // 058 US 13 — public read-only share for a BaseView; gated by per-route token + rate-limit.
  "/v/",
  // 058 US 10 — public Form view; gated by per-route token + rate-limit.
  "/forms/views/",
  // 073 — public (anonymous) platform-Form submission; gated by per-route token + rate-limit.
  "/forms/public/",
  // Whiteboard / diagram thumbnails — visual previews keyed by 25-char CUID.
  // Not sensitive content; treat like public avatars. See thumbnails.route.ts.
  "/thumbnails/",
  // Locally-stored attachments. Public for the same reason as thumbnails:
  // the URL goes in <img src> / a new tab, neither of which can send an
  // Authorization header. Path carries a 32-hex random name.
  "/uploads/",
  // Feature 069 — exposed Data Table API read endpoints. Anonymous by
  // design in both access modes: "public" is gated by the opaque path token
  // alone, "authenticated" additionally requires a per-endpoint Bearer API
  // key checked inside data-table-api-public.route.ts itself (never a Clerk
  // session). Same shape as "/v/" above — per-route token + rate-limit.
  "/data-apis/",
  // Feature 074 — public formula run endpoint. Anonymous only for a pure,
  // acknowledged public formula; a data-reading / authenticated formula
  // additionally requires a per-endpoint Bearer API key, checked inside
  // formula-run-public.route.ts itself (never a Clerk session). Same shape
  // as "/data-apis/" above — per-route token + rate-limit.
  "/formula-apis/",
];

const PUBLIC_POST_ROUTES = [
  // Spec 078 phase 9: the one-click unsubscribe (List-Unsubscribe-Post
  // target). The signed token in the query/body is the credential; the route
  // is rate-limited 30/min per client address.
  "/email/unsubscribe",
];

/**
 * Spec 078 T069 — the anonymous published-page reader, as exact METHOD +
 * MATCHED ROUTE PATTERN pairs (request.routeOptions.url, the same matching
 * style isMcpHostRoute and ASSISTANT_TOKEN_ROUTE_ALLOWLIST use).
 *
 * Deliberately NOT a "/public/" prefix in PUBLIC_PREFIXES: a prefix would
 * silently make every future route registered under /public/ anonymous — and
 * today there is nothing else under /public/ to justify a prefix anyway.
 * A new public route must land here consciously, one pattern at a time.
 * These routes carry their own protection: the workspace/page slug pair
 * resolves to one uniform 404 in the service, and a password-protected page
 * is gated by the password in the POST body (wrong guesses capped 10/10min
 * per client address + page).
 */
const PUBLIC_ROUTE_PATTERNS: ReadonlyArray<{ method: string; pattern: string }> = [
  { method: "GET", pattern: "/public/:workspaceSlug/:pageSlug" },
  { method: "POST", pattern: "/public/:workspaceSlug/:pageSlug" },
  // Spec 078 T143 — the anonymous invite lookup. Public by design: the
  // invitee clicks the emailed link before having an account. The token in
  // the path (256 bits of entropy; only its hash is stored) is the
  // credential, the response carries a MASKED email only, and the route is
  // rate-limited 20/min per client address. Accept/decline are NOT public —
  // they require a signed-in person.
  { method: "GET", pattern: "/invites/:token" },
];

function isPublicRoute(method: string, url: string, pattern?: string): boolean {
  if (isEditionPublicRoute(method, url, pattern)) return true;
  if (pattern !== undefined) {
    for (const entry of PUBLIC_ROUTE_PATTERNS) {
      if (entry.method === method && entry.pattern === pattern) return true;
    }
  }
  for (const route of PUBLIC_ROUTES) {
    if (route.method === method && url === route.path) return true;
  }
  for (const prefix of PUBLIC_PREFIXES) {
    if (url.startsWith(prefix)) return true;
  }
  if (method === "POST" && PUBLIC_POST_ROUTES.includes(url)) return true;
  return false;
}

/**
 * Route PATTERNS that legitimately serve the assistant host (mcp.tellzm.com).
 * On that host the sign-in check below is skipped ONLY when the request
 * matched one of these; anything else answers 404 before any handler runs.
 *
 * The check keys on the MATCHED ROUTE PATTERN (request.routeOptions.url),
 * not the raw URL: mcp.route.ts registers its JSON-RPC endpoint at `/` and
 * `/:workspaceSlug`, so a raw URL like `/tasks` is indistinguishable from a
 * workspace slug by string matching. Only the pattern Fastify actually
 * routed to tells them apart — `/tasks` matches the static `/tasks` route
 * (not on this list, so refused), while `/acme` matches `/:workspaceSlug`
 * (on the list, so allowed through to its own handler auth). In an
 * `onRequest` hook Fastify has already routed the request; `routeOptions.url`
 * is `undefined` when nothing matched, which is refused like everything else.
 */
const MCP_HOST_ROUTE_PATTERNS = new Set([
  // mcp.route.ts — root JSON-RPC wire endpoint (legacy) + SSE 405 probe.
  "/",
  // mcp.route.ts — per-workspace JSON-RPC endpoint + SSE 405 probe.
  "/:workspaceSlug",
  // mcp.route.ts — same-host JSON-RPC endpoint (any-host, incl. mcp).
  "/mcp",
  // mcp.route.ts — legacy dev fallback.
  "/mcp/rpc",
  // mcp-whoami.route.ts — n8n Test Connection.
  "/mcp/whoami",
  // mcp-catalog.route.ts — public catalog.
  "/mcp/catalog",
  // oauth.route.ts — RFC 8414 / RFC 9728 discovery documents at origin root,
  // plus the backward-compatible aliases under /oauth/.well-known/*.
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/openid-configuration",
  "/oauth/.well-known/oauth-authorization-server",
  "/oauth/.well-known/oauth-protected-resource",
  // oauth.route.ts — dynamic client registration (RFC 7591) at origin root.
  "/register",
  // oauth.route.ts — the rest of the OAuth surface: consent-screen client
  // lookup, authorize redirect, token exchange/refresh, RFC 7009 revoke.
  "/oauth/client-info",
  "/oauth/authorize",
  "/oauth/token",
  "/oauth/revoke",
  // index.ts — health / readiness / liveness probes.
  "/health",
  "/health/ready",
  "/health/live",
]);

// Deliberately EXACT match only. A prefix exemption here would let any route
// someone later registers under those namespaces silently skip sign-in on the
// assistant host; a new route must land on this list consciously. Notably NOT
// exempt: /internal/oauth-consent, the signed-in route the web app calls on
// the main API host (it 404s on the assistant host — see the B drift-guard
// test in auth.mcp-host.test.ts, which fails if a module grows a route that
// is not on this list).
export function isMcpHostRoute(pattern: string | undefined): boolean {
  return pattern !== undefined && MCP_HOST_ROUTE_PATTERNS.has(pattern);
}

/**
 * Spec 078 T068 — the only route PATTERNS (method + matched route pattern,
 * `request.routeOptions.url` — the same matching style isMcpHostRoute uses)
 * that an `ax_` assistant (MCP OAuth) access token may be used on, besides
 * the assistant surface itself (`/mcp` + its own-auth routes, which are
 * public in this plugin and never reach the `ax_` branch).
 *
 * Exactly the webhook-subscription endpoints the n8n AxonTrigger node calls
 * on workflow activate/deactivate (feature 060). Those routes resolve the
 * AssistantConnection themselves from the Bearer token and write only in the
 * connection's own workspace, so the token is confined to the integration
 * surface it was issued for. Everything else answers 403
 * ASSISTANT_TOKEN_NOT_ALLOWED — previously the token was accepted on EVERY
 * ordinary REST route, so a token bound to one workspace could call any
 * route in any of its user's workspaces, with scopes unchecked.
 *
 * Deliberately exact method + pattern match only (like the MCP-host list): a
 * new integration route must land here consciously. An unmatched request
 * (no route → `request.routeOptions.url` undefined) is NOT refused here —
 * it falls through and Fastify answers 404 as before.
 *
 * `ASSISTANT_TOKEN_REST=allow` (read per request) restores the old
 * accept-everywhere behaviour for one release; each request that would have
 * been refused logs one warn line so the switch's use stays visible.
 */
const ASSISTANT_TOKEN_ROUTE_ALLOWLIST: ReadonlyArray<{ method: string; pattern: string }> = [
  // webhook-subscriptions.route.ts — n8n AxonTrigger subscribe (activate).
  { method: "POST", pattern: "/webhook-subscriptions" },
  // webhook-subscriptions.route.ts — n8n AxonTrigger unsubscribe (deactivate).
  { method: "DELETE", pattern: "/webhook-subscriptions/:endpointId" },
];

export default fp(async function authPlugin(fastify: FastifyInstance) {
  fastify.decorateRequest("user", null);
  fastify.decorateRequest("authClaims", null);
  fastify.decorateRequest("authKind", null);

  fastify.addHook("onRequest", async (request: FastifyRequest, reply) => {
    const url = request.url.split("?")[0] ?? request.url;
    // MCP host: skip the sign-in check ONLY for the assistant-surface routes
    // (matched route pattern — see isMcpHostRoute above). Those endpoints
    // perform their own auth (Bearer access token via
    // resolveConnectionByAccessToken, PKCE code via exchangeCodeForTokens,
    // etc.); discovery + dynamic client registration are intentionally
    // public. Everything else on that host is refused with 404 before any
    // handler runs — the Host header alone must never unlock the rest of the
    // API. As with the allow-listed routes, nothing sets request.user here.
    const hostHeader = String(request.headers.host ?? "");
    if (requestHostIsDedicatedMcpHost(hostHeader)) {
      if (isMcpHostRoute(request.routeOptions.url)) return;
      return reply.status(404).send(error("NOT_FOUND", "Not found"));
    }
    // Single-origin installs: OAuth discovery and the MCP wire at /mcp are
    // public on the app host (clients never use a separate assistant hostname).
    if (!usesDedicatedMcpHost() && isMcpHostRoute(request.routeOptions.url)) return;
    if (isPublicRoute(request.method, url, request.routeOptions.url)) return;

    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
    }

    const token = authHeader.slice(7);

    // Feature 060: guest-demo session tokens. The demo route mints an opaque
    // bearer like `demo:<64-hex>` and stores it in DemoSession. We look it up
    // here and inject the demo user; expired tokens are rejected as 401.
    if (token.startsWith("demo:")) {
      const resolved = await resolveDemoToken(fastify.prisma, token);
      if (!resolved || !resolved.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Demo session expired or invalid"));
      }
      request.user = resolved.user;
      // Machine identity: no second factor to enrol, no SSO session to
      // establish. See AuthKind above for why policy enforcement keys off
      // this explicit marker rather than inferring it from absent claims.
      request.authKind = "machine";
      return;
    }

    // Internal short-lived tokens (PR-O Phase B): used by Playwright when the
    // print page renders server-side and needs to call the API without a Clerk
    // session. Tokens are HMAC-signed `{ userId, resourceId, exp }` payloads
    // and live for 60 s. We bind `resourceId` into the token at mint time so
    // a leaked token only authorizes its single intended resource — but the
    // resource-binding check happens in the route handler, not here.
    if (token.startsWith("internal:")) {
      const payload = verifyInternalToken(token);
      if (!payload) {
        return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
      }
      const internalUser = await fastify.prisma.user.findFirst({
        where: { id: payload.userId, deletedAt: null },
      });
      if (!internalUser) {
        return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
      }
      request.user = internalUser;
      // Machine identity — see the "demo:" branch above and AuthKind's doc
      // comment for why this is exempt from SSO/MFA policy enforcement.
      request.authKind = "machine";
      return;
    }

    // Feature 060 / spec 078 T068 — MCP OAuth access tokens (prefix `ax_`)
    // are accepted ONLY on the assistant surface and the integration routes
    // built for it. The n8n community node + any external OAuth2 client
    // speaks Bearer tokens against the API; before T068 this branch accepted
    // the token on EVERY ordinary REST route, so a token issued to a scoped
    // assistant, bound to one workspace, could call any route in any
    // workspace its user belongs to (scopes unchecked; the workspace policy
    // only applied when the caller volunteered an X-Tellzm-Workspace-Slug
    // header).
    //
    // New rule: after the token resolves to a connection, the matched route
    // must be on ASSISTANT_TOKEN_ROUTE_ALLOWLIST (the n8n webhook-subscription
    // endpoints) — otherwise 403 ASSISTANT_TOKEN_NOT_ALLOWED. Scopes remain
    // unenforced here: no scope in SCOPES (services/mcp/scope-guard.ts)
    // covers webhook subscriptions and the n8n credential does not request
    // one, so there is nothing to enforce without inventing a scope. On an
    // allow-listed route the existing bindings still apply: the
    // X-Tellzm-Workspace-Slug check below, and per-resource RBAC downstream
    // (request.user keeps gating requirePermission). An invalid token keeps
    // answering 401; a route that does not exist keeps Fastify's 404 (the
    // allow-list check is skipped when nothing matched).
    //
    // Escape hatch: ASSISTANT_TOKEN_REST=allow (read per request) restores
    // the old accept-everywhere behaviour for one release; each request that
    // would have been refused logs one warn line.
    if (token.startsWith("ax_")) {
      const connection = await resolveConnectionByAccessToken(fastify.prisma, token);
      if (!connection) {
        return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
      }
      const routePattern = request.routeOptions.url;
      const isAssistantAllowedRoute =
        routePattern !== undefined &&
        ASSISTANT_TOKEN_ROUTE_ALLOWLIST.some(
          (entry) => entry.method === request.method && entry.pattern === routePattern,
        );
      if (routePattern !== undefined && !isAssistantAllowedRoute) {
        if (process.env["ASSISTANT_TOKEN_REST"] === "allow") {
          request.log.warn(
            { routePattern, method: request.method, connectionId: connection.id },
            "assistant token used on a non-assistant route (ASSISTANT_TOKEN_REST=allow; spec 078 T068)",
          );
        } else {
          // Logged so a client that still calls an ordinary route with a
          // token can be identified from the logs (never the token itself).
          request.log.warn(
            { routePattern, method: request.method, connectionId: connection.id },
            "assistant token refused on a non-assistant route (spec 078 T068)",
          );
          return reply.status(403).send(
            error(
              "ASSISTANT_TOKEN_NOT_ALLOWED",
              "This token works only on the assistant endpoint (/mcp) and the integration routes built for it.",
            ),
          );
        }
      }
      // If a workspace slug is supplied, validate it against the connection's
      // policy and resolve to a workspace id for downstream resolvers to use.
      const slug = request.headers["x-tellzm-workspace-slug"];
      if (typeof slug === "string" && slug.length > 0) {
        const ws = await fastify.prisma.workspace.findFirst({
          where: {
            slug,
            deletedAt: null,
            members: { some: { userId: connection.userId, isActive: true } },
          },
          select: { id: true, slug: true },
        });
        if (!ws) {
          return reply.status(404).send(error("NOT_FOUND", `Workspace "${slug}" not found`));
        }
        const ok = await isWorkspaceAllowedForConnection(
          fastify.prisma,
          {
            userId: connection.userId,
            workspaceId: connection.workspaceId,
            workspacePolicyMode: connection.workspacePolicyMode,
            workspacePolicyIds: connection.workspacePolicyIds,
          },
          ws.id,
        );
        if (!ok) {
          return reply
            .status(403)
            .send(
              error(
                "FORBIDDEN",
                `This credential is not authorized for workspace "${slug}".`,
              ),
            );
        }
      }
      const tokenUser = await fastify.prisma.user.findFirst({
        where: { id: connection.userId, deletedAt: null },
      });
      if (!tokenUser) {
        return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
      }
      request.user = tokenUser;
      // Machine identity — see the "demo:" branch above and AuthKind's doc
      // comment for why this is exempt from SSO/MFA policy enforcement.
      request.authKind = "machine";
      return;
    }

    if (!authIsConfigured()) {
      return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
    }

    try {
      const verified = await authVerifySessionToken(token);
      const clerkId = verified.sub;

      // Set before the cache branch below returns early — a cached user must
      // still carry claims, or policy enforcement sees nothing on most requests.
      request.authClaims = { fva: verified.fva, sid: verified.sid };
      // A genuine Clerk-verified human session — subject to SSO/MFA policy.
      // Set alongside authClaims for the same reason: the cache branch below
      // returns early, and enforcement must see this on every request.
      request.authKind = "clerk";

      // Check the Redis user cache first (TTL 5 minutes). A cache: a read that
      // fails (T231) is a miss, and the database below answers.
      const cacheKey = `user:${clerkId}`;
      const cacheRead = await readAuthCache(fastify.redis, cacheKey, "user", fastify.log);
      const cachedUser = cacheRead.ok && cacheRead.value ? parseCachedUser(cacheRead.value) : null;
      if (cachedUser) {
        // A cache entry is only ever written for a user who was active at
        // set-time (the DB lookup below filters deletedAt: null before
        // caching), so a truthy deletedAt here means the row was archived
        // *after* being cached and archiveUser's best-effort `redis.del`
        // either hasn't run yet or failed. Fail closed rather than trust a
        // stale positive: this is the same revocation guarantee the other
        // three lookups in this plugin already enforce, applied to the path
        // that skips the DB entirely.
        if (cachedUser.deletedAt) {
          return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
        }
        request.user = cachedUser;
        // Spec 078 phase 12 (T181, R42): the acquisition cookie's values ride
        // along in x-tellzm-acquisition on authenticated requests until the
        // API has stored them — ONCE, create-if-absent, only for an account
        // younger than 7 days (funnel.service). Off the request path, like
        // every other write here: a slow or failed store must not delay or
        // fail sign-in. This cache branch is the path most repeat requests
        // take, so the header is honoured here as well as below.
        fireAndForget(
          onUserSeen(
            fastify.prisma,
            { id: cachedUser.id, createdAt: cachedUser.createdAt },
            request.headers[ACQUISITION_HEADER],
          ),
          "auth:acquisition",
        );
        // Lazily provision personal workspace for cached users too
        provisionPersonalWorkspaceLazily(fastify, `pw:${clerkId}`, cachedUser.id);
        return;
      }

      let user = await fastify.prisma.user.findFirst({ where: { clerkId, deletedAt: null } });

      if (!user) {
        try {
          user = await authProvisionUser(clerkId, {
            prisma: fastify.prisma,
            redis: fastify.redis,
            log: fastify.log,
          });
        } catch (err) {
          if (err instanceof AuthProvisionError) {
            return reply.status(err.statusCode).send(error(err.code, err.message));
          }
          throw err;
        }
        if (!user) {
          return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
        }
      }

      request.user = user;
      // Spec 078 phase 12 (T181, R42): same acquisition contract as the
      // cache branch above. This is the path a BRAND-NEW row takes on its
      // very first request (the row may equally have come from the identity
      // provider's user.created webhook, or from a link to an existing row —
      // the create-if-absent store makes all of them one mechanism), so the
      // header must be read here too.
      fireAndForget(
        onUserSeen(
          fastify.prisma,
          { id: user.id, createdAt: user.createdAt },
          request.headers[ACQUISITION_HEADER],
        ),
        "auth:acquisition",
      );
      // Cache user in Redis for 5 minutes. Best-effort (T231): the request does
      // not wait for the write and does not fail on it.
      const userJson = JSON.stringify(user);
      writeAuthCache("user", fastify.log, () => fastify.redis.set(cacheKey, userJson, "EX", 300));

      // Lazily provision personal workspace (fire-and-forget).
      // Uses a short-lived Redis flag to avoid hitting the DB on every request.
      provisionPersonalWorkspaceLazily(fastify, `pw:${user.id}`, user.id);
    } catch {
      return reply.status(401).send(error("UNAUTHORIZED", "Invalid or missing authentication token"));
    }
  });
});
