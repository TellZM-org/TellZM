import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { resolveConnectionByAccessToken } from "../services/oauth.service.js";
import {
  buildMcpServer,
  type McpToolProfile,
} from "../services/mcp/mcp-server.js";
import { checkRateLimit } from "../services/mcp/rate-limit.js";
import { mcpError } from "../lib/mcp-errors.js";
import { getMcpLimits, getEntitlements } from "../edition/entitlements.js";
import { getBillingPlanByKey } from "../services/billing-plan-read.service.js";
import { isWorkspaceAllowedForConnection } from "../services/oauth-workspace-policy.js";
import {
  mcpMissingBearerWwwAuthenticate,
  requestHostIsDedicatedMcpHost,
} from "../lib/public-urls.js";

/**
 * Effective MCP listing profile for a request (feature 077).
 * Valid `?profile=agent|full` wins; else stored connection.toolProfile;
 * else "full". Invalid query values are ignored (fall through). Selects the
 * tools/list surface only — never changes scopes.
 */
export function resolveEffectiveToolProfile(
  queryProfile: unknown,
  stored: string | null | undefined,
): McpToolProfile {
  if (queryProfile === "agent" || queryProfile === "full") return queryProfile;
  if (stored === "agent" || stored === "full") return stored;
  return "full";
}

/**
 * MCP HTTP transport.
 *
 * Claude (and every spec-compliant MCP client) posts JSON-RPC messages to the
 * URL the user entered in their integration settings. Our URL is
 * `https://mcp.tellzm.com`, so the MCP endpoint lives at the root path on the
 * MCP host. A stateless `StreamableHTTPServerTransport` from the official SDK
 * handles all protocol framing — initialize, capability negotiation,
 * tools/list, tools/call, and the optional server-to-client SSE stream.
 *
 * Session state is NOT persisted across requests (stateless mode via
 * `sessionIdGenerator: undefined`). Each POST creates a fresh Server +
 * transport pair bound to the resolved connection. This keeps the plumbing
 * simple and lets us scale horizontally — every API replica can serve any
 * request for any user.
 */
export default async function mcpRoute(fastify: FastifyInstance) {
  const isMcpHost = (request: FastifyRequest): boolean =>
    requestHostIsDedicatedMcpHost(String(request.headers["host"] ?? ""));

  // Paths we reserve at the root of the MCP host for OAuth / discovery.
  // A workspace slug collision with one of these is impossible because
  // workspace slugs never contain dots, and these paths start with `.well-known`
  // or `oauth` or `register`, all reserved by the OAuth RFC suite.
  const RESERVED_ROOT_PATHS = new Set([
    "",
    "oauth",
    "register",
    ".well-known",
    "mcp",
  ]);

  // GET / on the MCP host — the streamable-HTTP spec allows clients to open
  // an optional SSE stream for server-initiated messages. In stateless mode
  // we don't support it; respond 405 so clients fall back to POST.
  fastify.get("/", async (request, reply) => {
    if (!isMcpHost(request)) return reply.status(404).send();
    return reply.status(405).header("allow", "POST").send();
  });

  // Legacy root endpoint — kept for backwards compatibility with existing
  // connections that were configured before workspace-slug paths existed.
  // New connections should use /:workspaceSlug.
  fastify.post("/", async (request, reply) => {
    if (!isMcpHost(request)) return reply.status(404).send();
    return handleMcpRequest(fastify, request, reply, null);
  });

  // GET /:workspaceSlug on the MCP host — same 405 semantics as root.
  fastify.get<{ Params: { workspaceSlug: string } }>(
    "/:workspaceSlug",
    async (request, reply) => {
      if (!isMcpHost(request)) return reply.status(404).send();
      const slug = request.params.workspaceSlug.toLowerCase();
      if (RESERVED_ROOT_PATHS.has(slug)) return reply.status(404).send();
      return reply.status(405).header("allow", "POST").send();
    },
  );

  // Per-workspace MCP endpoint. Clients enter
  // `https://mcp.tellzm.com/<workspaceSlug>` and the access token's bound
  // workspace MUST match the slug — a mismatch rejects with 403 so a token
  // issued for workspace A can't be used at workspace B's URL.
  fastify.post<{ Params: { workspaceSlug: string } }>(
    "/:workspaceSlug",
    async (request, reply) => {
      if (!isMcpHost(request)) return reply.status(404).send();
      const slug = request.params.workspaceSlug.toLowerCase();
      if (RESERVED_ROOT_PATHS.has(slug)) return reply.status(404).send();
      return handleMcpRequest(fastify, request, reply, slug);
    },
  );

  // Legacy non-MCP-host fallback used in dev.
  fastify.post("/mcp/rpc", async (request, reply) => {
    return handleMcpRequest(fastify, request, reply, null);
  });

  // Same-host MCP JSON-RPC endpoint. Works on any host (api.tellzm.com,
  // mcp.tellzm.com, custom). This is what n8n + other OAuth2 clients hit —
  // they refuse to send the Bearer token cross-host, so the MCP wire has to
  // live on the same origin as the credential's `accessTokenUrl`.
  fastify.post("/mcp", async (request, reply) => {
    return handleMcpRequest(fastify, request, reply, null);
  });
  fastify.get("/mcp", async (_request, reply) => {
    // Streamable HTTP spec: GET on the endpoint is for optional SSE.
    // Stateless server replies 405 so clients fall back to POST.
    return reply.status(405).header("allow", "POST").send();
  });
}

