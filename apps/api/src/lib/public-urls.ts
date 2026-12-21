/**
 * Installation-facing origins and assistant (MCP) addresses (spec 081, T012).
 *
 * Every function reads process.env when called — never at import time — so
 * tests can set and clear values per case. This module is the only place that
 * knows APP_URL, API_PUBLIC_URL, MCP_PUBLIC_ORIGIN and SUPPORT_INBOX.
 */

function isProduction(): boolean {
  return process.env["NODE_ENV"] === "production";
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

/** Throws with the name of the setting, never with its value. */
export function parseAddress(raw: string, settingName: string, allowPath = false): string {
  const trimmed = trimTrailingSlashes(raw.trim());
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${settingName} must be a full address such as https://example.com`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${settingName} must start with https:// or http://`);
  }
  const path = trimTrailingSlashes(url.pathname);
  if (path && !allowPath) {
    throw new Error(`${settingName} must not include a path`);
  }
  if (url.search || url.hash) {
    throw new Error(`${settingName} must not include query or fragment`);
  }
  return `${url.protocol}//${url.host}${path}`;
}

function originHost(origin: string): string {
  return new URL(origin).hostname.toLowerCase();
}

function readRequiredAddress(envKey: string, devDefault: string, allowPath = false): string {
  const raw = process.env[envKey];
  if (raw?.trim()) {
    return parseAddress(raw, envKey, allowPath);
  }
  if (isProduction()) {
    throw new Error(`${envKey} is required in production`);
  }
  return devDefault;
}

/** Web app origin (APP_URL). */
export function appUrl(): string {
  return readRequiredAddress("APP_URL", "http://localhost:3000");
}

/**
 * API address as seen from outside (API_PUBLIC_URL). It may have a path: an installation with one
 * address serves the API under `https://<domain>/api`.
 */
export function apiPublicUrl(): string {
  return readRequiredAddress("API_PUBLIC_URL", "http://localhost:4000", true);
}

/**
 * Reads every address once, so a missing or malformed one stops the start with the name of the
 * setting. Without this, the first request to need it would fail instead, long after the deploy.
 */
export function assertPublicUrls(): void {
  appUrl();
  apiPublicUrl();
  mcpPublicOrigin();
}

function explicitMcpPublicOrigin(): string | undefined {
  const raw = process.env["MCP_PUBLIC_ORIGIN"];
  if (!raw?.trim()) return undefined;
  return parseAddress(raw, "MCP_PUBLIC_ORIGIN");
}

/**
 * Public origin for MCP OAuth discovery and protected-resource metadata.
 * Defaults to {@link appUrl} when MCP_PUBLIC_ORIGIN is unset.
 */
export function mcpPublicOrigin(): string {
  return explicitMcpPublicOrigin() ?? appUrl();
}

export function appHost(): string {
  return originHost(appUrl());
}

export function apiPublicHost(): string {
  return originHost(apiPublicUrl());
}

/** Hostname of {@link mcpPublicOrigin}. */
export function mcpHost(): string {
  return originHost(mcpPublicOrigin());
}

/**
 * True when MCP_PUBLIC_ORIGIN is set and its host differs from both the app
 * and API public hosts — the cloud's separate assistant hostname layout.
 */
export function usesDedicatedMcpHost(): boolean {
  const explicit = explicitMcpPublicOrigin();
  if (!explicit) return false;
  const host = originHost(explicit);
  return host !== appHost() && host !== apiPublicHost();
}

/**
 * Whether the request's Host header is the dedicated assistant host (port
 * ignored, case-insensitive).
 */
export function requestHostIsDedicatedMcpHost(hostHeader: string): boolean {
  if (!usesDedicatedMcpHost()) return false;
  const host = hostHeader.toLowerCase().split(":")[0];
  return host === mcpHost();
}

/** OAuth protected-resource metadata document URL for the assistant surface. */
export function mcpProtectedResourceMetadataUrl(): string {
  return `${mcpPublicOrigin()}/.well-known/oauth-protected-resource`;
}

/**
 * `resource` field for RFC 9728 protected-resource metadata: the address a client connects to. That
 * is the root of a dedicated assistant host, and `/mcp` where the app shares its host.
 */
export function mcpResourceUrl(): string {
  return usesDedicatedMcpHost() ? mcpPublicOrigin() : `${mcpPublicOrigin()}/mcp`;
}

/** WWW-Authenticate value when the MCP wire is missing a Bearer token. */
export function mcpMissingBearerWwwAuthenticate(): string {
  return `Bearer realm="${mcpHost()}", resource_metadata="${mcpProtectedResourceMetadataUrl()}"`;
}

/** Support inbox when configured; undefined when SUPPORT_INBOX is unset. */
export function supportEmail(): string | undefined {
  const raw = process.env["SUPPORT_INBOX"]?.trim();
  return raw || undefined;
}

/** Where `/uploads` and `/thumbnails` are served from; the API's own address unless set. */
export function filePublicBaseUrl(): string {
  const raw = process.env["FILE_PUBLIC_BASE_URL"]?.trim();
  return raw ? trimTrailingSlashes(raw) : apiPublicUrl();
}

/** Makes `/uploads/…` and `/thumbnails/…` complete; every other text is returned as it is. */
export function absoluteFileUrl(url: string): string {
  return url.startsWith("/uploads/") || url.startsWith("/thumbnails/") ? `${filePublicBaseUrl()}${url}` : url;
}
