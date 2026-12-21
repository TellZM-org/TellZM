// Shared access helpers for the public Data Table API routes (IP allowlist,
// user-agent capture).

import type { PrismaClient } from "@prisma/client";
import { clientAddress } from "../../lib/client-address.js";

const USER_AGENT_MAX_LEN = 512;
const QUERY_STRING_MAX_LEN = 512;

/** Trim and cap the caller's User-Agent for storage. */
export function capUserAgent(raw: string | string[] | undefined): string | null {
  const ua = Array.isArray(raw) ? raw[0] : raw;
  if (!ua) return null;
  return ua.length > USER_AGENT_MAX_LEN ? ua.slice(0, USER_AGENT_MAX_LEN) : ua;
}

/** Trim and cap a request's raw query string for the access log. Empty ⇒ null. */
export function capQueryString(raw: string | undefined): string | null {
  if (!raw) return null;
  return raw.length > QUERY_STRING_MAX_LEN ? raw.slice(0, QUERY_STRING_MAX_LEN) : raw;
}

/**
 * The address a caller is keyed and recorded on: whatever clientAddress
 * (lib/client-address.ts) returns — the header named by CLIENT_IP_HEADER
 * when it holds a valid IP, otherwise the proxy-derived request.ip.
 *
 * Spec 078 T020: this used to prefer `CF-Connecting-IP`, then the first
 * `X-Forwarded-For` hop. Both are caller-controlled on the hosting platform
 * (no Cloudflare in front of the API any more), so keying the access log,
 * throttle counters, IP allowlist and rate-limit bucket on them let one
 * caller rotate its identity per request and made the allowlist forgeable.
 * A forged CF-Connecting-IP or X-Forwarded-For no longer changes the result.
 */
export function clientIpFrom(request: {
  headers?: Record<string, string | string[] | undefined>;
  ip: string;
}): string {
  // `headers` and `ip` are read here, by name, and handed on as a plain
  // object. Reading by name matters: on a real request both are getters on
  // the prototype, which a spread would silently drop. A stand-in without
  // headers (tests, key generators) gets an empty set and never throws.
  return clientAddress({ headers: request.headers ?? {}, ip: request.ip });
}

/** Normalize stored allowlist JSON — null/empty ⇒ unrestricted. */
export function normalizeAllowlistIps(raw: unknown): string[] | null {
  if (raw == null) return null;
  if (!Array.isArray(raw)) return null;
  const ips = raw.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  if (ips.length === 0) return null;
  return ips;
}

/** True when `clientIp` may access the endpoint (empty allowlist = allow all). */
export function isClientIpAllowed(allowlistIps: unknown, clientIp: string): boolean {
  const list = normalizeAllowlistIps(allowlistIps);
  if (!list) return true;
  return list.includes(clientIp);
}

/** Best-effort log for IP-allowlist denials — no counter bumps. */
export async function logIpAllowlistDenial(
  prisma: PrismaClient,
  ctx: { apiId: string; ip: string; userAgent: string | null },
): Promise<void> {
  try {
    await prisma.dataTableApiAccessLog.create({
      data: {
        apiId: ctx.apiId,
        outcome: "denied",
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      },
    });
  } catch {
    // best-effort — never affect the response
  }
}

/** Extract `:token` from `/data-apis/:token/...` paths. */
export function tokenFromDataApiPath(url: string): string | null {
  const path = url.split("?")[0] ?? url;
  const match = /^\/data-apis\/([^/]+)/.exec(path);
  return match?.[1] ?? null;
}
