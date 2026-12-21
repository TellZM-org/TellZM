/**
 * The connect page (app/oauth/authorize) checks the assistant's
 * `redirect_uri` before it shows anything to click (S5). A script address
 * gets the "Invalid authorization request" screen with no Cancel and no
 * Approve; an ordinary or native-app address gets a Cancel that goes back to
 * it with `error=access_denied` and the state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const nav = vi.hoisted(() => ({ search: "", pathname: "/oauth/authorize", signedOut: false }));
const assignLocation = vi.fn();
const apiPost = vi.fn();
const routerPush = vi.fn();

vi.mock("@edition/auth", () => ({
  useAuth: () =>
    nav.signedOut
      ? { isLoaded: true, isSignedIn: false }
      : { isLoaded: true, isSignedIn: true },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("../../hooks/useWorkspace", () => ({
  useWorkspaces: () => ({
    data: [{ id: "ws1", name: "Acme", slug: "acme", companyId: "c1" }],
    refetch: vi.fn(async () => ({})),
  }),
}));
vi.mock("../../hooks/useCompanies", () => ({ useMyCompanies: () => ({ data: [{ id: "c1", name: "Acme Co" }] }) }));
vi.mock("../navigate", () => ({ assignLocation: (href: string) => assignLocation(href) }));
vi.mock("../api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: vi.fn(async () => {
        throw new Error("unknown client");
      }),
      post: (path: string, body: unknown) => apiPost(path, body),
    },
  };
});

import OAuthAuthorizePage from "../../../app/oauth/authorize/page";

function open(redirectUri: string): void {
  nav.search = new URLSearchParams({
    client_id: "client-1",
    redirect_uri: redirectUri,
    state: "st-1",
    scope: "projects.read",
    code_challenge: "challenge",
    code_challenge_method: "S256",
  }).toString();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <OAuthAuthorizePage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  assignLocation.mockReset();
  apiPost.mockReset();
  routerPush.mockReset();
  nav.signedOut = false;
  nav.pathname = "/oauth/authorize";
});

afterEach(cleanup);

describe("connect page sign-in redirect", () => {
  it("sends a signed-out visitor to sign-in with the full query string (community)", () => {
    nav.signedOut = true;
    nav.search = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://claude.ai/cb",
      state: "st+1",
      scope: "projects.read",
      code_challenge: "challenge",
      code_challenge_method: "S256",
    }).toString();
    vi.stubGlobal("location", {
      pathname: nav.pathname,
      search: `?${nav.search}`,
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <OAuthAuthorizePage />
      </QueryClientProvider>,
    );
    const here = `${nav.pathname}?${nav.search}`;
    expect(routerPush).toHaveBeenCalledWith(`/sign-in?redirect_url=${encodeURIComponent(here)}`);
    vi.unstubAllGlobals();
  });
});

describe("connect page redirect_uri", () => {
  it.each(["javascript:alert(document.domain)", "data:text/html,<script>alert(1)</script>", "intent://x#Intent;scheme=https;end", "https://claude.ai/cb#x"])(
    "shows the invalid-request screen for %j, with nothing to click",
    (redirectUri) => {
      open(redirectUri);
      expect(screen.getByText("Invalid authorization request")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /approve|connect|allow/i })).toBeNull();
      expect(assignLocation).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback?error=access_denied&state=st-1"],
    ["com.example.app:/callback", "com.example.app:/callback?error=access_denied&state=st-1"],
    [
      "cursor://anysphere.cursor-retrieval/callback",
      "cursor://anysphere.cursor-retrieval/callback?error=access_denied&state=st-1",
    ],
  ])("Cancel goes back to %j with access_denied and the state", (redirectUri, expected) => {
    open(redirectUri);
    expect(screen.queryByText("Invalid authorization request")).toBeNull();
    expect(screen.getByRole("button", { name: /^approve/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(assignLocation.mock.calls).toEqual([[expected]]);
  });

  it("does not follow an address the API returns after approval unless it is allowed", async () => {
    apiPost.mockResolvedValueOnce({ redirectUrl: "javascript:alert(1)" });
    open("https://claude.ai/cb");
    fireEvent.click(await screen.findByRole("button", { name: /^approve/i }));
    expect(await screen.findByText(/return address is not allowed/i)).toBeInTheDocument();
    expect(assignLocation).not.toHaveBeenCalled();

    apiPost.mockResolvedValueOnce({ redirectUrl: "https://claude.ai/cb?code=abc&state=st-1" });
    fireEvent.click(screen.getByRole("button", { name: /^approve/i }));
    await vi.waitFor(() => expect(assignLocation.mock.calls).toEqual([["https://claude.ai/cb?code=abc&state=st-1"]]));
  });
});
