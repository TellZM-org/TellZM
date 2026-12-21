/**
 * OAuth 2.0 authorization code + PKCE service for the MCP surface.
 *
 * Scope, flow, and token decisions are pinned in:
 *   specs/027-mcp-oauth-server/research.md §Decision 2
 *   specs/027-mcp-oauth-server/contracts/oauth-flow.md
 *
 * Authorization codes live in Redis (10-min TTL, single use).
 * Access tokens and refresh tokens live in the `AssistantConnection` table
 * as BLAKE2b-256 hashes; plaintext is only ever in memory at issue time.
 */
import crypto from "node:crypto";
import type { PrismaClient, AssistantConnection } from "@prisma/client";
import type { Redis } from "ioredis";

// Access tokens are refreshed via the long-lived refresh token. A short access
// TTL means more frequent refreshes, and every refresh is a window in which a
// lost response or a concurrent refresh can drop the MCP connector to
// "not reachable". 12h keeps the window rare (≈2 refreshes/day) while a leaked
// access token still ages out the same day; revocation is immediate via
// AssistantConnection.revokedAt regardless. (Was 1h — see the refresh-stability
// fix for the flapping rationale.)
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 90; // 90 days (sliding; extended on each refresh)
const CODE_TTL_SECONDS = 600; // 10 minutes
const ACCESS_TOKEN_PREFIX = "ax_";
const REFRESH_TOKEN_PREFIX = "rx_";

export type AuthorizationCodePayload = {
  userId: string;
  clientId: string;
  workspaceId: string;
  scopes: string[];
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  // Feature 060 — multi-workspace policy. Persists through Redis ↔ token
  // exchange so the AssistantConnection row gets the right policy applied.
  workspacePolicyMode?: "include" | "exclude";
  workspacePolicyIds?: string[];
  // Feature 077 — MCP listing profile chosen at consent. Absent/uncertain → "full".
  toolProfile?: "agent" | "full";
};

function randomToken(prefix: string): string {
  return prefix + crypto.randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  // BLAKE2b-256 via Node's native `createHash`; output is 32 bytes hex.
  return crypto.createHash("blake2b512").update(token).digest("hex").slice(0, 64);
}

function verifyPkce(verifier: string, challenge: string): boolean {
  const computed = crypto
    .createHash("sha256")
    .update(verifier)
    .digest("base64url");
  // Timing-safe comparison
  const a = Buffer.from(computed);
  const b = Buffer.from(challenge);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class OAuthError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "OAuthError";
  }
}

// ─── Feature 077 — consent-time tool-profile resolution ───────
//
// Research R1 / FR-019 / SC-009: the only signals available at consent are
// the OAuthClient registration (name, vendor). A client is treated as a
// coding-agent client only when its registered name unambiguously matches a
// known coding agent (e.g. "Claude Code", distinct from claude.ai chat);
// vendor alone is too coarse (chat and coding-agent registrations can share
// vendor "claude"), so anything uncertain falls back to "full" — a possible
// chat client is never silently slimmed. The user's explicit consent-screen
// choice always wins over detection.
const CODING_AGENT_CLIENT_NAME_PATTERNS = [
  "claude code",
  "claude cli",
  "cursor",
  "opencode",
  "cline",
];

export function isCodingAgentClient(client: {
  name: string;
  vendor: string;
}): boolean {
  const name = client.name.toLowerCase();
  return CODING_AGENT_CLIENT_NAME_PATTERNS.some((p) => name.includes(p));
}

export function detectToolProfile(client: {
  name: string;
  vendor: string;
}): "agent" | "full" {
  return isCodingAgentClient(client) ? "agent" : "full";
}

export function resolveConsentToolProfile(
  client: { name: string; vendor: string },
  explicit?: unknown,
): "agent" | "full" {
  if (explicit === "agent" || explicit === "full") return explicit;
  return detectToolProfile(client);
}

// ─── Authorization codes (Redis) ──────────────────────────────

export async function storeAuthorizationCode(
  redis: Redis,
  payload: AuthorizationCodePayload,
): Promise<string> {
  const code = crypto.randomBytes(32).toString("base64url");
  await redis.set(
    `oauth:code:${code}`,
    JSON.stringify(payload),
    "EX",
    CODE_TTL_SECONDS,
  );
  return code;
}

async function consumeAuthorizationCode(
  redis: Redis,
  code: string,
): Promise<AuthorizationCodePayload | null> {
  const key = `oauth:code:${code}`;
  const raw = await redis.get(key);
  if (!raw) return null;
  // Single-use — delete immediately.
  await redis.del(key);
  try {
    return JSON.parse(raw) as AuthorizationCodePayload;
  } catch {
    return null;
  }
}

// ─── Token issuance ────────────────────────────────────────────

