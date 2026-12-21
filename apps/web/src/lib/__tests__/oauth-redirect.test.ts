/**
 * The connect page follows the assistant's `redirect_uri` (Cancel, and the
 * address the API returns after approval) only when it is an address a
 * browser cannot run: http, https, or a native app's private scheme with a
 * dot in it. Everything else is refused before anything is shown.
 */
import { describe, expect, it } from "vitest";
import { allowedOAuthRedirect } from "../oauth-redirect";

const ALLOWED: Array<[string, string]> = [
  ["https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback"],
  ["https://chatgpt.com/connector_platform_oauth_redirect?x=1", "https://chatgpt.com/connector_platform_oauth_redirect?x=1"],
  ["http://localhost:5678/rest/oauth2-credential/callback", "http://localhost:5678/rest/oauth2-credential/callback"],
  ["http://n8n.example.internal/rest/oauth2-credential/callback", "http://n8n.example.internal/rest/oauth2-credential/callback"],
  ["  https://claude.ai/cb  ", "https://claude.ai/cb"],
  ["com.example.app:/callback", "com.example.app:/callback"],
  ["com.example.app://oauth/callback", "com.example.app://oauth/callback"],
  // Plain private schemes (S5a): clients registered before 2026-12-11 may use them.
  ["cursor://anysphere.cursor-retrieval/callback", "cursor://anysphere.cursor-retrieval/callback"],
  ["vscode://x/cb", "vscode://x/cb"],
  ["myapp://callback", "myapp://callback"],
  ["myapp:/callback", "myapp:/callback"],
];

/** Schemes a browser handles itself; each is refused in every spelling. */
const BROWSER_SCHEMES = [
  "javascript", "vbscript", "data", "blob", "file", "filesystem", "about", "view-source", "intent",
  "ws", "wss", "ftp", "chrome", "edge", "brave", "opera", "resource", "moz-extension", "chrome-extension",
  "safari-web-extension", "ms-browser-extension", "mailto", "tel", "sms",
];

const REFUSED: unknown[] = [
  "javascript:alert(document.domain)",
  "JavaScript:alert(1)",
  "java\tscript:alert(1)",
  " javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "blob:https://tellzm.com/0c0d",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
  "about:blank",
  "View-Source:https://claude.ai/",
  "Chrome-Extension://abc/cb",
  "jav\nascript:alert(1)",
  "https://claude.ai/cb#frag",
  "https://claude.ai/cb#",
  "not a url",
  "/relative/callback",
  "//evil.example/cb",
  "claude.ai/cb",
  "",
  "   ",
  null,
  undefined,
  42,
];

describe("allowedOAuthRedirect", () => {
  it.each(ALLOWED)("allows %j", (raw, href) => {
    expect(allowedOAuthRedirect(raw)?.href).toBe(href);
  });

  it.each(REFUSED)("refuses %j", (raw) => {
    expect(allowedOAuthRedirect(raw)).toBeNull();
  });

  it.each(BROWSER_SCHEMES)("refuses the browser scheme %s, upper-cased and with a tab inside too", (scheme) => {
    const tabbed = `${scheme.slice(0, 1)}\t${scheme.slice(1)}`;
    for (const spelling of [scheme, scheme.toUpperCase(), tabbed]) {
      expect(allowedOAuthRedirect(`${spelling}://x/cb`)).toBeNull();
      expect(allowedOAuthRedirect(`${spelling}:x`)).toBeNull();
    }
  });

  it("returns a new URL each time, so adding parameters never changes a later answer", () => {
    const first = allowedOAuthRedirect("https://claude.ai/cb");
    first?.searchParams.set("error", "access_denied");
    expect(allowedOAuthRedirect("https://claude.ai/cb")?.href).toBe("https://claude.ai/cb");
  });
});
