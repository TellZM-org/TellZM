// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CompanyMemberDTO, CompanySignInSettingsResponse } from "@axon/shared-types";

const { get, post, ask, toast } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), ask: vi.fn(), toast: vi.fn() }));
vi.mock("../../hooks/useWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useWorkspace")>()),
  useMe: () => ({ data: { id: "user-me" } }),
}));
// The subject of the token is another value than User.id; nothing here may compare with it.
vi.mock("@edition/auth", () => ({ useAuth: () => ({ userId: "subject-of-me" }) }));
vi.mock("../../components/ui/Toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("../../lib/question", () => ({ ask }));
vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get, post } };
});

import { CompanyMemberSignInActions } from "../company-auth";

const RESET_PASSWORD = { name: /reset password link/i };
const RESET_TWO_STEP = { name: /reset two-step/i };
let settings: CompanySignInSettingsResponse;

beforeEach(() => {
  for (const mock of [get, post, ask, toast]) mock.mockReset();
  settings = {
    twoStepRequired: false,
    members: ["user-me", "user-b"].map((userId) => ({ userId, hasPassword: true, twoStep: true })),
  };
  get.mockImplementation(() => Promise.resolve(settings));
});
afterEach(cleanup);

type Role = CompanyMemberDTO["role"];

function show({ userId = "user-b", role = "MEMBER", actor = "ADMIN" }: { userId?: string; role?: Role; actor?: Role } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const member: CompanyMemberDTO = {
    id: `row-${userId}`,
    companyId: "co_1",
    userId,
    role,
    pending: false,
    isActive: true,
    joinedAt: "2026-01-01T00:00:00.000Z",
    inviteExpiresAt: null,
    user: { id: userId, email: `${userId}@example.test`, name: userId },
  };
  render(
    <QueryClientProvider client={qc}>
      <CompanyMemberSignInActions companyId="co_1" member={member} actorRole={actor} />
    </QueryClientProvider>,
  );
  return qc;
}

describe("CompanyMemberSignInActions", () => {
  it("offers both actions to an administrator for a member", async () => {
    show();
    expect(await screen.findByRole("button", RESET_PASSWORD)).toBeInTheDocument();
    expect(screen.getByRole("button", RESET_TWO_STEP)).toBeInTheDocument();
  });

  it.each([
    ["oneself", { userId: "user-me", actor: "OWNER" as const }],
    ["an owner, to an administrator", { role: "OWNER" as const }],
    ["anybody, to a member", { actor: "MEMBER" as const }],
  ])("offers nothing for %s", async (_name, options) => {
    show(options);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers nothing while the settings are unknown", async () => {
    get.mockRejectedValue(new Error("offline"));
    show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the link in a dialog and keeps it nowhere after that", async () => {
    post.mockResolvedValue({ resetUrl: "https://app.test/reset/secret-part" });
    const qc = show();
    fireEvent.click(await screen.findByRole("button", RESET_PASSWORD));
    expect(await screen.findByDisplayValue(/secret-part/)).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(JSON.stringify(qc.getMutationCache().getAll().map((m) => m.state.data ?? null))).not.toContain("secret-part"),
    );
  });

  it("takes the two-step action away once it is done", async () => {
    ask.mockResolvedValue(true);
    post.mockImplementation(() => {
      settings = { ...settings, members: settings.members.map((m) => ({ ...m, twoStep: false })) };
      return Promise.resolve({});
    });
    show();
    fireEvent.click(await screen.findByRole("button", RESET_TWO_STEP));
    await waitFor(() => expect(screen.queryByRole("button", RESET_TWO_STEP)).toBeNull());
    expect(post).toHaveBeenCalledWith("/companies/co_1/members/user-b/reset-two-step");
  });

  it("does nothing when the question is answered with no", async () => {
    ask.mockResolvedValue(false);
    show();
    fireEvent.click(await screen.findByRole("button", RESET_TWO_STEP));
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(post).not.toHaveBeenCalled();
  });
});
