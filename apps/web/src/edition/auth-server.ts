import type { NextFetchEvent, NextRequest } from "next/server";
import type {
  EditionAuthMiddlewareHandler,
  EditionMiddleware,
  EditionRouteMatcher,
  EditionRouteMatcherParam,
} from "../edition-types/auth-server";

/** Placeholder middleware user id when the session cookie is present (not the real subject). */
const SESSION_COOKIE_USER = "local-cookie-session";

/**
 * Turns an address pattern of `public-routes.ts` into a regular expression, with the same result as
 * the cloud's matcher. Two forms exist: an exact address, and an address ending in `(.*)`. Any other
 * form throws, because a pattern read too generously would open a page to everyone.
 */
export function patternToRegExp(pattern: string): RegExp {
  const open = pattern.endsWith("(.*)");
  const base = open ? pattern.slice(0, -"(.*)".length) : pattern;
  if (!base.startsWith("/") || /[()*+?:{}[\]|\\^$]/.test(base)) {
    throw new Error(`Unsupported route pattern: ${pattern}`);
  }
  if (base === "/" && !open) return /^\/[/#?]?$/;
  return new RegExp(`^${base.replace(/\./g, "\\.")}${open ? ".*" : "[/#?]?"}$`, "i");
}

export function createRouteMatcher(routes: EditionRouteMatcherParam): EditionRouteMatcher {
  if (typeof routes === "function") {
    return routes;
  }
  const routePatterns = [routes || ""].flat().filter(Boolean);
  const matchers = routePatterns.map((pattern) =>
    pattern instanceof RegExp ? pattern : patternToRegExp(pattern),
  );
  return (req) => matchers.some((matcher) => matcher.test(req.nextUrl.pathname));
}

/**
 * Session cookie names and shape match `apps/api/src/lib/auth-cookie.ts`. This only decides whether
 * to show the sign-in page in middleware; the API checks every request. A dead cookie must not loop
 * between /sign-in and an app page: the API clears it on AUTH_NO_SESSION, and the sign-in UI follows
 * `useAuth`, not this cookie alone.
 */
function readSessionCookie(request: NextRequest): string | null {
  const names = ["__Host-tellzm_session", "tellzm_session"] as const;
  for (const name of names) {
    const value = request.cookies.get(name)?.value;
    if (value && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
  }
  return null;
}

export function withAuth(handler: EditionAuthMiddlewareHandler): EditionMiddleware {
  return function communityAuthMiddleware(request: NextRequest, event: NextFetchEvent) {
    void event;
    const cookie = readSessionCookie(request);
    const userId = cookie ? SESSION_COOKIE_USER : null;
    return handler(request, { userId });
  };
}