export async function exchangeCodeForTokens(
  prisma: PrismaClient,
  redis: Redis,
  params: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  },
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: string[];
}> {
  const payload = await consumeAuthorizationCode(redis, params.code);
  if (!payload) throw new OAuthError("invalid_grant", "Authorization code is invalid or expired");
  if (payload.clientId !== params.clientId)
    throw new OAuthError("invalid_grant", "client_id does not match code");
  if (payload.redirectUri !== params.redirectUri)
    throw new OAuthError("invalid_grant", "redirect_uri does not match code");
  if (!verifyPkce(params.codeVerifier, payload.codeChallenge))
    throw new OAuthError("invalid_grant", "PKCE verifier does not match challenge");

  const client = await prisma.oAuthClient.findUnique({
    where: { clientId: payload.clientId },
  });
  if (!client || !client.isEnabled)
    throw new OAuthError("invalid_client", "Unknown or disabled client");

  const accessToken = randomToken(ACCESS_TOKEN_PREFIX);
  const refreshToken = randomToken(REFRESH_TOKEN_PREFIX);

  const now = Date.now();
  // Feature 077 — persist consent-time listing profile. Default "full" when
  // the decision is absent or uncertain (research R1 / SC-009). Auto-detect
  // of coding-agent clients lives in the consent UI (T013); this path only
  // stores what consent already decided.
  const toolProfile =
    payload.toolProfile === "agent" || payload.toolProfile === "full"
      ? payload.toolProfile
      : "full";
  await prisma.assistantConnection.create({
    data: {
      userId: payload.userId,
      workspaceId: payload.workspaceId,
      oauthClientId: client.id,
      scopes: payload.scopes,
      accessTokenHash: hashToken(accessToken),
      refreshTokenHash: hashToken(refreshToken),
      accessTokenExpiresAt: new Date(now + ACCESS_TOKEN_TTL_SECONDS * 1000),
      refreshTokenExpiresAt: new Date(now + REFRESH_TOKEN_TTL_SECONDS * 1000),
      workspacePolicyMode: payload.workspacePolicyMode ?? null,
      workspacePolicyIds: payload.workspacePolicyIds ?? [],
      toolProfile,
    },
  });

  return {
    accessToken,
    refreshToken,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    scopes: payload.scopes,
  };
}

export async function refreshAccessToken(
  prisma: PrismaClient,
  params: { refreshToken: string; clientId: string },
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: string[];
  connectionId: string;
}> {
  const hash = hashToken(params.refreshToken);
  const connection = await prisma.assistantConnection.findFirst({
    where: { refreshTokenHash: hash, revokedAt: null },
    include: { oauthClient: true },
  });
  if (!connection) throw new OAuthError("invalid_grant", "Refresh token not recognised");
  if (
    connection.refreshTokenExpiresAt &&
    connection.refreshTokenExpiresAt.getTime() < Date.now()
  ) {
    throw new OAuthError("invalid_grant", "Refresh token has expired");
  }
  if (connection.oauthClient.clientId !== params.clientId) {
    throw new OAuthError("invalid_grant", "client_id does not match refresh token");
  }

  // Refuse to mint a new token pair for an archived user. The `revokedAt`
  // filter above already catches this once archiveUser sets it, but that is
  // a second, independent guard for a connection whose revocation didn't
  // land (a pre-fix row, a failed write) — the same belt-and-suspenders
  // pattern auth.plugin.ts uses for its Redis cache branch. Same refusal
  // shape as "refresh token not recognised": an archived user's refresh
  // token must look indistinguishable from one that was never valid.
  const user = await prisma.user.findFirst({
    where: { id: connection.userId, deletedAt: null },
    select: { id: true },
  });
  if (!user) {
    throw new OAuthError("invalid_grant", "Refresh token not recognised");
  }

  // We do NOT rotate the refresh token on refresh. Rotating it (replacing the
  // hash in the same write) invalidates the client's current refresh token the
  // instant a refresh succeeds, so a lost response or two concurrent refreshes
  // leave the client holding a dead token → `invalid_grant` → the MCP connector
  // drops to "not reachable" until a manual reconnect. Keeping the refresh token
  // stable removes that failure mode (RFC 6749 §6 permits it). The refresh token
  // stays revocable via AssistantConnection.revokedAt. We do slide its expiry
  // forward so connections in continuous use never hit the 90-day wall.
  const newAccess = randomToken(ACCESS_TOKEN_PREFIX);
  const now = Date.now();
  await prisma.assistantConnection.update({
    where: { id: connection.id },
    data: {
      accessTokenHash: hashToken(newAccess),
      accessTokenExpiresAt: new Date(now + ACCESS_TOKEN_TTL_SECONDS * 1000),
      refreshTokenExpiresAt: new Date(now + REFRESH_TOKEN_TTL_SECONDS * 1000),
    },
  });

  return {
    accessToken: newAccess,
    // Same refresh token the client sent — intentionally not rotated (see above).
    refreshToken: params.refreshToken,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    scopes: connection.scopes,
    connectionId: connection.id,
  };
}

// ─── Revocation & resolution ───────────────────────────────────

export async function revokeByToken(
  prisma: PrismaClient,
  token: string,
): Promise<void> {
  const hash = hashToken(token);
  await prisma.assistantConnection.updateMany({
    where: {
      OR: [{ accessTokenHash: hash }, { refreshTokenHash: hash }],
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
}

export type ResolvedConnection = AssistantConnection & {
  oauthClient: { vendor: string; name: string };
};

export async function resolveConnectionByAccessToken(
  prisma: PrismaClient,
  accessToken: string,
): Promise<ResolvedConnection | null> {
  const hash = hashToken(accessToken);
  const connection = await prisma.assistantConnection.findFirst({
    where: { accessTokenHash: hash, revokedAt: null },
    include: { oauthClient: { select: { vendor: true, name: true } } },
  });
  if (!connection) return null;
  if (connection.accessTokenExpiresAt.getTime() < Date.now()) return null;
  // Best-effort lastUsedAt refresh; fire-and-forget to keep the hot path fast.
  void prisma.assistantConnection
    .update({ where: { id: connection.id }, data: { lastUsedAt: new Date() } })
    .catch(() => undefined);
  return connection;
}
