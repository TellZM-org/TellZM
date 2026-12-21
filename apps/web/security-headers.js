/**
 * Security headers that are the same for every request (spec 078 T184, research
 * R43). The report-only content-security header depends on the request and is
 * set in middleware.ts (src/lib/csp.ts).
 *
 * Framing protection (`Content-Security-Policy: frame-ancestors 'none'`):
 *   - Sent on all non-embeddable routes. It has no other directive, so scripts,
 *     styles, requests and child iframes such as the diagram editor are never
 *     blocked.
 *   - Not sent on routes that may be embedded in other sites today:
 *       1. /p/:workspaceSlug/:pageSlug  (published pages)
 *       2. /forms/public/:token         (anonymous platform forms)
 *       3. /forms/views/:token          (public BaseView forms)
 *       4. /v/:token                    (public read-only shared views)
 *   - X-Frame-Options is never set, on those paths or others.
 */

const fs = require("node:fs");
const path = require("node:path");

const EMBEDDABLE_PATH_PREFIXES = ["p/", "forms/public/", "forms/views/", "v/"];

/**
 * Our own domain is https on every subdomain. Whoever installs TellZM may have
 * other things on theirs: a browser would refuse plain http there for a year.
 */
function strictTransportSecurity() {
  const ownDomain = fs.existsSync(path.join(__dirname, "src/cloud"));
  return ownDomain ? "max-age=31536000; includeSubDomains" : "max-age=31536000";
}

function buildSecurityHeaders() {
  return [
    {
      source: "/:path*",
      headers: [
        { key: "Strict-Transport-Security", value: strictTransportSecurity() },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        {
          key: "Permissions-Policy",
          value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        },
      ],
    },
    {
      source: `/((?!${EMBEDDABLE_PATH_PREFIXES.join("|")}).*)`,
      headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }],
    },
  ];
}

module.exports = { EMBEDDABLE_PATH_PREFIXES, buildSecurityHeaders };
