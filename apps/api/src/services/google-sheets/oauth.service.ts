/**
 * OAuth service for Google Sheets integration.
 *
 * Handles authorize URL construction, code exchange, token refresh,
 * revocation, and credential encryption/decryption. JWT state parameter
 * per research.md Decision 5. Per-field encryption per Decision 6.
 */
import { google } from "googleapis";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { GoogleSheetsCredentials } from "@axon/shared-types";
import { encryptString, decryptString } from "../../lib/crypto.js";
import { googleSheetsConfig } from "./config.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { hasCapability } from "../permission-resolver.service.js";
import type { DetailedResult } from "../../lib/service-result.js";

const SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.readonly",
];

type StateToken = {
  workspaceId: string;
  userId: string;
  direction?: "pull" | "push";
  nonce: string;
  exp: number;
};

const STATE_TTL_MS = 10 * 60_000;

/** HMAC-SHA256-signed state token: base64url(JSON) + "." + base64url(HMAC). */
function signState(payload: StateToken): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", googleSheetsConfig.jwtSecret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function verifyStateToken(token: string): StateToken {
  const parts = token.split(".");
  if (parts.length !== 2) throw new Error("Invalid state format");
  const [body, mac] = parts as [string, string];
  const expected = createHmac("sha256", googleSheetsConfig.jwtSecret).update(body).digest("base64url");
  const given = Buffer.from(mac);
  const expectedBuf = Buffer.from(expected);
  if (given.length !== expectedBuf.length || !timingSafeEqual(given, expectedBuf)) {
    throw new Error("State signature mismatch");
  }
  const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as StateToken;
  if (parsed.exp < Date.now()) throw new Error("State expired");
  return parsed;
}

export function buildAuthorizeUrl(input: {
  workspaceId: string;
  userId: string;
  direction?: "pull" | "push";
}): string {
  const oauth2Client = new google.auth.OAuth2(
    googleSheetsConfig.clientId,
    googleSheetsConfig.clientSecret,
    googleSheetsConfig.redirectUri,
  );
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const payload: StateToken = {
    workspaceId: input.workspaceId,
    userId: input.userId,
    direction: input.direction,
    nonce,
    exp: Date.now() + STATE_TTL_MS,
  };
  const state = signState(payload);
  return oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: SCOPES,
    state,
  });
}

export function verifyState(state: string, currentUserId: string): StateToken {
  const decoded = verifyStateToken(state);
  if (decoded.userId !== currentUserId) {
    throw new Error("State user mismatch");
  }
  return decoded;
}

export async function exchangeCodeForTokens(code: string): Promise<{
  refreshToken: string;
  accessToken: string;
  expiryDate: number;
  email: string;
}> {
  const oauth2Client = new google.auth.OAuth2(
    googleSheetsConfig.clientId,
    googleSheetsConfig.clientSecret,
    googleSheetsConfig.redirectUri,
  );
  const { tokens } = await oauth2Client.getToken(code);
  if (!tokens.refresh_token || !tokens.access_token) {
    throw new Error("Google did not return a refresh token — ensure prompt=consent and access_type=offline");
  }
  oauth2Client.setCredentials(tokens);

  // Fetch the connected user's email for display
  const userInfo = await google.oauth2({ version: "v2", auth: oauth2Client }).userinfo.get();
  const email = userInfo.data.email;
  if (!email) throw new Error("Could not determine Google account email");

  return {
    refreshToken: tokens.refresh_token,
    accessToken: tokens.access_token,
    expiryDate: tokens.expiry_date ?? Date.now() + 3600_000,
    email,
  };
}

export function encryptCredentials(input: {
  refreshToken: string;
  accessToken: string;
  expiryDate: number;
  email: string;
}): GoogleSheetsCredentials {
  return {
    refreshToken: encryptString(input.refreshToken, googleSheetsConfig.encryptionKey),
    accessToken: encryptString(input.accessToken, googleSheetsConfig.encryptionKey),
    accessTokenExpiresAt: new Date(input.expiryDate).toISOString(),
    googleAccountEmail: input.email,
    grantedScopes: SCOPES,
  };
}

export function decryptRefreshToken(creds: GoogleSheetsCredentials): string {
  return decryptString(creds.refreshToken, googleSheetsConfig.encryptionKey);
}

// ─── Caller-scoped access (spec 078 T076, review R3 F4) ─────────────────────

/** Who may connect Google Sheets and use the connection (spec 088). A stranger gets the answer of a missing workspace. */
export async function mayConnectGoogleSheets(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ error: "NOT_FOUND" | "FORBIDDEN"; message: string } | null> {
  if (!(await isActiveWorkspaceMember(prisma, workspaceId, userId))) return { error: "NOT_FOUND", message: "Not found" };
  if (await hasCapability(prisma, userId, workspaceId, "manage_integrations")) return null;
  return { error: "FORBIDDEN", message: 'You need the right "Manage Integrations" to connect Google Sheets.' };
}

