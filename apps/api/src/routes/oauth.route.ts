import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import {
  exchangeCodeForTokens,
  refreshAccessToken,
  revokeByToken,
  storeAuthorizationCode,
  OAuthError,
  detectToolProfile,
  resolveConsentToolProfile,
  type AuthorizationCodePayload,
} from "../services/oauth.service.js";
import { SCOPES, isScope } from "../services/mcp/scope-guard.js";
import { success, error } from "../lib/response.js";
import { clientAddress } from "../lib/client-address.js";
import { PLAN_LIMIT_EXCEEDED } from "@axon/shared-types";
import { getMcpLimits, getEntitlements } from "../edition/entitlements.js";
import { getBillingPlanByKey } from "../services/billing-plan-read.service.js";
import { appUrl, mcpPublicOrigin, mcpResourceUrl } from "../lib/public-urls.js";

const SUPPORTED_SCOPES = [...SCOPES];

// ─── /register hardening (spec 078, T072 part B) ─────────────
//
// POST /register is public and unauthenticated, so it is capped per client
// address and its redirect_uris are validated before a client row is minted.

const REGISTER_LIMIT_PER_HOUR = 10;
const REGISTER_WINDOW_SECONDS = 60 * 60;
const registerRateKey = (addressHash: string) => `mcp:register:rate:${addressHash}`;

// Same privacy treatment as the demo limiter (demo-session.service.ts): key
// the counter on a truncated sha256 of the address, never the raw address.
function hashRegisterAddress(address: string): string {
  return createHash("sha256").update(address).digest("hex").slice(0, 24);
}

type RegisterRateLimitResult =
  | { limited: false }
  | { limited: true; retryAfterSeconds: number };

// Redis INCR + EXPIRE counter, same mechanics as the demo limiter
// (RATE_LIMIT_KEY / provisionSandbox). On Redis errors the check FAILS OPEN —
// a limiter outage must never block legitimate registration — and logs a
// warning, mirroring the repo's quota helpers (form-daily-submission-quota,
// daily-write-quota).
async function checkRegisterRateLimit(
  redis: Redis,
  address: string,
  log: FastifyInstance["log"],
): Promise<RegisterRateLimitResult> {
  const key = registerRateKey(hashRegisterAddress(address));
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, REGISTER_WINDOW_SECONDS);
    }
    if (count > REGISTER_LIMIT_PER_HOUR) {
      let retryAfterSeconds = REGISTER_WINDOW_SECONDS;
      try {
        const ttl = await redis.ttl(key);
        if (ttl > 0) retryAfterSeconds = ttl;
      } catch {
        // Keep the full window as the default Retry-After.
      }
      return { limited: true, retryAfterSeconds };
    }
    return { limited: false };
  } catch (err) {
    log.warn(
      { evt: "mcp.register.rate_limit", outcome: "fail_open", err },
      "register rate-limit check failed open",
    );
    return { limited: false };
  }
}

// Schemes never acceptable as a redirect target (OAuth 2.1 threat model).
const REFUSED_REDIRECT_SCHEMES = new Set([
  "javascript:",
  "data:",
  "file:",
  "vbscript:",
  "about:",
  "blob:",
]);

// http: is allowed ONLY for loopback hosts (OAuth 2.1 / RFC 8252 native-app
// loopback redirects). WHATWG URL keeps the brackets on IPv6 hostnames.
const LOOPBACK_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

type RedirectUriValidation =
  | { ok: true; uris: string[] }
  | { ok: false; description: string };

