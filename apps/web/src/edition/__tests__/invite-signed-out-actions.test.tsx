// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { INVITE_ACCOUNT_EXISTS } from "@axon/shared-types";

const authPost = vi.fn();
const tellTabsSignedIn = vi.fn();
const assign = vi.fn();

vi.mock("../local-auth/auth-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../local-auth/auth-fetch")>();
  return {
    ...actual,
    authPost: (...args: unknown[]) => authPost(...args),
  };
});

vi.mock("../local-auth/session", () => ({
  tellTabsSignedIn: () => tellTabsSignedIn(),
  signOut: vi.fn(),
}));

vi.mock("../../components/ui/Toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("../../lib/unsaved-work", () => ({
  confirmDiscardingUnsavedWork: async () => true,
}));

import { InviteSignedOutActions } from "../invite-signed-out-actions";

const invite = {
  inviteType: "workspace" as const,
  name: "Acme",
  email: "user@example.com",
  expiresAt: "2999-01-01T00:00:00.000Z",
  inviterName: "Dana",
};

beforeEach(() => {
  vi.stubGlobal("location", { ...window.location, assign });
});

afterEach(() => {
  cleanup();
  authPost.mockReset();
  tellTabsSignedIn.mockReset();
  assign.mockReset();
  vi.unstubAllGlobals();
});

describe("InviteSignedOutActions", () => {
  it("joins with password and redirects to the workspace", async () => {
    authPost.mockResolvedValue({ signedIn: true, inviteType: "workspace", slug: "acme" });
    render(
      <InviteSignedOutActions
        token="tok"
        invite={invite}
        signInHref="/sign-in"
        signUpHref="/sign-up"
        invitePath="/invite/tok"
        onTerminalInviteError={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Sam" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "good-password-12" } });
    fireEvent.click(screen.getByRole("button", { name: /join with password/i }));
    await waitFor(() => expect(tellTabsSignedIn).toHaveBeenCalled());
    expect(authPost).toHaveBeenCalledWith("/invites/tok/accept-with-password", expect.any(Object));
    expect(assign).toHaveBeenCalledWith("/acme");
  });

  it("shows sign-in when the address already has an account", async () => {
    const { AuthApiError } = await import("../local-auth/auth-fetch");
    authPost.mockRejectedValue(new AuthApiError(INVITE_ACCOUNT_EXISTS, "exists", 409, undefined));
    render(
      <InviteSignedOutActions
        token="tok"
        invite={invite}
        signInHref="/sign-in?redirect=%2Finvite%2Ftok"
        signUpHref="/sign-up"
        invitePath="/invite/tok"
        onTerminalInviteError={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Sam" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: /join with password/i }));
    expect(await screen.findByText(/already has an account/i)).toBeInTheDocument();
    const alert = screen.getByRole("alert");
    expect(alert.querySelector('a[href="/sign-in?redirect=%2Finvite%2Ftok"]')).not.toBeNull();
  });
});