/** The address of Google's consent page, for somebody who may connect and has no connection yet. */
export async function startGoogleSheetsConnection(
  prisma: PrismaClient,
  input: { workspaceId: string; userId: string; direction?: "pull" | "push" },
): Promise<DetailedResult<{ authorizeUrl: string }>> {
  const refusal = await mayConnectGoogleSheets(prisma, input.workspaceId, input.userId);
  if (refusal) return refusal;
  const existingIntegrationId = await findOwnActiveIntegration(prisma, input.workspaceId, input.userId);
  if (existingIntegrationId) {
    return {
      error: "DUPLICATE_INTEGRATION",
      message: "You already have a Google Sheets integration",
      details: { existingIntegrationId },
    };
  }
  return { data: { authorizeUrl: buildAuthorizeUrl(input) } };
}

/**
 * The caller's OWN active GOOGLE_SHEETS integration for `workspaceId` — or
 * null. Review R3 F4: the creator must ALSO be an ACTIVE member of a LIVE
 * workspace (isActive membership, workspace not deleted, user not deleted), so
 * a deactivated member (or a member of a soft-deleted workspace) can no longer
 * reach the workspace's stored Google credential through the wizard routes.
 * The same holds for somebody who lost "Manage Integrations" (spec 088).
 */
export async function findOwnActiveIntegration(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<string | null> {
  if (await mayConnectGoogleSheets(prisma, workspaceId, userId)) return null;
  const integration = await prisma.integration.findFirst({
    where: { workspaceId, provider: "GOOGLE_SHEETS", isActive: true, createdById: userId },
    select: { id: true },
  });
  return integration?.id ?? null;
}

/**
 * Authorisation for POST /integrations/google/oauth/disconnect. Review R3 F4:
 * an active workspace admin disconnects as before; the CREATOR may disconnect
 * only when they are ALSO an active member of the integration's live
 * workspace — the old `isCreator` branch that skipped the membership check is
 * gone. A caller with no active membership answers NOT_FOUND (a deactivated
 * member is a stranger — indistinguishable from a missing integration, spec
 * 078 §2); an active member without the right keeps FORBIDDEN.
 */
export async function authorizeDisconnect(
  prisma: PrismaClient,
  input: { workspaceId: string; integrationId: string; userId: string },
): Promise<{ ok: true } | { ok: false; code: "NOT_FOUND" | "FORBIDDEN" }> {
  const integration = await prisma.integration.findFirst({
    where: { id: input.integrationId, workspaceId: input.workspaceId, provider: "GOOGLE_SHEETS" },
    select: { id: true, createdById: true },
  });
  if (!integration) return { ok: false, code: "NOT_FOUND" };

  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId: input.workspaceId, userId: input.userId, isActive: true, workspace: { deletedAt: null } },
    select: { id: true },
  });
  if (!member) return { ok: false, code: "NOT_FOUND" };
  if (integration.createdById === input.userId) return { ok: true };
  const mayManage = await hasCapability(prisma, input.userId, input.workspaceId, "manage_integrations");
  return mayManage ? { ok: true } : { ok: false, code: "FORBIDDEN" };
}

export async function revokeRefreshToken(
  prisma: PrismaClient,
  integrationId: string,
): Promise<void> {
  const integration = await prisma.integration.findUnique({
    where: { id: integrationId },
    select: { credentials: true },
  });
  if (!integration) return;
  const creds = integration.credentials as unknown as GoogleSheetsCredentials;
  if (!creds?.refreshToken) return;
  const refreshToken = decryptRefreshToken(creds);
  try {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
  } catch {
    // best-effort — revocation failure does not block disconnect
  }
}

export async function saveGoogleSheetsIntegration(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  encrypted: GoogleSheetsCredentials,
): Promise<DetailedResult<{ id: string }>> {
  const existing = await prisma.integration.findFirst({
    where: {
      workspaceId,
      provider: "GOOGLE_SHEETS",
      createdById: userId,
    },
  });

  if (existing) {
    const updated = await prisma.integration.update({
      where: { id: existing.id },
      data: {
        credentials: encrypted as unknown as object,
        config: { authStatus: "ok", refreshFailureCount: 0 } as unknown as object,
        isActive: true,
      },
    });
    return { data: { id: updated.id } };
  }

  const gate = await assertCanCreate(prisma, { workspaceId }, "integration", { actorUserId: userId });
  if (!gate.ok) {
    return gate.error;
  }

  const created = await prisma.integration.create({
    data: {
      workspaceId,
      provider: "GOOGLE_SHEETS",
      name: "Google Sheets",
      config: { authStatus: "ok", refreshFailureCount: 0 } as unknown as object,
      credentials: encrypted as unknown as object,
      isActive: true,
      createdById: userId,
    },
  });

  return { data: { id: created.id } };
}
