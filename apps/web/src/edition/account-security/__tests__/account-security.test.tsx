// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: unknown[]) => apiGet(...args),
      post: (...args: unknown[]) => apiPost(...args),
      delete: (...args: unknown[]) => apiDelete(...args),
    },
  };
});

import { ApiError } from "../../../lib/api-client";
import { AccountSecurity } from "../AccountSecurity";
import { RecoveryCodes } from "../RecoveryCodes";
import { TwoStepSetup } from "../TwoStepSetup";

function renderSecurity() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { qc, ...render(
    <QueryClientProvider client={qc}>
      <AccountSecurity />
    </QueryClientProvider>,
  ) };
}

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  apiPost.mockReset();
  apiDelete.mockReset();
  apiGet.mockImplementation((path: string) => {
    if (path === "/auth/two-step") {
      return Promise.resolve({ enabled: false, required: false, recoveryCodesLeft: 0 });
    }
    if (path === "/auth/sessions") return Promise.resolve({ sessions: [] });
    return Promise.reject(new Error(`unexpected ${path}`));
  });
});

describe("AccountSecurity", () => {
  it("shows try again when two-step status fails to load", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/auth/two-step") return Promise.reject(new Error("network"));
      if (path === "/auth/sessions") return Promise.resolve({ sessions: [] });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    renderSecurity();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("shows try again when sessions fail to load", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/auth/two-step") {
        return Promise.resolve({ enabled: false, required: false, recoveryCodesLeft: 0 });
      }
      if (path === "/auth/sessions") return Promise.reject(new Error("network"));
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    renderSecurity();
    const buttons = await screen.findAllByRole("button", { name: "Try again" });
    expect(buttons.length).toBeGreaterThanOrEqual(1);
  });

  it("shows a refusal when the current password is wrong", async () => {
    apiPost.mockRejectedValue(new ApiError("AUTH_WRONG_CURRENT_PASSWORD", "The password is not correct.", 401));
    renderSecurity();
    fireEvent.change(await screen.findByLabelText(/current password/i), { target: { value: "old" } });
    fireEvent.change(screen.getByLabelText(/^new password$/i), { target: { value: "new-password-12" } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: "new-password-12" } });
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/password is not correct/i);
    expect(screen.getByRole("alert").textContent).not.toMatch(/e-mail address/i);
  });

  it("clears the password prompt on cancel", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/auth/two-step") {
        return Promise.resolve({ enabled: true, required: false, recoveryCodesLeft: 5 });
      }
      if (path === "/auth/sessions") return Promise.resolve({ sessions: [] });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    renderSecurity();
    fireEvent.click(await screen.findByRole("button", { name: /new recovery codes/i }));
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(screen.queryByLabelText(/^password$/i)).toBeNull();
  });

  it("shows a row error when ending one session fails", async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === "/auth/two-step") {
        return Promise.resolve({ enabled: false, required: false, recoveryCodesLeft: 0 });
      }
      if (path === "/auth/sessions") {
        return Promise.resolve({
          sessions: [
            {
              id: "s_other",
              current: false,
              userAgent: "Mozilla/5.0",
              ipAddress: "1.2.3.4",
              lastSeenAt: new Date().toISOString(),
            },
            {
              id: "s_here",
              current: true,
              userAgent: "Mozilla/5.0",
              ipAddress: null,
              lastSeenAt: new Date().toISOString(),
            },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    apiDelete.mockRejectedValue(new ApiError("AUTH_SESSION_UNKNOWN", "Session ended", 404));
    renderSecurity();
    fireEvent.click(await screen.findByRole("button", { name: /end session/i }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});

describe("AccountSecurity, two-step section", () => {
  const twoStep = (enabled: boolean, required = false) =>
    apiGet.mockImplementation((path: string) =>
      Promise.resolve(path === "/auth/two-step" ? { enabled, required, recoveryCodesLeft: 5 } : { sessions: [] }),
    );

  it("keeps new recovery codes alone on the screen, even when a refresh fails", async () => {
    twoStep(true);
    apiPost.mockResolvedValue({ recoveryCodes: ["alpha-code"] });
    const { qc } = renderSecurity();
    fireEvent.click(await screen.findByRole("button", { name: /new recovery codes/i }));
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "secret" } });
    apiGet.mockRejectedValue(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));
    expect(await screen.findByText("alpha-code")).toBeInTheDocument();
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(screen.getByText("alpha-code")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /new recovery codes|turn off|cancel/i })).toBeNull();
    expect(screen.getByRole("button", { name: /done/i })).toBeDisabled();
  });

  it("can be cancelled before it is on", async () => {
    twoStep(false);
    renderSecurity();
    fireEvent.click(await screen.findByRole("button", { name: /turn on two-step/i }));
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(await screen.findByRole("button", { name: /turn on two-step/i })).toBeInTheDocument();
  });

  it("does not offer to turn off what a company requires", async () => {
    twoStep(true, true);
    renderSecurity();
    expect(await screen.findByText(/requires two-step sign-in/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /turn off/i })).toBeNull();
  });
});

describe("TwoStepSetup", () => {
  it("does not keep recovery codes in the query cache after done", async () => {
    const onDone = vi.fn();
    apiPost.mockImplementation((path: string) => {
      if (path === "/auth/totp/start") {
        return Promise.resolve({ secretBase32: "SECRETBASE32", otpauthUri: "otpauth://test" });
      }
      if (path === "/auth/totp/confirm") {
        return Promise.resolve({ recoveryCodes: ["alpha-code", "beta-code"] });
      }
      return Promise.reject(new Error(path));
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TwoStepSetup passwordIntro="Password" onDone={onDone} />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: /continue/i }));
    fireEvent.change(await screen.findByLabelText(/code from your app/i), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /verify code/i }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/auth/totp/confirm", { code: "123456" }));
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /done/i }));
    expect(onDone).toHaveBeenCalled();
    const cache = JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data));
    expect(cache).not.toContain("alpha-code");
    expect(document.body.textContent).not.toContain("alpha-code");
  });
});

describe("RecoveryCodes", () => {
  afterEach(() => cleanup());

  it("does not leave codes in the document after close", () => {
    const onClose = vi.fn();
    const { unmount } = render(
      <RecoveryCodes codes={["code-one", "code-two"]} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
    unmount();
    expect(document.body.textContent).not.toContain("code-one");
  });
});
