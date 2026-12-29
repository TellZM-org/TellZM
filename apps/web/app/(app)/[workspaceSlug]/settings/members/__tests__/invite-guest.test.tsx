// @vitest-environment jsdom
/** Spec 086 T064, FR-016: whoever invites a guest chooses the projects that the guest will see. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeParams } from "../../../../../../src/__tests__/route-params";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "main" }) }));
vi.mock("@edition/shell", async () => {
  const { useEffect } = await import("react");
  return {
    // A company without a free seat.
    SeatNotice: ({ onOverCapChange }: { onOverCapChange: (over: boolean) => void }) => {
      useEffect(() => onOverCapChange(true), [onOverCapChange]);
      return <p>No seat is free</p>;
    },
    SeatConfirm: () => null,
    parseSeatChargeDetails: () => null,
    seatLimitInviteTitle: "No seat is free",
  };
});
vi.mock("@edition/company-auth", () => ({ InviteLinkShownOnce: () => null }));
vi.mock("../../../../../../src/components/optional-services/ServiceMissing", () => ({ ServiceMissing: () => null }));
vi.mock("../../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../../src/lib/api-client")>()),
  api,
}));

import MembersPage from "../page";

const invited = (id: string, over: Record<string, unknown>) => ({
  id, userId: id, role: "GUEST", roleId: null, status: "pending", isActive: false, invitedAt: null, inviteExpiresAt: null,
  deactivatedAt: null, joinedAt: "2026-12-01T00:00:00Z", user: { id, name: null, email: `${id}@example.test`, avatarUrl: null }, ...over,
});
const project = (id: string, name: string, canManageMembers: boolean) => ({ id, name, canManageMembers });

beforeEach(() => {
  api.post.mockReset().mockResolvedValue({ emailSent: true });
  api.get.mockReset().mockImplementation(async (path: string) => {
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: { invite_members: true, manage_members: true } };
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces") return [{ id: "w1", slug: "main", name: "Main", companyId: null }];
    if (path === "/workspaces/w1/projects") return [project("a", "Website", true), project("b", "Shop", true), project("c", "Budget", false)];
    if (path === "/workspaces/w1/members") {
      return [
        invited("g1", { inviteProjects: [{ id: "a", name: "Website" }], inviteProjectsClosed: 2 }),
        invited("g2", { inviteProjects: [], inviteProjectsClosed: 0, status: "expired" }),
        invited("m1", { role: "MEMBER" }),
      ];
    }
    return [];
  });
});
afterEach(cleanup);

async function open(role?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MembersPage params={routeParams({ workspaceSlug: "main" })} /></QueryClientProvider>);
  fireEvent.change(await screen.findByLabelText("E-mail address to invite"), { target: { value: "client@example.test" } });
  if (role) fireEvent.change(screen.getByLabelText("Role for the invitation"), { target: { value: role } });
}
const send = () => fireEvent.click(screen.getByRole("button", { name: "Invite" }));
const sent = () => api.post.mock.calls.map(([path, body]) => [path, body]);

describe("inviting a guest", () => {
  it("offers the projects whose members the person may manage, and sends the chosen ones; no seat is needed", async () => {
    await open("GUEST");
    fireEvent.click(await screen.findByLabelText("Website"));
    fireEvent.click(screen.getByLabelText("Shop"));
    fireEvent.click(screen.getByLabelText("Website"));
    expect(screen.queryByLabelText("Budget")).toBeNull();
    expect(screen.queryByText("No seat is free")).toBeNull();
    expect(screen.getByText(/^1 project chosen/)).toBeTruthy();
    send();
    await waitFor(() => expect(sent()).toEqual([["/workspaces/w1/invite", { email: "client@example.test", role: "GUEST", projectIds: ["b"] }]]));
    // The next invitation starts anew.
    await waitFor(() => expect(screen.queryByLabelText("Shop")).toBeNull());
  });

  it("says what it means when no project is chosen, and sends it all the same", async () => {
    await open("GUEST");
    await screen.findByLabelText("Website");
    expect(screen.getByText("No project is chosen. The guest will see no project until somebody adds them to one.")).toBeTruthy();
    send();
    await waitFor(() => expect(sent()).toEqual([["/workspaces/w1/invite", { email: "client@example.test", role: "GUEST", projectIds: [] }]]));
  });

  it("asks a member for a seat and sends no projects", async () => {
    await open();
    await screen.findByText("No seat is free");
    expect(screen.queryByText("Projects the guest will see")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Invite" }).disabled).toBe(true);
  });
});

it("lists the projects of open invitations of guests", async () => {
  await open();
  expect(await screen.findByText("Projects: Website, 2 you cannot open")).toBeTruthy();
  expect(screen.getAllByText("No project chosen")).toHaveLength(1);
});
