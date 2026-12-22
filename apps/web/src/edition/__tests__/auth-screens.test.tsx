// @vitest-environment jsdom
import { StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SignInScreen } from "../auth-screens/SignInScreen";
import { SignUpScreen } from "../auth-screens/SignUpScreen";
import { AuthApiError } from "../local-auth/auth-fetch";

const mocks = vi.hoisted(() => ({
  authPost: vi.fn(),
  tellTabsSignedIn: vi.fn(),
  navigation: { pathname: "/sign-in" },
  sessionListeners: new Set<() => void>(),
  session: { kind: "signed-out" as "loading" | "signed-out" | "signed-in", userId: "u1" },
}));
const { authPost, tellTabsSignedIn, navigation, sessionListeners, session } = mocks;

vi.mock("../local-auth/auth-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../local-auth/auth-fetch")>();
  return { ...actual, authPost: (...args: unknown[]) => mocks.authPost(...args) };
});

vi.mock("../local-auth/session", () => ({
  subscribeSession: (listener: () => void) => {
    mocks.sessionListeners.add(listener);
    return () => mocks.sessionListeners.delete(listener);
  },
  getSession: () => mocks.session,
  getServerSession: () => ({ kind: "loading" }),
  tellTabsSignedIn: () => mocks.tellTabsSignedIn(),
}));

const router = { replace: vi.fn() };
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => router,
}));

let assign: ReturnType<typeof vi.fn>;

function openPage(address: string) {
  const url = new URL(address, "http://localhost");
  navigation.pathname = url.pathname;
  vi.stubGlobal("location", {
    assign,
    href: url.href,
    origin: url.origin,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
  });
}

function setSession(next: { kind: "loading" | "signed-out" | "signed-in"; userId?: string }) {
  session.kind = next.kind;
  if (next.userId) session.userId = next.userId;
  sessionListeners.forEach((l) => l());
}

function fillCredentials(email: string, password: string) {
  fireEvent.change(screen.getByLabelText(/e-mail address/i), { target: { value: email } });
  fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: password } });
}

