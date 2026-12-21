/**
 * Feature 072 — WorkspaceCaptchaSettings render/wiring smoke tests.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { WorkspaceCaptchaSettingsDTO } from "@axon/shared-types";
import { WorkspaceCaptchaSettings } from "../WorkspaceCaptchaSettings";

const mutateAsync = vi.fn();

const settingsFixture: WorkspaceCaptchaSettingsDTO = {
  provider: "turnstile",
  siteKey: "site-key-123",
  minScore: 0.5,
  enabledForPublicForms: false,
  secretConfigured: true,
};

vi.mock("../../ui/Toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("../../../hooks/useWorkspaceCaptchaSettings", () => ({
  useWorkspaceCaptchaSettings: () => ({
    isLoading: false,
    isError: false,
    data: settingsFixture,
  }),
  useUpdateWorkspaceCaptchaSettings: () => ({
    mutateAsync,
    isPending: false,
  }),
}));

afterEach(() => {
  cleanup();
  mutateAsync.mockReset();
});

describe("WorkspaceCaptchaSettings", () => {
  it("renders provider fields and masks configured secret", () => {
    render(<WorkspaceCaptchaSettings workspaceId="ws-1" />);
    expect(screen.getByText("CAPTCHA for public forms")).toBeTruthy();
    expect(screen.getByDisplayValue("site-key-123")).toBeTruthy();
    const secretInput = screen.getByPlaceholderText("••••••••") as HTMLInputElement;
    expect(secretInput.value).toBe("");
    expect(screen.getByRole("button", { name: /clear/i })).toBeTruthy();
  });
});
