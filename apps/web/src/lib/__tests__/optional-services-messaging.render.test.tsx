// @vitest-environment jsdom
import type { ReactElement } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ServiceMissing } from "../../components/optional-services/ServiceMissing";

const mockApiGet = vi.fn();
const mockApiPost = vi.fn();

vi.mock("../api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: unknown[]) => mockApiGet(...args),
      post: (...args: unknown[]) => mockApiPost(...args),
    },
  };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "demo-ws" }),
}));

vi.mock("../../hooks/useWorkspace", () => ({
  useWorkspaces: () => ({
    data: [{ id: "ws_1", slug: "demo-ws", companyId: "co_1" }],
    isLoading: false,
  }),
  useWorkspaceMembers: () => ({ data: [], isLoading: false }),
  useMe: () => ({ data: { id: "u1" } }),
  useTransferWorkspaceOwnership: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("../../hooks/useRoles", () => ({
  useRoles: () => ({ data: [] }),
  useAssignMemberRole: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("../../hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({ hasCapability: () => true }),
}));

vi.mock("../../hooks/useCompanies", () => ({
  useCompany: () => ({ data: { id: "co_1" } }),
}));

vi.mock("@edition/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@edition/shell")>()),
  SeatNotice: () => null,
  SeatConfirm: () => null,
}));

vi.mock("@edition/company-auth", () => ({
  InviteLinkShownOnce: () => null,
}));

vi.mock("../../components/members/EditMemberProfileDialog", () => ({
  EditMemberProfileDialog: () => null,
}));
vi.mock("../../components/members/TransferOwnershipConfirmDialog", () => ({
  TransferOwnershipConfirmDialog: () => null,
}));
vi.mock("../../components/roles/RoleAssigner", () => ({
  default: () => null,
}));

import WorkspaceMembersPage from "../../../app/(app)/[workspaceSlug]/settings/members/page";
import CommunicationChannelsAdminPage from "../../../app/(admin)/admin/communication-channels/page";
import { routeParams } from "../../__tests__/route-params";

function renderWithQuery(ui: ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("optional service messaging", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
    mockApiPost.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows a mail note on workspace invite when mail is not configured", async () => {
    mockApiGet.mockImplementation((path: string) => {
      if (path === "/optional-services") {
        return Promise.resolve({ mail: "SMTP_HOST", googleSheets: null });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });

    renderWithQuery(<WorkspaceMembersPage params={routeParams({ workspaceSlug: "demo-ws" })} />);

    await waitFor(() => {
      expect(screen.getByRole("note")).toHaveTextContent(/will not receive an invitation email/i);
      expect(screen.getByRole("note")).toHaveTextContent(/SMTP_HOST/);
    });
  });

  it("workspace invite success does not claim mail was sent when emailQueued is false", async () => {
    mockApiGet.mockResolvedValue({ mail: null, googleSheets: null });
    mockApiPost.mockResolvedValue({ emailQueued: false, inviteUrl: "https://example.test/invite/x" });

    renderWithQuery(<WorkspaceMembersPage params={routeParams({ workspaceSlug: "demo-ws" })} />);

    const input = await screen.findByPlaceholderText("email@example.com");
    fireEvent.change(input, { target: { value: "peer@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /invite/i }));

    await waitFor(() => {
      expect(screen.getByText(/no email was sent.*copy the invitation link/i)).toBeTruthy();
    });
    expect(screen.queryByText(/member invited successfully/i)).toBeNull();
  });

  it("says to resend later, not to copy a link, when the answer brings no link", async () => {
    mockApiGet.mockResolvedValue({ mail: null, googleSheets: null });
    mockApiPost.mockResolvedValue({ emailQueued: false });
    renderWithQuery(<WorkspaceMembersPage params={routeParams({ workspaceSlug: "demo-ws" })} />);
    fireEvent.change(await screen.findByPlaceholderText("email@example.com"), { target: { value: "peer@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /invite/i }));
    expect(await screen.findByText(/no email could be sent\. resend/i)).toBeTruthy();
    expect(screen.queryByText(/copy the link/i)).toBeNull();
  });

  it("workspace invite keeps the success copy when emailQueued is true or omitted", async () => {
    mockApiGet.mockResolvedValue({ mail: null, googleSheets: null });
    mockApiPost.mockResolvedValueOnce({ emailQueued: true });
    renderWithQuery(<WorkspaceMembersPage params={routeParams({ workspaceSlug: "demo-ws" })} />);
    let input = await screen.findByPlaceholderText("email@example.com");
    fireEvent.change(input, { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /invite/i }));
    await waitFor(() => {
      expect(screen.getByText(/member invited successfully/i)).toBeTruthy();
    });

    cleanup();
    mockApiPost.mockReset();
    mockApiPost.mockResolvedValueOnce({});
    renderWithQuery(<WorkspaceMembersPage params={routeParams({ workspaceSlug: "demo-ws" })} />);
    input = await screen.findByPlaceholderText("email@example.com");
    fireEvent.change(input, { target: { value: "b@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /invite/i }));
    await waitFor(() => {
      expect(screen.getByText(/member invited successfully/i)).toBeTruthy();
    });
  });

  it("renders nothing when optional-services cannot be loaded", async () => {
    mockApiGet.mockRejectedValue(new Error("network"));
    renderWithQuery(
      <ServiceMissing service="mail">They will not receive mail.</ServiceMissing>,
    );
    await waitFor(() => {
      expect(screen.queryByRole("note")).toBeNull();
    });
  });

  it("shows ServiceMissing for googleSheets needs from optional-services", async () => {
    mockApiGet.mockResolvedValue({
      mail: null,
      googleSheets: "GOOGLE_SHEETS_ENABLED=true",
    });
    renderWithQuery(
      <ServiceMissing service="googleSheets">
        Google Sheets sync will not run.
      </ServiceMissing>,
    );
    await waitFor(() => {
      expect(screen.getByRole("note")).toHaveTextContent(/GOOGLE_SHEETS_ENABLED=true/);
    });
  });

  it("communication channels page shows mail note and empty email channel fields", async () => {
    mockApiGet.mockImplementation((path: string) => {
      if (path === "/optional-services") {
        return Promise.resolve({ mail: "RESEND_API_KEY", googleSheets: null });
      }
      if (path === "/admin/communication-channels") {
        return Promise.resolve([
          {
            id: "1",
            key: "email",
            name: "Email",
            description: "Outbound email",
            isEnabled: true,
            config: {},
          },
        ]);
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });

    renderWithQuery(<CommunicationChannelsAdminPage />);

    await waitFor(() => {
      expect(screen.getByText(/Communication channels/i)).toBeTruthy();
    });
    expect(screen.getByText(/no settings/i)).toBeTruthy();
    expect(await screen.findAllByRole("note")).toHaveLength(1);
    expect(document.body.textContent).toMatch(/RESEND_API_KEY/);
  });
});