// Validate every redirect_uris entry per OAuth 2.1 / RFC 8252: absolute URL,
// https:, or http: on a loopback host, or a private-use custom scheme in
// reverse-DNS notation (contains a dot — e.g. com.example.app:/callback).
// Fragments are refused (a fragment never reaches the server and can be used
// to smuggle tokens), as are the dangerous schemes and plain http to
// non-loopback hosts. Checked against every redirect URI already registered
// in the repo (Claude/ChatGPT seeds, the n8n CLI example
// http://localhost:5678/rest/oauth2-credential/callback, and
// verify-mcp-isolation.ts's http://localhost/callback) — all still pass.
function validateRedirectUris(raw: unknown): RedirectUriValidation {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, description: "At least one redirect_uri is required" };
  }
  const entries: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") {
      return { ok: false, description: "Every redirect_uri must be a string" };
    }
    entries.push(entry.trim());
  }
  for (const uri of entries) {
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      return { ok: false, description: "redirect_uri must be an absolute URL" };
    }
    if (parsed.hash) {
      return { ok: false, description: "redirect_uri must not contain a fragment" };
    }
    if (REFUSED_REDIRECT_SCHEMES.has(parsed.protocol)) {
      return { ok: false, description: `redirect_uri scheme is not allowed: ${parsed.protocol}` };
    }
    if (parsed.protocol === "https:") {
      continue;
    }
    if (parsed.protocol === "http:") {
      if (LOOPBACK_HTTP_HOSTS.has(parsed.hostname)) {
        continue;
      }
      return {
        ok: false,
        description:
          "redirect_uri may only use http: for loopback hosts (localhost, 127.0.0.1, [::1])",
      };
    }
    // Any other scheme: private-use custom scheme for native apps only —
    // reverse-DNS notation contains a dot (RFC 8252 §7.1). Bare schemes
    // (myapp://) are refused.
    const scheme = parsed.protocol.slice(0, -1);
    if (scheme.includes(".")) {
      continue;
    }
    return { ok: false, description: `redirect_uri scheme is not allowed: ${parsed.protocol}` };
  }
  return { ok: true, uris: entries };
}

