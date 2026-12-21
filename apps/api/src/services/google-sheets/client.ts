/**
 * Per-integration OAuth2 client cache for googleapis.
 *
 * Caches up to 1000 OAuth2 client instances in an LRU keyed on integration id
 * (research.md Decision 1). Token-refresh events persist the new access token
 * back to the Integration row via a serialized per-integration async lock.
 *
 * Sheets and Drive clients are constructed ephemerally from a cached OAuth2
 * client — they're cheap and don't need their own cache.
 */
import type { PrismaClient } from "@prisma/client";
import { google } from "googleapis";
import type { OAuth2Client } from "google-auth-library";
import type { GoogleSheetsCredentials } from "@axon/shared-types";
import { decryptString, encryptString } from "../../lib/crypto.js";
import { googleSheetsConfig } from "./config.js";

const MAX_CACHE_SIZE = 1000;
const oauthClientCache = new Map<string, OAuth2Client>();
const refreshLocks = new Map<string, Promise<void>>();

function touchLRU<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE_SIZE) {
    const oldest = map.keys().next().value as string | undefined;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export function clearClientCache(integrationId: string): void {
  oauthClientCache.delete(integrationId);
}

/**
 * Get an authenticated OAuth2 client for an integration row. The integration
 * must already have encrypted refreshToken in credentials. This function:
 *   1. Looks up the cached client if present
 *   2. Otherwise constructs a new OAuth2 client, loads credentials from DB, sets them
 *   3. Registers a `tokens` listener that persists refreshed tokens back to DB
 */
export async function getOAuth2Client(
  prisma: PrismaClient,
  integrationId: string,
): Promise<OAuth2Client> {
  const cached = oauthClientCache.get(integrationId);
  if (cached) {
    // Touch for LRU recency
    oauthClientCache.delete(integrationId);
    oauthClientCache.set(integrationId, cached);
    return cached;
  }

  const integration = await prisma.integration.findUnique({
    where: { id: integrationId },
    select: { credentials: true, workspaceId: true },
  });
  if (!integration) throw new Error("Integration not found");

  const creds = integration.credentials as unknown as GoogleSheetsCredentials;
  if (!creds || !creds.refreshToken) {
    throw new Error("Integration has no refresh token");
  }

  const refreshToken = decryptString(creds.refreshToken, googleSheetsConfig.encryptionKey);
  const accessToken = creds.accessToken
    ? decryptString(creds.accessToken, googleSheetsConfig.encryptionKey)
    : undefined;

  const oauth2Client = new google.auth.OAuth2(
    googleSheetsConfig.clientId,
    googleSheetsConfig.clientSecret,
    googleSheetsConfig.redirectUri,
  );
  oauth2Client.setCredentials({
    refresh_token: refreshToken,
    access_token: accessToken,
    expiry_date: creds.accessTokenExpiresAt
      ? new Date(creds.accessTokenExpiresAt).getTime()
      : undefined,
  });

  // Persist refreshed tokens on refresh events
  oauth2Client.on("tokens", (tokens) => {
    // Serialize per-integration writes so concurrent refreshes don't clobber each other
    const prev = refreshLocks.get(integrationId) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        const current = await prisma.integration.findUnique({
          where: { id: integrationId },
          select: { credentials: true, config: true },
        });
        if (!current) return;
        const currentCreds = current.credentials as unknown as GoogleSheetsCredentials;
        const updated: GoogleSheetsCredentials = {
          ...currentCreds,
          refreshToken: tokens.refresh_token
            ? encryptString(tokens.refresh_token, googleSheetsConfig.encryptionKey)
            : currentCreds.refreshToken,
          accessToken: tokens.access_token
            ? encryptString(tokens.access_token, googleSheetsConfig.encryptionKey)
            : currentCreds.accessToken,
          accessTokenExpiresAt: tokens.expiry_date
            ? new Date(tokens.expiry_date).toISOString()
            : currentCreds.accessTokenExpiresAt,
        };
        const currentConfig = (current.config ?? {}) as Record<string, unknown>;
        await prisma.integration.update({
          where: { id: integrationId },
          data: {
            credentials: updated as unknown as object,
            config: {
              ...currentConfig,
              refreshFailureCount: 0,
              authStatus: "ok",
            } as unknown as object,
          },
        });
      })
      .catch(() => {
        // swallow — the next call will retry via refresh flow
      });
    refreshLocks.set(integrationId, next);
  });

  touchLRU(oauthClientCache, integrationId, oauth2Client);
  return oauth2Client;
}

export function getSheetsClient(oauth2Client: OAuth2Client) {
  return google.sheets({ version: "v4", auth: oauth2Client });
}

export function getDriveClient(oauth2Client: OAuth2Client) {
  return google.drive({ version: "v3", auth: oauth2Client });
}

/**
 * Mark an integration as auth_error after N consecutive refresh failures.
 * Called from the worker job handler when token refresh throws.
 */
export async function recordRefreshFailure(
  prisma: PrismaClient,
  integrationId: string,
): Promise<void> {
  const integration = await prisma.integration.findUnique({
    where: { id: integrationId },
    select: { config: true },
  });
  if (!integration) return;
  const config = (integration.config ?? {}) as Record<string, unknown>;
  const count = ((config["refreshFailureCount"] as number | undefined) ?? 0) + 1;
  const nextStatus = count >= 3 ? "auth_error" : ((config["authStatus"] as string) ?? "ok");
  await prisma.integration.update({
    where: { id: integrationId },
    data: {
      config: {
        ...config,
        refreshFailureCount: count,
        authStatus: nextStatus,
      } as unknown as object,
    },
  });
  // Clear cached client so the next attempt reads fresh creds
  clearClientCache(integrationId);
}