async function handleMcpRequest(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  expectedWorkspaceSlug: string | null,
): Promise<unknown> {
  const authHeader = request.headers["authorization"];
  if (!authHeader || typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    // Tell Claude where to find the OAuth metadata so it can initiate the flow.
    reply.header("WWW-Authenticate", mcpMissingBearerWwwAuthenticate());
    return reply.status(401).send(mcpError("UNAUTHORIZED", "Missing Bearer token"));
  }
  const token = authHeader.slice(7);
  const connection = await resolveConnectionByAccessToken(fastify.prisma, token);
  if (!connection) {
    reply.header(
      "WWW-Authenticate",
      'Bearer error="invalid_token", error_description="Invalid or expired access token"',
    );
    return reply.status(401).send(mcpError("UNAUTHORIZED", "Invalid or expired access token"));
  }

  // Feature 060 — multi-workspace credentials let the client pick which
  // workspace this request acts on. Honor `X-Tellzm-Workspace-Slug` (or the
  // URL slug) when present; otherwise fall back to the connection's default
  // workspace.
  const requestedSlug =
    expectedWorkspaceSlug ??
    (typeof request.headers["x-tellzm-workspace-slug"] === "string"
      ? (request.headers["x-tellzm-workspace-slug"] as string)
      : null);

  if (requestedSlug) {
    // After the Company feature, slug is unique per Company (composite
    // unique on companyId + slug), not globally. Scope the lookup to
    // workspaces the connected user is a member of so a same-named
    // workspace in a foreign Company can never be picked up.
    const target = await fastify.prisma.workspace.findFirst({
      where: {
        slug: requestedSlug,
        deletedAt: null,
        members: { some: { userId: connection.userId, isActive: true } },
      },
      select: { id: true, slug: true, deletedAt: true },
    });
    if (!target || target.deletedAt) {
      return reply
        .status(404)
        .send(mcpError("NOT_FOUND", `Workspace "${requestedSlug}" not found.`));
    }
    const allowed = await isWorkspaceAllowedForConnection(
      fastify.prisma,
      {
        userId: connection.userId,
        workspaceId: connection.workspaceId,
        workspacePolicyMode: connection.workspacePolicyMode,
        workspacePolicyIds: connection.workspacePolicyIds,
      },
      target.id,
    );
    if (!allowed) {
      return reply
        .status(403)
        .send(
          mcpError(
            "FORBIDDEN",
            `This credential is not authorized for workspace "${requestedSlug}". Re-authorize and include it in your workspace policy.`,
          ),
        );
    }
    // Override for the rest of the request flow.
    connection.workspaceId = target.id;
  }

  const mcpLimits = await getMcpLimits(fastify.prisma, connection.workspaceId);

  // Look up whether the connected user is a system admin — admins bypass
  // plan gates and rate limits so they can always test their own MCP setup.
  //
  // This is also the ONLY user load on the default (no workspace-slug)
  // request path — the slug path above re-derives the workspace through a
  // `members: { some: { isActive: true } }` filter, but a request with no
  // `X-Tellzm-Workspace-Slug` header skips that filter entirely and would
  // otherwise never notice the connection's underlying user was archived.
  // `resolveConnectionByAccessToken` only checks `revokedAt` on the
  // connection itself (see oauth.service.ts), so an archived user whose
  // AssistantConnection row predates archival — or one from before this
  // fix — must be caught here. Refuse with the same 401 shape used for an
  // unresolved connection above: an archived user's token should be
  // indistinguishable from an invalid one.
  const connectedUser = await fastify.prisma.user.findFirst({
    where: { id: connection.userId, deletedAt: null },
    select: { isSystemAdmin: true },
  });
  if (!connectedUser) {
    reply.header(
      "WWW-Authenticate",
      'Bearer error="invalid_token", error_description="Invalid or expired access token"',
    );
    return reply.status(401).send(mcpError("UNAUTHORIZED", "Invalid or expired access token"));
  }
  const isAdmin = connectedUser.isSystemAdmin === true;

  // Plan gate — admin may disable MCP for this tier entirely.
  // System admins bypass this gate. Spec 078 T169: the refusal answers
  // PLAN_CAPABILITY_REQUIRED and names the plan instead of pointing at the
  // workspace admin.
  if (!isAdmin && mcpLimits && mcpLimits.allowMcpConnections === false) {
    const entitlements = await getEntitlements(fastify.prisma, {
      workspaceId: connection.workspaceId,
    });
    const plan = await getBillingPlanByKey(fastify.prisma, entitlements.planKey);
    const planName = plan?.name ?? entitlements.planKey;
    return reply.status(403).send(
      mcpError(
        "PLAN_CAPABILITY_REQUIRED",
        `MCP connector is not included in your ${planName} plan. Upgrade to use it.`,
      ),
    );
  }

  const rl = await checkRateLimit(
    fastify.redis,
    connection.id,
    connection.workspaceId,
    mcpLimits?.mcpRateLimitPerMinute ?? null,
    isAdmin,
  );
  if (!rl.allowed) {
    return reply.status(429).send(
      mcpError("RATE_LIMITED", "Rate limit exceeded", { retryAfterMs: rl.retryAfterMs }),
    );
  }

  // Listing profile (feature 077): ?profile= → stored toolProfile → "full".
  // Applied after workspace resolution; consumed only by tools/list.
  const queryObj = request.query as Record<string, unknown> | undefined;
  const effectiveProfile = resolveEffectiveToolProfile(
    queryObj?.["profile"],
    connection.toolProfile,
  );

  // Build per-request Server + stateless transport, wire them together, hand
  // the raw Node req/res to the SDK's handleRequest. The SDK writes the
  // JSON-RPC response (or SSE frames) directly to the underlying socket, so
  // we tell Fastify to stop managing the reply lifecycle with `reply.hijack()`.
  const server = await buildMcpServer(connection, {
    prisma: fastify.prisma,
    isSystemAdmin: isAdmin,
    // Without this, every mutating tool writes correctly and silently — the
    // viewer keeps seeing stale state until they refresh.
    socketService: fastify.socketService ?? null,
    toolProfile: effectiveProfile,
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true, // return JSON instead of SSE when the client doesn't ask for a stream
  });

  try {
    await server.connect(transport);
    reply.hijack();
    await transport.handleRequest(request.raw, reply.raw, request.body);
  } catch (err) {
    fastify.log.error({ err, tool: "mcp.handleRequest" }, "MCP transport failed");
    // If we already hijacked, we can't use reply.send anymore — write directly.
    if (!reply.raw.headersSent) {
      reply.raw.statusCode = 500;
      reply.raw.setHeader("content-type", "application/json");
      reply.raw.end(
        JSON.stringify(mcpError("INTERNAL", err instanceof Error ? err.message : "Unknown error")),
      );
    }
  } finally {
    // Close the per-request Server so it releases its internal state.
    await server.close().catch(() => undefined);
  }
  return reply;
}
