// @vitest-environment jsdom
/**
 * Render test for the invite landing page (spec 078 T145). The page sits
 * OUTSIDE the (app) group, so nothing above it supplies React Query — the
 * page must carry its own QueryClientProvider the way app/page.tsx does. A
 * missing provider is invisible to the typecheck and to unit tests and then
 * answers 500 on the server (this happened to the home page on 2026-12-12),
 * so the real page is rendered here, signed out and signed in.
 */
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence";
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToString } from "react-dom/server";
import { cleanup, render, screen } from "@testing-library/react";

const lookupPayload = {
  inviteType: "workspace",
  name: "Acme Workspace",
  inviterName: "Dana Owner",
  email: "j***@example.com",
  expiresAt: "2999-06-01T00:00:00.000Z",
};

const apiGet = vi.fn();
const apiPost = vi.fn();

// Clerk's UseAuthReturn is a wide discriminated union; the page only reads
// isLoaded/isSignedIn/getToken, so drive a plain mutable state object rather
// than mocking the full union shape.
type AuthState = {
  isSignedIn: boolean;
  isLoaded: boolean;
  getToken: () => Promise<string | null>;
};
const auth = vi.hoisted(() => ({
  state: {
    isSignedIn: false,
    isLoaded: true,
    getToken: async () => null,
  } as {
    isSignedIn: boolean;
    isLoaded: boolean;
    getToken: () => Promise<string | null>;
  },
}));

vi.mock("@edition/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@edition/auth")>();
  return {
    ...actual,
    useAuth: () => auth.state,
    useSignOut: () => vi.fn(),
  };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ token: "tok123" }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

vi.mock("../../../src/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/lib/api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: Parameters<typeof actual.api.get>) => apiGet(...args),
      post: (...args: Parameters<typeof actual.api.post>) => apiPost(...args),
    },
  };
});

import InvitePage from "../../../app/invite/[token]/page";

const signedOut: AuthState = {
  isSignedIn: false,
  isLoaded: true,
  getToken: async () => null,
};
const signedIn: AuthState = {
  isSignedIn: true,
  isLoaded: true,
  getToken: async () => "test-token",
};

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  apiPost.mockReset();
  apiGet.mockResolvedValue(lookupPayload);
  auth.state = signedOut;
});

apiGet.mockResolvedValue(lookupPayload);

describe("invite page (public route, no app provider above it)", () => {
  it("renders on the server, signed out, without a provider above it", () => {
    let html = "";
    expect(() => {
      html = renderToString(<InvitePage />);
    }).not.toThrow();
    expect(html).toContain("TellZM");
  });

  it("renders on the server, signed in, without throwing", () => {
    auth.state = signedIn;
    let html = "";
    expect(() => {
      html = renderToString(<InvitePage />);
    }).not.toThrow();
    expect(html).toContain("TellZM");
  });

  it.skipIf(!HAS_CLOUD_TREE)("signed out, once the lookup resolves: invite details and return-carrying sign-up/sign-in links", async () => {
    render(<InvitePage />);
    expect(await screen.findByText("Acme Workspace")).toBeInTheDocument();
    expect(screen.getByText("Dana Owner")).toBeInTheDocument();
    expect(screen.getByText("j***@example.com")).toBeInTheDocument();

    const signUp = screen.getByRole("link", { name: /sign up to join/i });
    expect(signUp.getAttribute("href")).toBe(
      `/sign-up?redirect_url=${encodeURIComponent("/invite/tok123")}`,
    );
    const signIn = screen.getByRole("link", { name: "Sign in" });
    expect(signIn.getAttribute("href")).toBe(
      `/sign-in?redirect_url=${encodeURIComponent("/invite/tok123")}`,
    );
  });

  it("signed in, once the lookup resolves: Accept and Decline with loading-free buttons", async () => {
    auth.state = signedIn;
    render(<InvitePage />);
    expect(await screen.findByText("Acme Workspace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /accept invitation/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Decline" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: /sign up to join/i })).toBeNull();
  });
});
