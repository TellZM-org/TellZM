// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import MembersPage from "../page";
import { routeParams } from "../../../../../../src/__tests__/route-params";

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "main" }),
}));
vi.mock("@edition/shell", () => ({
  SeatNotice: () => null,
  SeatConfirm: () => null,
  parseSeatChargeDetails: () => null,
  seatLimitInviteTitle: "",
}));
vi.mock("@edition/company-auth", () => ({
  InviteLinkShownOnce: () => null,
}));
vi.mock("../../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaces: () => ({ data: [{ id: "ws1", slug: "main", companyId: "c1" }], isLoading: false }),
  useWorkspaceMembers: () => ({ data: [], isLoading: false }),
  useMe: () => ({ data: { id: "u1" } }),
  useTransferWorkspaceOwnership: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({ hasCapability: () => true }),
}));
vi.mock("../../../../../../src/hooks/useCompanies", () => ({
  useCompany: () => ({ data: { id: "c1" } }),
}));
vi.mock("../../../../../../src/components/optional-services/ServiceMissing", () => ({
  ServiceMissing: () => null,
}));

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(cleanup);

describe("Members invite row", () => {
  it('names the role picker "Role for the invitation"', () => {
    wrap(<MembersPage params={routeParams({ workspaceSlug: "main" })} />);
    expect(screen.getByRole("combobox", { name: "Role for the invitation" })).toBeTruthy();
  });
});