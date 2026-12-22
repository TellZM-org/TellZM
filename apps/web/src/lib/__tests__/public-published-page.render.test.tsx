// @vitest-environment jsdom
/**
 * Render and contract tests for the public published-page reader (spec 078 T217).
 *
 * The page sits OUTSIDE the (app) route group, so nothing above it supplies
 * React Query — it carries its own QueryClientProvider and uses NO Clerk
 * session and NO member-only queries. Like invite-page.render.test.tsx, this
 * renders the real page on the server (renderToString) first, then exercises
 * open, password-protected, wrong-password, rate-limited, expired, and
 * not-found states, noindex metadata, middleware/segment wiring, and the
 * publish-screen link builder.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { renderToString } from "react-dom/server";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createRouteMatcher } from "@edition/auth-server";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const mockFetch = vi.fn();

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "acme", pageSlug: "handbook" }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

// The community edition hides publishing until it works from end to end; here it is tested as shown.
vi.mock("@edition/hidden-features", () => ({ hiddenFeatures: [] }));

// For the publish management screen link test
const mockPublishedList = vi.fn();
const mockUnpublishMutate = vi.fn();
vi.mock("../../hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { id: "ws_1", slug: "acme", name: "Acme" } }),
}));
vi.mock("../../hooks/usePublishing", () => ({
  usePublishedPages: () => ({ data: mockPublishedList(), isLoading: false }),
  useUnpublishPage: () => ({ mutate: mockUnpublishMutate, isPending: false, isError: false, error: null }),
}));
vi.mock("../../hooks/useCompanySlug", () => ({
  useCompanySlug: () => null,
}));

import PublicPublishedPage, { generateMetadata } from "../../../app/p/[workspaceSlug]/[pageSlug]/page";
import PublishPage from "../../../app/(app)/[workspaceSlug]/pages/publish/page";
import { PUBLIC_ROUTE_PATTERNS } from "../public-routes";
import { parseRoute, RESERVED_ROOT_SEGMENTS } from "../route-segments";
import { routeParams } from "../../__tests__/route-params";

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const samplePage = {
  slug: "handbook",
  mode: "live" as const,
  pageTitle: "Acme Handbook",
  blocks: [
    { id: "b1", type: "heading", content: "Getting Started", props: { level: 2 }, position: 1, parentBlockId: null },
    { id: "b2", type: "paragraph", content: "Welcome to our public handbook.", props: {}, position: 2, parentBlockId: null },
  ],
  seoTitle: "Acme Public Handbook",
  seoDescription: "Read our public handbook.",
  socialImageUrl: null,
  denyIndexing: false,
  watermark: "Confidential draft",
  snapshotAt: null,
  expiresAt: null,
};

beforeEach(() => {
  mockFetch.mockReset();
  mockPublishedList.mockReset();
  mockUnpublishMutate.mockReset();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("public published page route wiring (T217)", () => {
  it("reserves the root segment in RESERVED_ROOT_SEGMENTS so it is never read as a workspace or company slug", () => {
    expect(RESERVED_ROOT_SEGMENTS.has("p")).toBe(true);
    expect(parseRoute("/p/acme/handbook")).toEqual({
      companyPrefix: null,
      workspaceSlug: "",
      rest: [],
    });
  });

  it("marks /p/:workspaceSlug/:pageSlug as public in PUBLIC_ROUTE_PATTERNS", () => {
    expect(PUBLIC_ROUTE_PATTERNS).toContain("/p/(.*)");
    const isPublic = createRouteMatcher(PUBLIC_ROUTE_PATTERNS);
    expect(isPublic(new NextRequest("https://tellzm.com/p/acme/handbook"))).toBe(true);
  });

  it("does not import @clerk/nextjs in the published page reader", () => {
    const pageSrc = readFileSync(
      join(__dirname, "../../../app/p/[workspaceSlug]/[pageSlug]/page.tsx"),
      "utf8",
    );
    const clientSrc = readFileSync(
      join(__dirname, "../../../app/p/[workspaceSlug]/[pageSlug]/PublishedPageClient.tsx"),
      "utf8",
    );
    expect(pageSrc).not.toContain("@clerk/nextjs");
    expect(pageSrc).not.toContain("@edition/auth");
    expect(clientSrc).not.toContain("@clerk/nextjs");
    expect(clientSrc).not.toContain("@edition/auth");
  });
});

describe("public published page metadata and noindex (T217)", () => {
  it("sends noindex when denyIndexing is true", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, { success: true, data: { ...samplePage, denyIndexing: true } }),
    );
    const meta = await generateMetadata({
      params: routeParams({ workspaceSlug: "acme", pageSlug: "handbook" }),
    });
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.title).toBe("Acme Public Handbook");
  });

  it("allows indexing when denyIndexing is false", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, { success: true, data: { ...samplePage, denyIndexing: false } }),
    );
    const meta = await generateMetadata({
      params: routeParams({ workspaceSlug: "acme", pageSlug: "handbook" }),
    });
    expect(meta.robots).toBeUndefined();
    expect(meta.title).toBe("Acme Public Handbook");
    expect(meta.description).toBe("Read our public handbook.");
  });

  it("sends noindex for password-protected (401) and missing (404) pages", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(401, { success: false, error: { code: "PASSWORD_REQUIRED", message: "Password required" } }),
    );
    const protectedMeta = await generateMetadata({
      params: routeParams({ workspaceSlug: "acme", pageSlug: "secret" }),
    });
    expect(protectedMeta.robots).toEqual({ index: false, follow: false });

    mockFetch.mockResolvedValueOnce(
      jsonResponse(404, { success: false, error: { code: "NOT_FOUND", message: "Not found" } }),
    );
    const missingMeta = await generateMetadata({
      params: routeParams({ workspaceSlug: "acme", pageSlug: "missing" }),
    });
    expect(missingMeta.robots).toEqual({ index: false, follow: false });
  });
});

describe("public published page rendering (T217)", () => {
  it("renders on the server without any provider above it", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, { success: true, data: samplePage }));
    let html = "";
    const page = await PublicPublishedPage({ params: routeParams({ workspaceSlug: "acme", pageSlug: "handbook" }) });
    expect(() => {
      html = renderToString(page);
    }).not.toThrow();
    expect(html).toContain("TellZM");
  });

  it("loads and renders a public published page anonymously without sending Authorization", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(200, { success: true, data: samplePage }));

    render(await PublicPublishedPage({ params: routeParams({ workspaceSlug: "acme", pageSlug: "handbook" }) }));

    expect(await screen.findByRole("heading", { name: "Acme Handbook" })).toBeInTheDocument();
    expect(screen.getByText("Welcome to our public handbook.")).toBeInTheDocument();
    expect(screen.getByText("Confidential draft")).toBeInTheDocument();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/public\/acme\/handbook$/);
    expect(init.credentials).toBe("omit");
    expect((init.headers as Record<string, string> | undefined)?.["Authorization"]).toBeUndefined();
  });

  it("prompts for password on 401 PASSWORD_REQUIRED, posts to the public route, and unlocks", async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse(401, { success: false, error: { code: "PASSWORD_REQUIRED", message: "Password required" } }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { success: true, data: samplePage }));

    render(await PublicPublishedPage({ params: routeParams({ workspaceSlug: "acme", pageSlug: "handbook" }) }));

    const input = await screen.findByLabelText(/password/i);
    fireEvent.change(input, { target: { value: "open-sesame" } });
    fireEvent.click(screen.getByRole("button", { name: /unlock|view page|continue/i }));

    expect(await screen.findByRole("heading", { name: "Acme Handbook" })).toBeInTheDocument();

    expect(mockFetch).toHaveBeenCalledTimes(2);
    const [postUrl, postInit] = mockFetch.mock.calls[1] as [string, RequestInit];
    expect(postUrl).toMatch(/\/public\/acme\/handbook$/);
    expect(postInit.method).toBe("POST");
    expect(JSON.parse(String(postInit.body))).toEqual({ password: "open-sesame" });
  });

  it("shows a clear wrong-password state on 401 INVALID_PASSWORD", async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse(401, { success: false, error: { code: "PASSWORD_REQUIRED", message: "Password required" } }),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, { success: false, error: { code: "INVALID_PASSWORD", message: "Invalid password" } }),
      );

    render(await PublicPublishedPage({ params: routeParams({ workspaceSlug: "acme", pageSlug: "handbook" }) }));

    const input = await screen.findByLabelText(/password/i);
    fireEvent.change(input, { target: { value: "wrong-guess" } });
    fireEvent.click(screen.getByRole("button", { name: /unlock|view page|continue/i }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/incorrect password|invalid password/i);
  });

  it("shows a clear too-many-attempts state on 429 RATE_LIMITED", async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse(401, { success: false, error: { code: "PASSWORD_REQUIRED", message: "Password required" } }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          429,
          { success: false, error: { code: "RATE_LIMITED", message: "Too many password attempts. Try again later." } },
          { "Retry-After": "120" },
        ),
      );

    render(await PublicPublishedPage({ params: routeParams({ workspaceSlug: "acme", pageSlug: "handbook" }) }));

    const input = await screen.findByLabelText(/password/i);
    fireEvent.change(input, { target: { value: "guess-11" } });
    fireEvent.click(screen.getByRole("button", { name: /unlock|view page|continue/i }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /too many attempts/i })).toBeInTheDocument();
    });
    expect(screen.getByRole("alert").textContent).toMatch(/2 minutes/i);
  });

  it("shows a clear not-found state on 404 NOT_FOUND", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(404, { success: false, error: { code: "NOT_FOUND", message: "Not found" } }),
    );

    render(await PublicPublishedPage({ params: routeParams({ workspaceSlug: "acme", pageSlug: "missing" }) }));

    expect(await screen.findByRole("heading", { name: /not found/i })).toBeInTheDocument();
  });

  it("shows a clear expired state on 410 GONE", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(410, { success: false, error: { code: "GONE", message: "Published page has expired" } }),
    );

    render(await PublicPublishedPage({ params: routeParams({ workspaceSlug: "acme", pageSlug: "old" }) }));

    expect(await screen.findByRole("heading", { name: /expired/i })).toBeInTheDocument();
  });
});

describe("web publishing screen link builder (T217)", () => {
  it("builds the public link from workspaceSlug and slug when API omits publicUrl", () => {
    mockPublishedList.mockReturnValue([
      {
        id: "pub_1",
        pageId: "pg_1",
        workspaceId: "ws_1",
        slug: "handbook",
        mode: "live",
        isActive: true,
        expiresAt: null,
        seoTitle: "Handbook SEO",
      },
    ]);

    render(<PublishPage params={routeParams({ workspaceSlug: "acme" })} />);

    const publicLink = screen.getByTitle("View public page");
    expect(publicLink).toHaveAttribute("href", "/p/acme/handbook");
  });
});
