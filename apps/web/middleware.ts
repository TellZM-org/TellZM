import { createRouteMatcher, withAuth } from "@edition/auth-server";
import { NextResponse, type NextRequest } from "next/server";
import { parseRoute } from "./src/lib/route-segments";
import { PUBLIC_ROUTE_PATTERNS } from "./src/lib/public-routes";
import { pathMissingInThisEdition, publicRoutePatterns as editionPublicRoutePatterns } from "@edition/site";
import { reportOnlyCsp } from "./src/lib/csp";
import { readRuntimeConfig } from "./src/lib/runtime-config";

const isPublicRoute = createRouteMatcher([
  ...PUBLIC_ROUTE_PATTERNS,
  ...editionPublicRoutePatterns,
]);

const DEMO_COOKIE = "axon_demo_token";

function pageOriginFrom(request: NextRequest): string {
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto") ?? "https";
  if (forwardedHost) return `${forwardedProto}://${forwardedHost}`;
  return request.nextUrl.origin;
}

/** Static files do not pass here and need no such header. */
function withReportOnlyCsp(request: NextRequest, response: NextResponse): NextResponse {
  const { drawioOrigin } = readRuntimeConfig();
  response.headers.set(
    "Content-Security-Policy-Report-Only",
    reportOnlyCsp({ origin: pageOriginFrom(request), drawioOrigin }),
  );
  return response;
}

// ─── Company-prefixed URL rewrite ────────────────────────────────────────
//
// Routes are defined as /<workspaceSlug>/<rest>, but users now type URLs
// like /<companySlug>/<workspaceSlug>/<rest>. This middleware rewrites the
// company-prefixed form to the underlying route while keeping the URL bar
// unchanged. Heuristic: if parts[0] isn't a reserved top-level route AND
// parts[1] isn't a known module name, treat parts[0] as a Company slug and
// strip it. parseRoute owns that rule so the shell (sidebar, top bar) reads
// an address exactly as this rewrite does. Edge cases:
//   - /<bogus>/<bogus>/... → strips to /<bogus>/... which 404s naturally.
//   - Company slug that collides with a known module name: validate on
//     Company create if it becomes a real concern.

function maybeRewriteCompanyPrefix(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const first = parseRoute(pathname).companyPrefix;
  if (!first) return null;
  const parts = pathname.split("/").filter(Boolean);
  const url = req.nextUrl.clone();
  url.pathname = "/" + parts.slice(1).join("/");
  // Forward the stripped company slug as a header so server components can
  // rebuild the company-prefixed URL when issuing redirects.
  const headers = new Headers(req.headers);
  headers.set("x-company-slug", first);
  return NextResponse.rewrite(url, { request: { headers } });
}

export default withAuth((request, { userId }) => {
  if (pathMissingInThisEdition(request.nextUrl.pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/_not-found";
    return withReportOnlyCsp(request, NextResponse.rewrite(url, { status: 404 }));
  }

  // Internal rewrite of /<companySlug>/<workspaceSlug>/<rest> → /<workspaceSlug>/<rest>
  // so the user sees the prefixed URL but Next serves the existing route.
  const rewritten = maybeRewriteCompanyPrefix(request);
  if (rewritten) {
    // Still apply auth: rewrite the URL inside the response so Clerk's check
    // sees the rewritten pathname. The user's browser keeps the original.
    if (!isPublicRoute(request)) {
      const hasDemoCookie = request.cookies.get(DEMO_COOKIE)?.value;
      if (!userId && !hasDemoCookie) {
        const forwardedHost = request.headers.get("x-forwarded-host");
        const forwardedProto = request.headers.get("x-forwarded-proto") ?? "https";
        const baseUrl = forwardedHost ? `${forwardedProto}://${forwardedHost}` : request.url;
        const signInUrl = new URL("/sign-in", baseUrl);
        const originalPath = new URL(request.url).pathname + new URL(request.url).search;
        signInUrl.searchParams.set("redirect_url", `${baseUrl}${originalPath}`);
        return withReportOnlyCsp(request, NextResponse.redirect(signInUrl));
      }
    }
    return withReportOnlyCsp(request, rewritten);
  }

  if (!isPublicRoute(request)) {
    // Guest-demo bypass: if the visitor has a demo session cookie, treat them
    // as authenticated for Next routing. The API layer still validates the
    // token on every request, so a forged cookie can read nothing.
    const hasDemoCookie = request.cookies.get(DEMO_COOKIE)?.value;
    if (!userId && !hasDemoCookie) {
      // Redirect to sign-in. Use forwarded host if behind a proxy (Traefik).
      const forwardedHost = request.headers.get("x-forwarded-host");
      const forwardedProto = request.headers.get("x-forwarded-proto") ?? "https";
      const baseUrl = forwardedHost ? `${forwardedProto}://${forwardedHost}` : request.url;
      const signInUrl = new URL("/sign-in", baseUrl);
      const originalPath = new URL(request.url).pathname + new URL(request.url).search;
      signInUrl.searchParams.set("redirect_url", `${baseUrl}${originalPath}`);
      return withReportOnlyCsp(request, NextResponse.redirect(signInUrl));
    }
  }
  return withReportOnlyCsp(request, NextResponse.next());
});

export const config = {
  matcher: [
    // vendor/excalidraw: the fonts of the whiteboard with their licence texts
    "/((?!_next|vendor/excalidraw/|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
