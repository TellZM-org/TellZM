/**
 * The report-only content-security header (spec 078 T184, 081 T078). It is built
 * for each request in middleware.ts: with one build for every domain, the page's
 * own address and the diagram editor's are known only then. The headers that
 * never change are in security-headers.js.
 */
import { cspExtras } from "@edition/security-headers";
import { API_URL, SAME_ORIGIN_API, socketUrl } from "./api-url";

// Public forms can use any of three captcha providers.
const CAPTCHA_SCRIPTS = [
  "https://challenges.cloudflare.com",
  "https://js.hcaptcha.com",
  "https://*.hcaptcha.com",
  "https://www.google.com",
  "https://www.gstatic.com",
  "https://www.recaptcha.net",
];
const CAPTCHA_FRAMES = [
  "https://challenges.cloudflare.com",
  "https://newassets.hcaptcha.com",
  "https://*.hcaptcha.com",
  "https://hcaptcha.com",
  "https://www.google.com",
  "https://www.recaptcha.net",
];
const CAPTCHA_REQUESTS = [
  "https://challenges.cloudflare.com",
  "https://hcaptcha.com",
  "https://*.hcaptcha.com",
  "https://www.google.com",
  "https://www.recaptcha.net",
];

function originOf(address: string | null | undefined): string | null {
  try {
    const { protocol, origin } = new URL(address ?? "");
    return protocol === "http:" || protocol === "https:" ? origin : null;
  } catch {
    return null;
  }
}

/** http → ws, https → wss. `'self'` does not cover web sockets in every browser. */
const socketOrigin = (origin: string | null): string | null => origin?.replace(/^http/, "ws") ?? null;

function directive(name: string, ...sources: Array<string | null>): string {
  return `${name} ${Array.from(new Set(sources.filter(Boolean))).join(" ")}`;
}

export function reportOnlyCsp(page: { origin: string; drawioOrigin: string | null }): string {
  const extra = cspExtras();
  const own = originOf(page.origin);
  const api = SAME_ORIGIN_API ? own : (originOf(API_URL) ?? extra.defaultApiOrigin);
  const socket = originOf(socketUrl()) ?? (SAME_ORIGIN_API ? own : api);
  const drawio = originOf(page.drawioOrigin);

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    directive("script-src", "'self'", "'unsafe-inline'", "'unsafe-eval'", ...extra.signInOrigins, ...CAPTCHA_SCRIPTS),
    directive("style-src", "'self'", "'unsafe-inline'", "https://*.hcaptcha.com"),
    directive("img-src", "'self'", "data:", "blob:", "https:", api, drawio, ...extra.signInImages),
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    directive(
      "connect-src",
      "'self'",
      api,
      socketOrigin(api),
      socket,
      socketOrigin(socket),
      drawio,
      ...extra.signInOrigins,
      ...extra.signInTelemetry,
      ...CAPTCHA_REQUESTS,
      extra.reportOrigin,
    ),
    directive("frame-src", "'self'", drawio, ...extra.signInOrigins, ...CAPTCHA_FRAMES),
    ...(extra.reportUri ? [`report-uri ${extra.reportUri}`] : []),
  ].join("; ");
}
