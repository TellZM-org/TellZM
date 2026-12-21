// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const edition = vi.hoisted(() => ({
  severalCompanies: false,
  plans: false,
  offersSource: true,
}));

vi.mock("@edition/product", () => ({ product: edition }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ companySlug: "acme" }),
}));

vi.mock("../../../../../../../src/hooks/useCompanyBySlug", () => ({
  useCompanyBySlug: () => ({
    data: {
      id: "comp_1",
      name: "Acme Corp",
      slug: "acme",
      callerRole: "OWNER",
    },
  }),
}));

const sampleMember = {
  id: "m1",
  companyId: "comp_1",
  userId: "u1",
  role: "MEMBER" as const,
  isActive: true,
  pending: false,
  joinedAt: "2026-01-01",
  user: { name: "Dora Digger", email: "dora@example.test" },
  inviteExpiresAt: null,
};

vi.mock("../../../../../../../src/hooks/useCompanyMembers", () => ({
  memberKeys: { list: (id: string) => ["company-members", id] },
  useCompanyMembers: () => ({
    data: [sampleMember],
    isLoading: false,
  }),
  useRemoveCompanyMember: () => ({ mutate: vi.fn(), isPending: false }),
  useResendCompanyInvite: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
  useUpdateCompanyMember: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("../../../../../../../src/components/ui/Toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock("@edition/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@edition/shell")>()),
  SeatNotice: () => null,
  SeatConfirm: () => null,
}));

vi.mock("@edition/company-auth", () => ({
  CompanyMemberSignInActions: () => null,
  InviteLinkShownOnce: () => null,
}));

vi.mock("../../../../../../../src/hooks/useOptionalServices", () => ({
  useOptionalServices: () => ({ data: { mail: null, googleSheets: null } }),
}));

import { companyMemberRemoveConfirmMessage } from "../../../../../../../src/lib/company-member-remove-confirm";
import CompanyMembersPage from "../page";

afterEach(() => {
  cleanup();
});

describe("CompanyMembersPage accessibility", () => {
  it("names the invite email field and role lists", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <CompanyMembersPage />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("textbox", { name: "E-mail address" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Role" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Role of Dora Digger" })).toBeTruthy();
  });

  it("self-hosted remove copy explains installation-wide archive and sessions", () => {
    edition.severalCompanies = false;
    const msg = companyMemberRemoveConfirmMessage("Dora Digger", edition);
    expect(msg).toContain("archived");
    expect(msg).toContain("sessions");
    edition.severalCompanies = true;
    expect(companyMemberRemoveConfirmMessage("Dora Digger", edition)).toBe("Remove Dora Digger?");
  });
});