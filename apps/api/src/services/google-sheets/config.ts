import { apiPublicUrl } from "../../lib/public-urls.js";

/**
 * Google Sheets connector config reader.
 *
 * Fail-open by default: unless GOOGLE_SHEETS_ENABLED=true, the feature
 * is disabled and routes will return 409 SERVICE_NOT_CONFIGURED. Required
 * secrets (client id/secret) are only asserted when the flag is on.
 */

export const googleSheetsConfig = {
  get enabled(): boolean {
    return process.env["GOOGLE_SHEETS_ENABLED"] === "true";
  },
  get clientId(): string {
    return process.env["GOOGLE_CLIENT_ID"] ?? "";
  },
  get clientSecret(): string {
    return process.env["GOOGLE_CLIENT_SECRET"] ?? "";
  },
  get redirectUri(): string {
    const configured = process.env["GOOGLE_REDIRECT_URI"]?.trim();
    if (configured) return configured;
    return `${apiPublicUrl()}/integrations/google/oauth/callback`;
  },
  get workerConcurrency(): number {
    return Number.parseInt(process.env["GOOGLE_SHEETS_WORKER_CONCURRENCY"] ?? "10", 10);
  },
  get encryptionKey(): string {
    const key = process.env["ENCRYPTION_KEY"];
    if (!key) throw new Error("ENCRYPTION_KEY is required");
    return key;
  },
  get jwtSecret(): string {
    const secret = process.env["JWT_SECRET"];
    if (!secret) throw new Error("JWT_SECRET is required");
    return secret;
  },
};

export function assertEnabledConfig(): void {
  if (!googleSheetsConfig.enabled) {
    throw new Error("GOOGLE_SHEETS_ENABLED is false");
  }
  if (!googleSheetsConfig.clientId || !googleSheetsConfig.clientSecret) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required when feature is enabled");
  }
}
