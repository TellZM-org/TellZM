// @vitest-environment jsdom
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToString } from "react-dom/server";
import { cleanup, render, screen } from "@testing-library/react";
import { createRouteMatcher } from "@edition/auth-server";
import { NextRequest } from "next/server";

vi.mock("@edition/auth-provider", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@edition/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@edition/auth")>()),
  useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null, getToken: async () => null }),
}));

import { getSiteOrigin } from "../site-url";
import { parseRoute, RESERVED_ROOT_SEGMENTS } from "../route-segments";
import { PUBLIC_ROUTE_PATTERNS } from "../public-routes";
import { publicRoutePatterns as editionPublicRoutePatterns } from "@edition/site";

const mergedPublicRoutePatterns = [
  ...PUBLIC_ROUTE_PATTERNS,
  ...editionPublicRoutePatterns,
];

function publicMarketingPagePath(pathname: string): string {
  const rel = pathname === "/" ? "page.tsx" : `${pathname.slice(1)}/page.tsx`;
  const cloudPath = join(WEB_APP_DIR, "(cloud)", rel);
  if (existsSync(cloudPath)) return cloudPath;
  return pathname === "/" ? join(WEB_APP_DIR, "page.tsx") : join(WEB_APP_DIR, rel);
}
import robots from "../../../app/robots";
import sitemap from "../../../app/sitemap";
import NotFound from "../../../app/not-found";
import { PRODUCT_DESCRIPTION, PRODUCT_NAME } from "@axon/shared-types";
import { metadata as rootMetadata } from "../../../app/layout";

const WEB_APP_DIR = join(__dirname, "../../../app");
const MIDDLEWARE_PATH = join(__dirname, "../../../middleware.ts");

describe("site origin helper (T183)", () => {
  const originalEnv = process.env["NEXT_PUBLIC_APP_URL"];

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env["NEXT_PUBLIC_APP_URL"];
    } else {
      process.env["NEXT_PUBLIC_APP_URL"] = originalEnv;
    }
  });

  it.skipIf(!HAS_CLOUD_TREE)("reads origin from NEXT_PUBLIC_APP_URL and strips trailing slash or path", () => {
    process.env["NEXT_PUBLIC_APP_URL"] = "https://app.example.test/extra/";
    expect(getSiteOrigin()).toBe("https://app.example.test");
  });

  it.skipIf(!HAS_CLOUD_TREE)("falls back to https://tellzm.com when NEXT_PUBLIC_APP_URL is unset or invalid", () => {
    delete process.env["NEXT_PUBLIC_APP_URL"];
    expect(getSiteOrigin()).toBe("https://tellzm.com");
    expect(getSiteOrigin("not-a-url")).toBe("https://tellzm.com");
  });
});

describe("robots.ts (T183)", () => {
  const originalEnv = process.env["NEXT_PUBLIC_APP_URL"];

  beforeEach(() => {
    process.env["NEXT_PUBLIC_APP_URL"] = "https://tellzm.com";
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env["NEXT_PUBLIC_APP_URL"];
    } else {
      process.env["NEXT_PUBLIC_APP_URL"] = originalEnv;
    }
  });

  it.skipIf(!HAS_CLOUD_TREE)("points sitemap and host at NEXT_PUBLIC_APP_URL", () => {
    process.env["NEXT_PUBLIC_APP_URL"] = "https://app.example.test/";
    const result = robots();
    expect(result.sitemap).toBe("https://app.example.test/sitemap.xml");
    expect(result.host).toBe("https://app.example.test");
  });

  it.skipIf(!HAS_CLOUD_TREE)("allows public pages and disallows signed-in app routes", () => {
    const result = robots();
    const rules = Array.isArray(result.rules) ? result.rules : [result.rules];
    const wildcard = rules.find((r) => r.userAgent === "*");
    expect(wildcard).toBeDefined();

    const allow = Array.isArray(wildcard?.allow)
      ? wildcard.allow
      : wildcard?.allow
        ? [wildcard.allow]
        : [];
    const disallow = Array.isArray(wildcard?.disallow)
      ? wildcard.disallow
      : wildcard?.disallow
        ? [wildcard.disallow]
        : [];

    for (const pub of [
      "/$",
      "/pricing",
      "/ar/pricing",
      "/docs",
      "/blog",
      "/terms",
      "/privacy",
      "/security",
      "/.well-known/security.txt",
    ]) {
      expect(allow).toContain(pub);
    }

    for (const priv of [
      "/admin",
      "/account",
      "/companies",
      "/onboarding",
      "/tasks",
      "/profile",
      "/deleted-items",
      "/my-buckets",
      "/internal",
      "/invite",
      "/oauth",
      "/api",
      "/",
    ]) {
      expect(disallow).toContain(priv);
    }
  });
});