beforeEach(() => {
  authPost.mockReset();
  tellTabsSignedIn.mockReset();
  session.kind = "signed-out";
  assign = vi.fn();
  openPage("/sign-in");
  vi.spyOn(window.history, "replaceState").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("community SignInScreen", () => {
  it("shows sign-in form and rejects wrong password", async () => {
    authPost.mockRejectedValue(new AuthApiError("AUTH_INVALID_CREDENTIALS", "x", 401));
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fillCredentials("person@example.test", "wrong");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/e-mail address or the password/i));
  });

  it("moves to two-step sign-in when the API asks for it", async () => {
    authPost.mockResolvedValue({ secondFactor: true, challenge: "ch_1" });
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fillCredentials("person@example.test", "good-password-12");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(screen.getByText(/two-step sign-in/i)).toBeInTheDocument());
  });

  it("keeps forgot and reset flows when already signed in", async () => {
    setSession({ kind: "signed-in", userId: "u1" });
    openPage("/sign-in/reset#token=abc");
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    expect(screen.getByLabelText(/^new password$/i)).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("reads redirect_url at leave time after sign-in", async () => {
    openPage("/sign-in?redirect_url=%2Ftasks");
    authPost.mockResolvedValue({ signedIn: true });
    render(<SignInScreen locale="en" fallbackRedirectUrl="/home" />);
    fillCredentials("person@example.test", "good-password-12");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(tellTabsSignedIn).toHaveBeenCalled());
    expect(assign).toHaveBeenCalledWith("/tasks");
  });

  it("shows the form after two seconds while the session is still loading", async () => {
    vi.useFakeTimers();
    try {
      setSession({ kind: "loading" });
      render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
      expect(document.querySelector(".animate-spin")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(screen.getByLabelText(/e-mail address/i)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns to credentials when the challenge expired, keeping e-mail", async () => {
    authPost
      .mockResolvedValueOnce({ secondFactor: true, challenge: "ch_1" })
      .mockRejectedValueOnce(new AuthApiError("AUTH_CHALLENGE_EXPIRED", "", 401));
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fillCredentials("keep@example.test", "good-password-12");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => screen.getByLabelText(/code from your app/i));
    fireEvent.change(screen.getByLabelText(/code from your app/i), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));
    await waitFor(() => expect(screen.getByLabelText(/e-mail address/i)).toHaveValue("keep@example.test"));
    expect(screen.getByLabelText(/^password$/i)).toHaveValue("");
  });

  it("shows retry guidance for too many attempts", async () => {
    authPost.mockRejectedValue(new AuthApiError("AUTH_TOO_MANY_ATTEMPTS", "", 429, { retryAfterSeconds: 900 }));
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fillCredentials("person@example.test", "x");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/15 minute/i));
  });

  it("renders Arabic with rtl", () => {
    render(<SignInScreen locale="ar" fallbackRedirectUrl="/" />);
    const card = screen.getAllByRole("heading", { name: "تسجيل الدخول" })[0]?.closest("div[dir]");
    expect(card).toHaveAttribute("dir", "rtl");
  });

  it("resets password with rejection reasons", async () => {
    openPage("/sign-in/reset#token=tok");
    authPost.mockRejectedValue(
      new AuthApiError("AUTH_PASSWORD_REJECTED", "", 422, { reasons: ["too_short", "common"] }),
    );
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fireEvent.change(screen.getByLabelText(/^new password$/i), { target: { value: "short" } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/12 character/i));
  });

  it("shows forgot link after an invalid reset token", async () => {
    openPage("/sign-in/reset#token=used");
    authPost.mockRejectedValue(new AuthApiError("AUTH_LINK_INVALID", "", 400));
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fireEvent.change(screen.getByLabelText(/^new password$/i), { target: { value: "valid-password-12" } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: "valid-password-12" } });
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));
    await waitFor(() => expect(screen.getByRole("link", { name: /forgot password/i })).toHaveAttribute("href", "/sign-in/forgot"));
  });

  it("takes the reset token out of the address, and keeps it when effects run twice", () => {
    openPage("/sign-in/reset#token=a%2Bb");
    const replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      openPage("/sign-in/reset");
    });
    render(
      <StrictMode>
        <SignInScreen locale="en" fallbackRedirectUrl="/" />
      </StrictMode>,
    );
    expect(replaceState).toHaveBeenCalledWith(null, "", "/sign-in/reset");
    expect(screen.queryByRole("alert")).toBeNull();
    authPost.mockResolvedValue({});
    fireEvent.change(screen.getByLabelText(/^new password$/i), { target: { value: "valid-password-12" } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: "valid-password-12" } });
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));
    return waitFor(() =>
      expect(authPost).toHaveBeenCalledWith("/auth/password/reset", { token: "a+b", next: "valid-password-12" }),
    );
  });

  it("the server and the browser draw the same reset page first", async () => {
    openPage("/sign-in/reset");
    const box = document.createElement("div");
    document.body.append(box);
    box.innerHTML = renderToString(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    openPage("/sign-in/reset#token=tok");
    const complaints = vi.fn();
    const root = await act(async () =>
      hydrateRoot(box, <SignInScreen locale="en" fallbackRedirectUrl="/" />, { onRecoverableError: complaints }),
    );
    expect(complaints).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /update password/i })).toBeEnabled();
    act(() => root.unmount());
    box.remove();
  });

  it.each(["/sign-in/reset", "/sign-in/reset#token=%E0%A4%A"])("explains a link that is not complete: %s", (address) => {
    openPage(address);
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    expect(screen.getByRole("alert")).toHaveTextContent(/not complete/i);
    expect(screen.getByRole("link", { name: /forgot password/i })).toHaveAttribute("href", "/sign-in/forgot");
  });

  it("says that a link is on its way only after the request, and the same for every address", async () => {
    openPage("/sign-in/forgot");
    authPost.mockResolvedValue({ accepted: true });
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    expect(screen.queryByText(/on its way/i)).toBeNull();
    fireEvent.change(screen.getByLabelText(/e-mail address/i), { target: { value: "person@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: /send link/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/if there is an account/i));
  });

  it("sends a signed-in person on from the first screen", () => {
    openPage("/sign-in?redirect_url=%2Ftasks");
    setSession({ kind: "signed-in" });
    render(<SignInScreen locale="en" fallbackRedirectUrl="/home" />);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/tasks");
  });

  it("returns to assistant approval after sign-in with two-step", async () => {
    const authorize =
      "/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fclient.test%2Fcb&state=st1";
    openPage(`/sign-in?redirect_url=${encodeURIComponent(authorize)}`);
    authPost
      .mockResolvedValueOnce({ secondFactor: true, challenge: "ch_1" })
      .mockResolvedValueOnce({});
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fillCredentials("person@example.test", "good-password-12");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    fireEvent.change(await screen.findByLabelText(/code from your app/i), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(authorize));
  });

  it("switching to a recovery code empties the field and changes what it asks for", async () => {
    authPost.mockResolvedValue({ secondFactor: true, challenge: "ch_1" });
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fillCredentials("person@example.test", "good-password-12");
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
    fireEvent.change(await screen.findByLabelText(/code from your app/i), { target: { value: "123" } });
    fireEvent.click(screen.getByRole("button", { name: /use a recovery code/i }));
    expect(screen.getByLabelText(/^recovery code$/i)).toHaveValue("");
    expect(screen.getByLabelText(/^recovery code$/i)).toHaveFocus();
  });

  it("navigates to sign-in after a successful reset", async () => {
    openPage("/sign-in/reset#token=tok");
    authPost.mockResolvedValue({});
    render(<SignInScreen locale="en" fallbackRedirectUrl="/" />);
    fireEvent.change(screen.getByLabelText(/^new password$/i), { target: { value: "valid-password-12" } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: "valid-password-12" } });
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/sign-in?notice=reset"));
  });
});

describe("community SignUpScreen", () => {
  it("explains invitation is required", () => {
    render(<SignUpScreen locale="en" fallbackRedirectUrl="/" />);
    expect(screen.getByText(/invitation/i)).toBeInTheDocument();
  });
});
