// @vitest-environment jsdom
/**
 * Render tests for the unsubscribe confirmation page (spec 078 T156). The
 * page sits OUTSIDE the (app) group, so nothing above it supplies React
 * Query — it carries its own QueryClientProvider like the invite page does.
 * A missing provider is invisible to the typecheck and answers 500 on the
 * server, so the real page is rendered here on the server first.
 *
 * Contract (route: GET|POST /email/unsubscribe in
 * apps/api/src/routes/user-preferences.route.ts): opening the page must
 * change NOTHING — mail scanners follow links — so no request goes out on
 * load; the single button POSTs the token back.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToString } from "react-dom/server";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  searchParams: new URLSearchParams("token=tok123"),
}));

vi.mock("../../../src/lib/api-client", () => ({
  api: {
    get: (...args: unknown[]) => mocks.apiGet(...args),
    post: (...args: unknown[]) => mocks.apiPost(...args),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  ApiError: class ApiError extends Error {
    code: string;
    status: number;
    constructor(code: string, message: string, status: number) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
  setTokenGetter: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => mocks.searchParams,
}));

import EmailUnsubscribedPage from "../../../app/email/unsubscribed/page";
import { ApiError } from "../../../src/lib/api-client";

afterEach(() => {
  cleanup();
  mocks.apiGet.mockReset();
  mocks.apiPost.mockReset();
  mocks.searchParams = new URLSearchParams("token=tok123");
});

describe("email unsubscribed page (public route, no app provider above it)", () => {
  it("renders on the server without a provider above it", () => {
    let html = "";
    expect(() => {
      html = renderToString(<EmailUnsubscribedPage />);
    }).not.toThrow();
    expect(html).toContain("Unsubscribe");
  });

  it("sends no request on load", async () => {
    render(<EmailUnsubscribedPage />);
    // Let any accidental effect/subscription settle before judging.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });

  it("POSTs once on click and shows the turn-back-on notice", async () => {
    mocks.apiPost.mockResolvedValue({ received: true });
    render(<EmailUnsubscribedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await waitFor(() => expect(mocks.apiPost).toHaveBeenCalledTimes(1));
    expect(mocks.apiPost).toHaveBeenCalledWith("/email/unsubscribe?token=tok123");
    expect(await screen.findByText(/now off/i)).toBeInTheDocument();
    // Where to turn them back on: the profile page.
    expect(screen.getByRole("link", { name: /profile/i })).toHaveAttribute("href", "/profile");
  });

  it("a 400 answer says the link is not valid", async () => {
    mocks.apiPost.mockRejectedValue(
      new ApiError("INVALID_TOKEN", "This unsubscribe link is not valid.", 400),
    );
    render(<EmailUnsubscribedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    expect(await screen.findByText(/not valid/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unsubscribe" })).toBeNull();
  });

  it("no token in the address: the same message without a button", () => {
    mocks.searchParams = new URLSearchParams("");
    render(<EmailUnsubscribedPage />);
    expect(screen.getByText(/not valid/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unsubscribe" })).toBeNull();
  });
});
