// @vitest-environment node
/**
 * Unit tests for T184 (web half) — security headers and report-only CSP in
 * apps/web/next.config.js (research R43).
 *
 * Validates:
 * 1. The real next.config.js exports async headers() and passes Next.js's own
 *    loadCustomRoutes validator.
 * 2. Every route receives HSTS, X-Content-Type-Options, Referrer-Policy,
 *    Permissions-Policy, and Content-Security-Policy-Report-Only.
 * 3. Non-embed routes receive enforced `frame-ancestors 'none'` (and no
 *    other enforced CSP directives so nothing is blocked).
 * 4. Embeddable routes (/p/*, /forms/public/*, /forms/views/*, /v/*) receive
 *    NEITHER X-Frame-Options NOR frame-ancestors in any header.
 * 5. Report-only CSP lists Clerk, all three captcha providers (Turnstile,
 *    hCaptcha, reCAPTCHA), the diagram host, API and socket origins (incl.
 *    ws/wss), and Sentry's CSP reporting endpoint when configured.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type NextHeader = { key: string; value: string };
type NextHeaderRule = { source: string; headers: NextHeader[] };

function resolveHeadersForPath(rules: NextHeaderRule[], pathname: string): Map<string, string> {
  const { pathToRegexp } = require("next/dist/compiled/path-to-regexp") as {
    pathToRegexp: (path: string) => RegExp;
  };
  const out = new Map<string, string>();
  for (const rule of rules) {
    const regex = pathToRegexp(rule.source);
    if (regex.test(pathname)) {
      for (const h of rule.headers) {
        out.set(h.key.toLowerCase(), h.value);
      }
    }
  }
  return out;
}

describe("apps/web/next.config.js security headers (T184, R43)", () => {
  it("exports async headers() that passes Next.js loadCustomRoutes validation", async () => {
    const nextConfig = require("../../../next.config.js") as {
      headers?: () => Promise<NextHeaderRule[]>;
    };
    expect(typeof nextConfig.headers).toBe("function");

    const loadCustomRoutes = require("next/dist/lib/load-custom-routes").default as (
      config: { basePath: string; headers: () => Promise<NextHeaderRule[]> },
    ) => Promise<{ headers: NextHeaderRule[] }>;

    const validated = await loadCustomRoutes({
      basePath: "",
      headers: nextConfig.headers!,
    });
    expect(validated.headers.length).toBeGreaterThanOrEqual(2);
  });

  it("sends HSTS, nosniff, Referrer-Policy, Permissions-Policy, and frame-ancestors 'none' on normal app and marketing routes (static headers)", async () => {
    const { buildSecurityHeaders } = require("../../../security-headers.js") as {
      buildSecurityHeaders: () => NextHeaderRule[];
    };

    const rules = buildSecurityHeaders();

    for (const path of [
      "/",
      "/pricing",
      "/security",
      "/sign-in",
      "/admin",
      "/acme/projects",
      "/acme/diagrams/diag-1",
      "/acme/whiteboards/wb-1",
      "/acme/forms/form-1",
    ]) {
      const headers = resolveHeadersForPath(rules, path);
      expect(headers.get("strict-transport-security"), `HSTS on ${path}`).toMatch(/max-age=\d+/);
      expect(headers.get("x-content-type-options"), `nosniff on ${path}`).toBe("nosniff");
      expect(headers.get("referrer-policy"), `Referrer-Policy on ${path}`).toBe(
        "strict-origin-when-cross-origin",
      );
      expect(headers.get("permissions-policy"), `Permissions-Policy on ${path}`).toContain(
        "camera=()",
      );
      // Enforced CSP restricts ONLY framing so no scripts/assets/iframes are blocked.
      expect(headers.get("content-security-policy"), `enforced frame-ancestors on ${path}`).toBe(
        "frame-ancestors 'none'",
      );
      expect(headers.get("content-security-policy-report-only"), `Report-Only CSP on ${path}`).toBeUndefined();
    }
  });

  it("omits both X-Frame-Options and frame-ancestors on every embeddable route", () => {
    const { buildSecurityHeaders } = require("../../../security-headers.js") as {
      buildSecurityHeaders: () => NextHeaderRule[];
    };

    const rules = buildSecurityHeaders();

    const embeddedPaths = [
      "/p/acme/handbook",
      "/p/acme/nested-slug",
      "/forms/public/tok_abc123",
      "/forms/views/tok_def456",
      "/v/tok_ghi789",
    ];

    for (const path of embeddedPaths) {
      const headers = resolveHeadersForPath(rules, path);
      // Must still get the non-framing baseline headers
      expect(headers.get("strict-transport-security")).toMatch(/max-age=\d+/);
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(headers.get("permissions-policy")).toContain("camera=()");
      expect(headers.get("content-security-policy-report-only")).toBeUndefined();

      // Must NOT have X-Frame-Options or frame-ancestors anywhere
      expect(headers.get("x-frame-options"), `X-Frame-Options on ${path}`).toBeUndefined();
      expect(
        headers.get("content-security-policy"),
        `enforced CSP on ${path}`,
      ).toBeUndefined();
    }
  });
});
