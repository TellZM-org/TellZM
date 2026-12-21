/**
 * Schemes a browser handles itself rather than handing to another app. The
 * connect page never opens these. Read from `URL.protocol`, which the parser
 * has already lower-cased and stripped of tabs and newlines, never from the
 * raw text.
 */
const BROWSER_SCHEMES: ReadonlySet<string> = new Set([
  "javascript", "vbscript", "data", "blob", "file", "filesystem", "about", "view-source", "intent",
  "ws", "wss", "ftp", "chrome", "edge", "brave", "opera", "resource", "moz-extension", "chrome-extension",
  "safari-web-extension", "ms-browser-extension", "mailto", "tel", "sms",
]);

/**
 * The assistant's `redirect_uri`, as a URL the connect page may send the
 * browser to, or null.
 *
 * Allowed:
 * - `http:` and `https:` (a self-hosted n8n callback may be plain http on any
 *   host);
 * - any other well-formed scheme that a browser hands to an app rather than
 *   handling itself: `com.example.app:/callback`, and also `cursor://…` or
 *   `vscode://…`.
 *
 * This is wider than what the API registers today (`validateRedirectUris` in
 * apps/api/src/routes/oauth.route.ts wants a dot in a private scheme). Clients
 * registered before 2026-12-11 may still hold a plain private scheme, and
 * consent only checks that the address is in the client's stored list.
 *
 * Refused:
 * - the browser's own schemes above, `javascript:` first among them;
 * - text that is not an absolute URL;
 * - control characters;
 * - any address with a fragment.
 *
 * A list of refusals is enough here, unlike for stored links: only the exact
 * scheme `javascript` runs script in the page, the parser has already
 * normalised it, and the API still decides at approval which address belongs
 * to the client.
 *
 * A new URL each call, so a caller can add parameters to it.
 */
export function allowedOAuthRedirect(raw: unknown): URL | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed) || trimmed.includes("#")) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed;
  const scheme = parsed.protocol.slice(0, -1);
  return /^[a-z][a-z0-9+.-]*$/.test(scheme) && !BROWSER_SCHEMES.has(scheme) ? parsed : null;
}
