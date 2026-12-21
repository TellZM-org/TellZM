// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockToast = vi.fn();
const mockApiPost = vi.fn();
const mockApiGet = vi.fn();

vi.mock("next/navigation", () => ({
  useParams: () => ({ companySlug: "acme" }),
}));

vi.mock("../../hooks/useCompanyBySlug", () => ({
  useCompanyBySlug: () => ({
    data: {
      id: "comp_1",
      name: "Acme Corp",
      slug: "acme",
      callerRole: "OWNER",
    },
  }),
}));

vi.mock("../../hooks/useCompanyMembers", () => ({
  memberKeys: { list: (id: string) => ["company-members", id] },
  useCompanyMembers: () => ({
    data: [],
    isLoading: false,
  }),
  useRemoveCompanyMember: () => ({ mutate: vi.fn(), isPending: false }),
  useResendCompanyInvite: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
  useUpdateCompanyMember: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("../../components/ui/Toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock("@edition/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@edition/shell")>()),
  SeatNotice: () => null,
  SeatConfirm: () => null,
}));

vi.mock("../api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      post: (...args: unknown[]) => mockApiPost(...args),
      get: (...args: unknown[]) => mockApiGet(...args),
    },
  };
});

import CompanyMembersPage from "../../../app/(app)/companies/[companySlug]/settings/members/page";

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <CompanyMembersPage />
    </QueryClientProvider>,
  );
}

describe("CompanyMembersPage invite copy", () => {
  beforeEach(() => {
    mockToast.mockReset();
    mockApiPost.mockReset();
    mockApiGet.mockReset();
    mockApiGet.mockImplementation((path: string) => {
      if (path === "/optional-services") {
        return Promise.resolve({ mail: null, googleSheets: null });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("explains that invitees receive an invite and join when they accept, not added straight away", () => {
    renderPage();
    const text = document.body.textContent ?? "";

    expect(text).not.toMatch(/added straight away/i);
    expect(text).toMatch(/invit/i);
    expect(text).toMatch(/accept/i);
  });

  it("toasts that an invitation was sent when emailQueued is true or omitted", async () => {
    mockApiPost.mockResolvedValueOnce({ pending: false, emailQueued: true });
    renderPage();

    const input = screen.getByPlaceholderText("name@company.com");
    fireEvent.change(input, { target: { value: "existing@acme.com" } });
    fireEvent.click(screen.getByRole("button", { name: /^Invite$/i }));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        "success",
        expect.stringMatching(/invitation sent to existing@acme\.com/i),
      );
    });

    cleanup();
    mockApiPost.mockReset();
    mockApiPost.mockResolvedValueOnce({ pending: false });
    renderPage();
    const input2 = screen.getByPlaceholderText("name@company.com");
    fireEvent.change(input2, { target: { value: "other@acme.com" } });
    fireEvent.click(screen.getByRole("button", { name: /^Invite$/i }));
    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        "success",
        expect.stringMatching(/invitation sent to other@acme\.com/i),
      );
    });
    expect(mockToast).not.toHaveBeenCalledWith(
      "success",
      expect.stringMatching(/added to the company/i),
    );
  });

  it("keeps the sentence about the email where mail works", () => {
    renderPage();
    expect(document.body.textContent).toMatch(/They.ll receive an email invitation and join the company/);
  });

  it("does not claim mail was sent when emailQueued is false", async () => {
    mockApiPost.mockResolvedValue({ pending: true, emailQueued: false, inviteUrl: "https://example.test/invite/x" });
    renderPage();

    const input = screen.getByPlaceholderText("name@company.com");
    fireEvent.change(input, { target: { value: "new@acme.com" } });
    fireEvent.click(screen.getByRole("button", { name: /^Invite$/i }));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        "success",
        expect.stringMatching(/no email was sent/i),
      );
    });
    expect(mockToast).not.toHaveBeenCalledWith(
      "success",
      expect.stringMatching(/invitation sent to/i),
    );
  });

  it("shows a mail-missing note when optional-services reports mail needs settings", async () => {
    mockApiGet.mockImplementation((path: string) => {
      if (path === "/optional-services") {
        return Promise.resolve({ mail: "SMTP_HOST and EMAIL_FROM", googleSheets: null });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    renderPage();

    await waitFor(() => {
      expect(screen.getByRole("note")).toHaveTextContent(/will not receive an invitation email/i);
      expect(screen.getByRole("note")).toHaveTextContent(/SMTP_HOST and EMAIL_FROM/);
      expect(document.body.textContent).not.toMatch(/receive an email invitation/i);
    });
  });
});