describe("sitemap.ts (T183)", () => {
  const originalEnv = process.env["NEXT_PUBLIC_APP_URL"];

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env["NEXT_PUBLIC_APP_URL"];
    } else {
      process.env["NEXT_PUBLIC_APP_URL"] = originalEnv;
    }
  });

  it.skipIf(!HAS_CLOUD_TREE)("lists only existing public pages using NEXT_PUBLIC_APP_URL and omits signed-in routes", () => {
    process.env["NEXT_PUBLIC_APP_URL"] = "https://tellzm.com/";
    const entries = sitemap();
    const urls = entries.map((e) => e.url);

    expect(urls).toEqual([
      "https://tellzm.com/",
      "https://tellzm.com/pricing",
      "https://tellzm.com/ar/pricing",
      "https://tellzm.com/docs",
      "https://tellzm.com/blog",
      "https://tellzm.com/contact",
      "https://tellzm.com/security",
      "https://tellzm.com/privacy",
      "https://tellzm.com/terms",
    ]);

    // Every listed URL must correspond to an actual page.tsx in apps/web/app.
    for (const url of urls) {
      const pathname = new URL(url).pathname;
      const pagePath = publicMarketingPagePath(pathname);
      expect(existsSync(pagePath), `expected ${pagePath} to exist for ${url}`).toBe(true);
    }
  });
});

describe("not-found.tsx (T183)", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders on the server without any provider above it", () => {
    let html = "";
    expect(() => {
      html = renderToString(<NotFound />);
    }).not.toThrow();
    expect(html).toContain("404");
  });

  it("renders keyboard-accessible navigation links back to public pages", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    const homeLink = screen.getByRole("link", { name: /back to home/i });
    expect(homeLink.getAttribute("href")).toBe("/");
  });
});

describe("root layout metadata (T183)", () => {
  it("defines metadataBase, title template, description, OpenGraph and Twitter tags without a root canonical or OpenGraph url", () => {
    expect(rootMetadata.metadataBase).toBeInstanceOf(URL);
    expect(rootMetadata.title).toEqual({
      default: PRODUCT_NAME,
      template: `%s · ${PRODUCT_NAME}`,
    });
    expect(rootMetadata.description).toBe(PRODUCT_DESCRIPTION);
    expect(rootMetadata.alternates?.canonical).toBeUndefined();
    expect(rootMetadata.openGraph).toBeDefined();
    expect((rootMetadata.openGraph as { url?: unknown } | undefined)?.url).toBeUndefined();
    expect(rootMetadata.twitter).toBeDefined();
  });
});

describe("middleware public routes and reserved segments (T183 & T185)", () => {
  it("reserves site-basics and trust root segments so they are never treated as company or workspace slugs", () => {
    for (const seg of [
      ".well-known",
      "robots.txt",
      "sitemap.xml",
      "icon",
      "opengraph-image",
      "security",
    ]) {
      expect(RESERVED_ROOT_SEGMENTS.has(seg), `expected ${seg} in RESERVED_ROOT_SEGMENTS`).toBe(true);
    }

    expect(parseRoute("/.well-known/security.txt")).toEqual({
      companyPrefix: null,
      workspaceSlug: "",
      rest: [],
    });
    expect(parseRoute("/security")).toEqual({
      companyPrefix: null,
      workspaceSlug: "",
      rest: [],
    });
  });

  it("asks nobody to sign in for the whiteboard's fonts and their licences, and still guards everything beside them", () => {
    const source = readFileSync(MIDDLEWARE_PATH, "utf8");
    const pattern = JSON.parse(/^\s*("\/\(\(\?!_next.*")/m.exec(source)![1]!) as string;
    const guarded = (path: string) => new RegExp(`^${pattern}$`).test(path);
    for (const path of ["/vendor/excalidraw/fonts/Virgil/LICENSE.txt", "/vendor/excalidraw/fonts/Virgil/Virgil-Regular.woff2"]) {
      expect(guarded(path), path).toBe(false);
    }
    // A workspace can be called "vendor", and other text files stay behind the sign-in.
    for (const path of ["/vendor", "/vendor/projects", "/vendor/excalidraw-notes", "/acme/notes.txt", "/acme/vendor/excalidraw/x"]) {
      expect(guarded(path), path).toBe(true);
    }
  });

  it.skipIf(!HAS_CLOUD_TREE)("includes robots, sitemap, icon, opengraph-image, security and security.txt in middleware public routes (core + @edition/site)", () => {
    for (const pattern of [
      "/robots.txt",
      "/sitemap.xml",
      "/icon(.*)",
      "/opengraph-image(.*)",
    ]) {
      expect(PUBLIC_ROUTE_PATTERNS).toContain(pattern);
    }
    for (const pattern of ["/security", "/.well-known/security.txt"]) {
      expect(editionPublicRoutePatterns).toContain(pattern);
    }

    const middlewareSrc = readFileSync(MIDDLEWARE_PATH, "utf8");
    expect(middlewareSrc).toContain("PUBLIC_ROUTE_PATTERNS");
    expect(middlewareSrc).toContain("@edition/site");

    const isPublic = createRouteMatcher(mergedPublicRoutePatterns);
    for (const path of [
      "/robots.txt",
      "/sitemap.xml",
      "/icon",
      "/opengraph-image",
      "/security",
      "/.well-known/security.txt",
    ]) {
      expect(
        isPublic(new NextRequest(`https://tellzm.com${path}`)),
        `expected ${path} to match isPublicRoute`,
      ).toBe(true);
    }

    for (const priv of ["/admin", "/companies", "/onboarding", "/acme/projects"]) {
      expect(
        isPublic(new NextRequest(`https://tellzm.com${priv}`)),
        `expected ${priv} NOT to match isPublicRoute`,
      ).toBe(false);
    }
  });
});
