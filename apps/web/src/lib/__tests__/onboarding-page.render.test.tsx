// @vitest-environment jsdom
/**
 * Render test for the onboarding page (spec 078 T148). The route sits OUTSIDE
 * the (app) group, so nothing above it supplies the app's providers — the page
 * wraps itself in <Providers> (as app/page.tsx does) because the api client's
 * token bridge and the plan-limit dialog both live there. A missing wrapper is
 * invisible to the typecheck and then breaks at runtime, so the real page is
 * rendered here.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToString } from "react-dom/server";
import { cleanup, render, screen } from "@testing-library/react";

// getToken must be a STABLE reference: OnboardingFlow's authFetch useCallback
// depends on it, and the slug-check effect depends on authFetch — a fresh
// function per render loops that effect forever (the real Clerk memoises
// getToken; the mock must too).
const authMock = vi.hoisted(() => ({
  getToken: async () => "test-token",
}));

vi.mock("@edition/auth", () => ({
  useAuth: () => ({ isSignedIn: true, isLoaded: true, getToken: authMock.getToken }),
  useSignOut: () => vi.fn(),
  // ThemeProvider (inside <Providers>) reads useUser for the server preference.
  useUser: () => ({ isSignedIn: true, isLoaded: true, user: null }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const apiGet = vi.fn();
const apiPut = vi.fn();

vi.mock("../../../src/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/lib/api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: Parameters<typeof actual.api.get>) => apiGet(...args),
      put: (...args: Parameters<typeof actual.api.put>) => apiPut(...args),
    },
  };
});

import OnboardingPage from "../../../app/onboarding/page";

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  apiPut.mockReset();
});

describe("onboarding page (no app provider above it)", () => {
  it("renders on the server without a provider above it", () => {
    let html = "";
    expect(() => {
      html = renderToString(<OnboardingPage />);
    }).not.toThrow();
    expect(html).toContain("workspace");
  });

  it("shows the first step (workspace name)", () => {
    render(<OnboardingPage />);
    expect(screen.getByText("What's your workspace called?")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("My Company")).toBeInTheDocument();
  });
});
