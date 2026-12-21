/**
 * Core public route patterns for `createRouteMatcher` in middleware.
 * Edition-specific marketing and trust pages are merged from `@edition/site`.
 */
export const PUBLIC_ROUTE_PATTERNS: string[] = [
  "/",
  "/sign-in(.*)",
  "/sign-up(.*)",
  // 078 T183 — framework metadata routes (robots, sitemap, icon, OG image).
  "/robots.txt",
  "/sitemap.xml",
  "/icon(.*)",
  "/opengraph-image(.*)",
  // 078 T145 — invite landing page (/invite/:token). The lookup route
  // GET /invites/:token is public; Accept/Decline authenticate at the API.
  "/invite(.*)",
  // 078 T156 — unsubscribe confirmation page (/email/unsubscribed?token=…).
  // The page itself changes nothing; the one-button POST to the API carries the
  // signed token.
  "/email/unsubscribed(.*)",
  // Internal print routes — used by Playwright (the API spawns a headless
  // Chromium that hits these). Auth happens at the API layer via a
  // short-lived HMAC token forwarded as `Bearer internal:<token>`.
  "/internal/print/(.*)",
  // 058 US 13 — public read-only share for a BaseView; access gated by token.
  "/v/(.*)",
  // 078 T217 — public published-page reader (/p/:workspaceSlug/:pageSlug).
  "/p/(.*)",
  // 058 US 10 — public form view; access gated by token.
  "/forms/views/(.*)",
  // 073 — public (anonymous) platform-form submission; access gated by token.
  "/forms/public/(.*)",
  // Public docs — n8n, MCP, etc. Linked from OAuth consent + package URLs.
  "/docs(.*)",
  // 081 T075 — per-request installation settings for the browser.
  "/runtime-config.js",
  // 081 T072 — first-time installation setup (built-in sign-in editions only).
  "/setup",
];
