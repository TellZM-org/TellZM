/** Same-origin http(s) only, as path + query + hash, for use with `location.assign`. */
export function safeRedirect(value: string | null | undefined, origin: string, fallback: string): string {
  const fb = sameOriginPath((fallback ?? "").trim() || "/", origin) ?? "/";
  if (value === null || value === undefined) return fb;
  const trimmed = value.trim();
  if (trimmed === "") return fb;
  if (/^https?:[^/]/i.test(trimmed)) return fb;
  return sameOriginPath(trimmed, origin) ?? fb;
}

function sameOriginPath(raw: string, origin: string): string | null {
  if (/[\0-\u001f\u007f]/.test(raw) || raw.includes("\\")) return null;

  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.origin !== base.origin) return null;

  let pathname = url.pathname;
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (pathname.startsWith("//")) return null;

  const path = url.pathname + url.search + url.hash;
  if (path.startsWith("//")) return null;

  const lower = url.pathname.toLowerCase();
  if (lower === "/sign-in" || lower.startsWith("/sign-in/") || lower === "/sign-up" || lower.startsWith("/sign-up/")) {
    return null;
  }

  return path || "/";
}
