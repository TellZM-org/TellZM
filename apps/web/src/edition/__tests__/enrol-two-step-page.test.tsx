// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { get, post, signOut } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), signOut: vi.fn() }));
vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get, post } };
});
vi.mock("../local-auth/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../local-auth/session")>()),
  signOut,
}));

import { EnrolTwoStepPage } from "../enrol-two-step-page";

const assign = vi.fn();
const BACK = "/acme/tasks?view=board";

beforeEach(() => {
  for (const mock of [get, post, signOut, assign]) mock.mockReset();
  const address = `/auth/enrol-two-step?redirect_url=${encodeURIComponent(BACK)}`;
  const url = new URL(address, "https://app.test");
  vi.stubGlobal("location", { pathname: url.pathname, search: url.search, origin: url.origin, href: url.href, assign });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EnrolTwoStepPage />
    </QueryClientProvider>,
  );
}

describe("EnrolTwoStepPage", () => {
  it("sets two-step up, shows the codes, and goes back to the page the person was on", async () => {
    get.mockResolvedValue({ enabled: false, required: true, recoveryCodesLeft: 0 });
    post.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith("/start") ? { secretBase32: "ABCD", otpauthUri: "otpauth://totp/x?secret=ABCD" } : { recoveryCodes: ["one-code"] }),
    );
    open();
    fireEvent.change(await screen.findByLabelText(/^password$/i), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: /continue/i }));
    fireEvent.change(await screen.findByLabelText(/code from your app/i), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /verify code/i }));
    expect(await screen.findByText("one-code")).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /done/i }));
    expect(assign.mock.calls).toEqual([[BACK]]);
  });

  it("asks for a new sign-in when two-step was set up on another device", async () => {
    get.mockResolvedValue({ enabled: true, required: true, recoveryCodesLeft: 8 });
    signOut.mockResolvedValue(undefined);
    open();
    fireEvent.click(await screen.findByRole("button", { name: /sign in again/i }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/sign-in?redirect_url=${encodeURIComponent(BACK)}`));
    expect(screen.queryByLabelText(/^password$/i)).toBeNull();
  });

  it("says so and stays when the sign-out did not reach the server", async () => {
    get.mockResolvedValue({ enabled: false, required: true, recoveryCodesLeft: 0 });
    signOut.mockRejectedValue(new Error("offline"));
    open();
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/still signed in/i);
    expect(assign).not.toHaveBeenCalled();
  });
});