export default async function oauthRoute(fastify: FastifyInstance) {
  // ─── Discovery ────────────────────────────────────────────
  //
  // Per RFC 8414 / RFC 9728 / the MCP authorization spec, these metadata
  // documents live at origin root. Claude (and any spec-compliant MCP
  // client) fetches them from `/.well-known/...`, NOT from `/oauth/...`.
  // We serve both paths for flexibility.

  const wellKnownAuth = async (_req: unknown, reply: { send: (v: unknown) => unknown }) => {
    const origin = mcpPublicOrigin();
    return reply.send({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      registration_endpoint: `${origin}/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: SUPPORTED_SCOPES,
    });
  };
  const wellKnownResource = async (_req: unknown, reply: { send: (v: unknown) => unknown }) => {
    const origin = mcpPublicOrigin();
    const resource = mcpResourceUrl();
    return reply.send({
      resource,
      authorization_servers: [origin],
      scopes_supported: SUPPORTED_SCOPES,
      bearer_methods_supported: ["header"],
    });
  };

  fastify.get("/.well-known/oauth-authorization-server", wellKnownAuth);
  fastify.get("/.well-known/oauth-protected-resource", wellKnownResource);
  // RFC 9728 path suffix some MCP clients request on the resource URL.
  fastify.get("/.well-known/oauth-protected-resource/mcp", wellKnownResource);
  fastify.get("/.well-known/openid-configuration", async (_request, reply) => {
    return reply.status(404).send(error("NOT_FOUND", "Not found"));
  });
  // Backward-compatible aliases under /oauth/.well-known/*
  fastify.get("/oauth/.well-known/oauth-authorization-server", wellKnownAuth);
  fastify.get("/oauth/.well-known/oauth-protected-resource", wellKnownResource);

  // ─── Dynamic client registration (RFC 7591) ───────────────
  //
  // Claude and ChatGPT register themselves at runtime instead of asking the
  // user to configure a client_id. Each POST creates a new OAuthClient row
  // with a generated client_id and returns it in the standard RFC 7591
  // response shape.
  fastify.post<{
    Body: {
      redirect_uris?: string[];
      client_name?: string;
      token_endpoint_auth_method?: string;
    };
  }>("/register", async (request, reply) => {
    // Per-address cap (spec 078 T072 part B): at most 10 registrations per
    // hour per client address. Fails open on Redis errors (see
    // checkRegisterRateLimit); every attempt is counted.
    const rate = await checkRegisterRateLimit(fastify.redis, clientAddress(request), fastify.log);
    if (rate.limited) {
      reply.header("Retry-After", String(rate.retryAfterSeconds));
      return reply.status(429).send(
        error("RATE_LIMITED", "Too many client registrations from this address. Try again later."),
      );
    }

    const body = request.body ?? {};
    // Redirect-URI validation per OAuth 2.1 / RFC 8252 (see
    // validateRedirectUris) — refused with the OAuth error shape.
    const validation = validateRedirectUris(body.redirect_uris);
    if (!validation.ok) {
      return reply.status(400).send({
        error: "invalid_redirect_uri",
        error_description: validation.description,
      });
    }
    const redirectUris = validation.uris;
    // Generate a random client_id
    const clientId =
      "mcp_" +
      Buffer.from(
        await import("node:crypto").then((c) => c.randomBytes(16)),
      ).toString("hex");
    const name = body.client_name?.slice(0, 60) || "MCP Client";
    // Infer vendor from the redirect URI for audit attribution.
    const joined = redirectUris.join(" ").toLowerCase();
    const vendor = joined.includes("claude")
      ? "claude"
      : joined.includes("openai") || joined.includes("chatgpt")
        ? "chatgpt"
        : "other";
    const client = await fastify.prisma.oAuthClient.create({
      data: {
        name,
        vendor,
        clientId,
        redirectUris,
        isPublic: true,
        isEnabled: true,
      },
    });
    return reply.status(201).send({
      client_id: client.clientId,
      client_name: client.name,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
  });

  // ─── Client info (feature 077) ─────────────────────────────
  //
  // Public, non-sensitive lookup by client_id so the consent screen can
  // render the registered client name and pre-select the detected MCP tool
  // profile ("agent" for known coding-agent clients, else "full"). The
  // stored profile is still resolved server-side at consent — this only
  // seeds the UI default. Returns the same "not found" shape for unknown
  // and disabled clients to avoid client enumeration.
  fastify.get<{
    Querystring: { client_id?: string };
  }>("/oauth/client-info", async (request, reply) => {
    const clientId = request.query?.client_id ?? "";
    if (!clientId) {
      return reply
        .status(400)
        .send(error("VALIDATION", "Missing client_id"));
    }
    const client = await fastify.prisma.oAuthClient.findUnique({
      where: { clientId },
      select: { name: true, vendor: true, isEnabled: true },
    });
    if (!client || !client.isEnabled) {
      return reply.status(404).send(error("NOT_FOUND", "Unknown OAuth client"));
    }
    return reply.send(
      success({
        clientName: client.name,
        vendor: client.vendor,
        detectedToolProfile: detectToolProfile(client),
      }),
    );
  });

  // ─── Authorize (delegates to the Next.js consent screen) ──
  //
  // The browser flow is: client → /oauth/authorize → we redirect to
  // APP_ORIGIN/oauth/authorize?... where a Next.js page renders the consent
  // UI with the user's workspace picker + scope checkboxes. On approve,
  // the web app POSTs back to /oauth/authorize/consent with the selected
  // workspace + scopes, we persist the code in Redis, and respond with the
  // real redirect URL the browser should go to.

  fastify.get<{
    Querystring: Record<string, string>;
  }>("/oauth/authorize", async (request, reply) => {
    const q = request.query ?? {};
    // Forward every param through to the web consent page. The Next.js page
    // re-validates them, but an early sanity check gives better errors.
    if (q["response_type"] !== "code") {
      return reply
        .status(400)
        .send({ error: "unsupported_response_type", error_description: "response_type must be code" });
    }
    for (const required of ["client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method"]) {
      if (!q[required]) {
        return reply.status(400).send({
          error: "invalid_request",
          error_description: `Missing ${required}`,
        });
      }
    }
    if (q["code_challenge_method"] !== "S256") {
      return reply.status(400).send({
        error: "invalid_request",
        error_description: "code_challenge_method must be S256",
      });
    }
    // Scope sanity
    for (const s of (q["scope"] ?? "").split(/\s+/)) {
      if (!isScope(s)) {
        return reply.status(400).send({
          error: "invalid_scope",
          error_description: `Unknown scope: ${s}`,
        });
      }
    }

    const target = new URL(`${appUrl()}/oauth/authorize`);
    for (const [k, v] of Object.entries(q)) target.searchParams.set(k, v);
    return reply.redirect(target.toString(), 302);
  });

  // ─── Consent POST ─────────────────────────────────────────
  //
  // Called by the Next.js consent page after the user approves. The page
  // includes the user's Clerk-authenticated workspace selection + chosen
  // scopes. The API verifies the Clerk session just like any other route
  // (this endpoint is NOT in PUBLIC_PREFIXES — it is POSTed from the web
  // app with a Bearer token).
  //
  // To keep the MCP prefix open for unauthenticated OAuth clients, we route
  // the consent POST under /internal/oauth-consent which is authenticated
  // via the normal auth plugin.
  fastify.post<{
    Body: {
      clientId: string;
      redirectUri: string;
      state: string;
      scopes: string[];
      workspaceId: string;
      // Feature 060 — multi-workspace policy (optional; omit for legacy
      // single-workspace credentials).
      workspacePolicyMode?: "include" | "exclude";
      workspacePolicyIds?: string[];
      // Feature 077 — explicit tool-profile choice from the consent screen.
      // Absent/invalid → auto-detect from the OAuthClient registration,
      // falling back to "full" when uncertain (research R1 / SC-009).
      toolProfile?: "agent" | "full";
      codeChallenge: string;
      codeChallengeMethod: "S256";
    };
  }>("/internal/oauth-consent", async (request, reply) => {
    if (!request.user)
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = request.body;
    if (!body?.clientId || !body?.workspaceId || !Array.isArray(body?.scopes)) {
      return reply
        .status(400)
        .send(error("VALIDATION", "Missing clientId, workspaceId, or scopes"));
    }
    // Verify the selected default workspace belongs to the user
    const member = await fastify.prisma.workspaceMember.findFirst({
      where: { workspaceId: body.workspaceId, userId: request.user.id, isActive: true, workspace: { deletedAt: null } },
      select: { workspaceId: true },
    });
    if (!member) {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "You are not a member of the selected workspace"));
    }

    // Validate the multi-workspace policy (if provided).
    if (body.workspacePolicyMode) {
      if (
        body.workspacePolicyMode !== "include" &&
        body.workspacePolicyMode !== "exclude"
      ) {
        return reply
          .status(400)
          .send(
            error(
              "VALIDATION",
              "workspacePolicyMode must be 'include' or 'exclude'",
            ),
          );
      }
      const policyIds = body.workspacePolicyIds ?? [];
      if (policyIds.length > 0) {
        // Every ID in the policy must belong to this user (prevent IDOR).
        const memberships = await fastify.prisma.workspaceMember.findMany({
          where: { userId: request.user.id, workspaceId: { in: policyIds }, isActive: true, workspace: { deletedAt: null } },
          select: { workspaceId: true },
        });
        const ownedIds = new Set(memberships.map((m) => m.workspaceId));
        const foreignIds = policyIds.filter((id) => !ownedIds.has(id));
        if (foreignIds.length > 0) {
          return reply
            .status(403)
            .send(
              error(
                "FORBIDDEN",
                "Workspace policy includes workspaces you are not a member of.",
              ),
            );
        }
      }
    }

    // Capability check — user must have use_mcp_tools permission
    const { hasCapability: hasMcpCap } = await import("../services/permission-resolver.service.js");
    const canUseMcp = await hasMcpCap(fastify.prisma, request.user.id, body.workspaceId, "use_mcp_tools");
    if (!canUseMcp && !request.user.isSystemAdmin) {
      return reply.status(403).send(error("FORBIDDEN", "You do not have permission to use MCP tools. Contact your workspace admin."));
    }

    // Plan gating — admin may disable MCP on this plan, cap connection count,
    // or strip write scopes before the connection is minted.
    // System admins bypass all plan gates so they can always set up and test MCP.
    const mcpLimits = await getMcpLimits(fastify.prisma, body.workspaceId);
    const isAdmin = request.user.isSystemAdmin === true;

    if (!isAdmin && !mcpLimits.allowMcpConnections) {
      // Spec 078 T169: name the plan instead of "contact your workspace admin".
      const entitlements = await getEntitlements(fastify.prisma, { workspaceId: body.workspaceId });
      const plan = await getBillingPlanByKey(fastify.prisma, entitlements.planKey);
      const planName = plan?.name ?? entitlements.planKey;
      return reply
        .status(403)
        .send(
          error(
            "PLAN_CAPABILITY_REQUIRED",
            `MCP connector is not included in this workspace's ${planName} plan. Upgrade to use it.`,
          ),
        );
    }
    if (
      !isAdmin &&
      mcpLimits.maxMcpConnections !== null &&
      mcpLimits.maxMcpConnections >= 0
    ) {
      const activeCount = await fastify.prisma.assistantConnection.count({
        where: {
          userId: request.user.id,
          workspaceId: body.workspaceId,
          revokedAt: null,
        },
      });
      if (activeCount >= mcpLimits.maxMcpConnections) {
        // Spec 078 T169: the limit refusal names the plan, like the
        // capability refusal above it. Status stays 403.
        const entitlements = await getEntitlements(fastify.prisma, {
          workspaceId: body.workspaceId,
        });
        const plan = await getBillingPlanByKey(fastify.prisma, entitlements.planKey);
        const planName = plan?.name ?? entitlements.planKey;
        return reply
          .status(403)
          .send(
            error(
              PLAN_LIMIT_EXCEEDED,
              `Your ${planName} plan allows at most ${mcpLimits.maxMcpConnections} MCP connection(s) per workspace. Revoke an existing one first.`,
            ),
          );
      }
    }
    // If the plan disallows write scopes, silently strip them from the
    // requested set — unless the user is a system admin.
    if (!isAdmin && !mcpLimits.mcpAllowWriteScopes) {
      body.scopes = body.scopes.filter((s) => s.endsWith(".read"));
      if (body.scopes.length === 0) {
        return reply
          .status(400)
          .send(
            error(
              "VALIDATION",
              "Your plan only allows read-only MCP connections, but no read scopes were granted.",
            ),
          );
      }
    }
    // Verify the client + redirect URI
    const client = await fastify.prisma.oAuthClient.findUnique({
      where: { clientId: body.clientId },
    });
    if (!client || !client.isEnabled) {
      return reply.status(400).send(error("VALIDATION", "Unknown or disabled OAuth client"));
    }
    if (!client.redirectUris.includes(body.redirectUri)) {
      // Shared-n8n-client escape hatch (feature 060). When the client is
      // flagged allowAnyN8nCallback, accept any URL ending in n8n's
      // standard OAuth2 callback path. Lets us ship one OAuth client that
      // works against every user's self-hosted n8n install without
      // pre-registering each callback URL.
      const isN8nCallback =
        client.allowAnyN8nCallback &&
        /^https?:\/\/.+\/rest\/oauth2-credential\/callback\/?$/.test(body.redirectUri);
      if (!isN8nCallback) {
        return reply
          .status(400)
          .send(error("VALIDATION", `redirect_uri is not registered for this client`));
      }
    }
    // Validate scopes against the fixed set
    for (const s of body.scopes) {
      if (!isScope(s)) {
        return reply.status(400).send(error("VALIDATION", `Unknown scope: ${s}`));
      }
    }

    const payload: AuthorizationCodePayload = {
      userId: request.user.id,
      clientId: body.clientId,
      workspaceId: body.workspaceId,
      scopes: body.scopes,
      redirectUri: body.redirectUri,
      codeChallenge: body.codeChallenge,
      codeChallengeMethod: body.codeChallengeMethod,
      workspacePolicyMode: body.workspacePolicyMode,
      workspacePolicyIds: body.workspacePolicyIds,
      // Feature 077 — explicit user choice (validated to the enum) wins;
      // otherwise auto-detect a coding-agent client registration, defaulting
      // to "full" on any uncertainty. Only ever selects the listing profile.
      toolProfile: resolveConsentToolProfile(client, body.toolProfile),
    };
    const code = await storeAuthorizationCode(fastify.redis, payload);
    const redirect = new URL(body.redirectUri);
    redirect.searchParams.set("code", code);
    redirect.searchParams.set("state", body.state);
    return reply.send(success({ redirectUrl: redirect.toString() }));
  });

  // ─── Token endpoint ───────────────────────────────────────

  fastify.post("/oauth/token", async (request, reply) => {
    // Fastify parses urlencoded via the default parser; body can also be JSON.
    const body = request.body as Record<string, string> | null;
    if (!body) return reply.status(400).send({ error: "invalid_request" });
    const grantType = body["grant_type"];
    try {
      if (grantType === "authorization_code") {
        const code = body["code"];
        const clientId = body["client_id"];
        const redirectUri = body["redirect_uri"];
        const codeVerifier = body["code_verifier"];
        if (!code || !clientId || !redirectUri || !codeVerifier) {
          return reply.status(400).send({ error: "invalid_request" });
        }
        const result = await exchangeCodeForTokens(
          fastify.prisma,
          fastify.redis,
          { code, clientId, redirectUri, codeVerifier },
        );
        return reply.send({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          expires_in: result.expiresIn,
          token_type: "Bearer",
          scope: result.scopes.join(" "),
        });
      }
      if (grantType === "refresh_token") {
        const refreshToken = body["refresh_token"];
        const clientId = body["client_id"];
        if (!refreshToken || !clientId) {
          return reply.status(400).send({ error: "invalid_request" });
        }
        const result = await refreshAccessToken(fastify.prisma, {
          refreshToken,
          clientId,
        });
        // #5 observability: one grep-able line per successful refresh. clientId
        // is 1:1 with the AssistantConnection, so refresh health is visible
        // per-connection in the logs without a schema change.
        fastify.log.info(
          { evt: "mcp.oauth.refresh", outcome: "ok", clientId, connectionId: result.connectionId },
          "mcp oauth refresh ok",
        );
        return reply.send({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          expires_in: result.expiresIn,
          token_type: "Bearer",
          scope: result.scopes.join(" "),
        });
      }
      return reply.status(400).send({
        error: "unsupported_grant_type",
        error_description: `grant_type ${grantType} is not supported`,
      });
    } catch (e) {
      if (e instanceof OAuthError) {
        // #5 observability: a refresh that fails with invalid_grant is the exact
        // signature of a flapping MCP connector (dropped/stale refresh token).
        // Log it at warn, keyed on client_id, so the pattern is visible per
        // connection before a human reports "not reachable".
        if (grantType === "refresh_token") {
          fastify.log.warn(
            { evt: "mcp.oauth.refresh", outcome: "fail", code: e.code, clientId: body["client_id"] },
            "mcp oauth refresh failed",
          );
        }
        return reply.status(400).send({
          error: e.code,
          error_description: e.message,
        });
      }
      fastify.log.error({ err: e }, "oauth token endpoint failed");
      return reply.status(500).send({ error: "server_error" });
    }
  });

  // ─── Revoke ───────────────────────────────────────────────

  fastify.post("/oauth/revoke", async (request, reply) => {
    const body = request.body as Record<string, string> | null;
    const token = body?.["token"];
    // Per RFC 7009 always 200 to avoid token enumeration.
    if (token) {
      try {
        await revokeByToken(fastify.prisma, token);
      } catch {
        /* ignore */
      }
    }
    return reply.send({});
  });
}
