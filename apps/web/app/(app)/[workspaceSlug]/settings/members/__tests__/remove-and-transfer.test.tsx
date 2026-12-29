// @vitest-environment jsdom
/** Spec 086 T073: handing over a workspace can close projects to the former owner; removing somebody says what is deleted. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { routeParams } from "../../../../../../src/__tests__/route-params";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "main" }) }));
vi.mock("@edition/shell", () => ({ SeatNotice: () => null, SeatConfirm: () => null, parseSeatChargeDetails: () => null, seatLimitInviteTitle: "" }));
vi.mock("@edition/company-auth", () => ({ InviteLinkShownOnce: () => null }));
vi.mock("../../../../../../src/components/optional-services/ServiceMissing", () => ({ ServiceMissing: () => null }));
vi.mock("../../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../../src/lib/api-client")>()),
  api,
}));

import { AccessLossDialog } from "../../../../../../src/components/access/AccessLossDialog";
import { ApiError } from "../../../../../../src/lib/api-client";
import MembersPage from "../page";

beforeEach(async () => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: { invite_members: true, manage_members: true } };
    if (path === "/users/me") return { id: "u1" };
    if (path === "/workspaces") return [{ id: "w1", slug: "main", name: "Main", companyId: null }];
    if (path !== "/workspaces/w1/members") return [];
    return [["Olga", "OWNER"], ["Hugo", "MEMBER"]].map(([name, role], i) => ({
      id: `m${i + 1}`, userId: `u${i + 1}`, role, roleId: null, status: "active", isActive: true, invitedAt: null, inviteExpiresAt: null,
      deactivatedAt: null, joinedAt: "2026-12-01T00:00:00Z", user: { id: `u${i + 1}`, name, email: `${name}@example.test`, avatarUrl: null },
    }));
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MembersPage params={routeParams({ workspaceSlug: "main" })} />
      <AccessLossDialog />
    </QueryClientProvider>,
  );
  await screen.findByText("Hugo");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The menu of Hugo is the only one: nobody has a menu for themselves. */
const choose = async (label: string) => {
  const triggers = screen.getAllByRole("button", { name: /actions|menu|more/i });
  fireEvent.click(triggers[triggers.length - 1]!);
  fireEvent.click(await screen.findByText(label));
};

it("no to the overview of lost projects leaves the workspace as it is and closes the question", async () => {
  const person = { userId: "u1", name: "Olga", keeps: 1, closes: ["p1"], closesHidden: 0, assignedTasksKept: 0, assignedTasksClosed: 0 };
  api.post.mockRejectedValue(
    new ApiError("ACCESS_LOSS", "1 person would lose projects", 409, { fingerprint: "f1", people: [person], projects: [{ id: "p1", name: "Budget" }], hiddenProjects: 0 }),
  );
  await choose("Transfer ownership");
  fireEvent.click(await screen.findByRole("button", { name: "Transfer ownership" }));
  const overview = await screen.findByRole("alertdialog");
  expect(overview.textContent).toContain("Budget");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.post.mock.calls).toEqual([["/workspaces/w1/transfer-ownership", { userId: "u2" }]]);
});

it("removing says that projects, teams and permissions go too, and a no removes nobody", async () => {
  const confirm = vi.fn((_text: string) => false);
  vi.stubGlobal("confirm", confirm);
  await choose("Remove from workspace");
  expect(confirm.mock.calls[0]![0]).toMatch(/Hugo from Main\?.*projects and teams.*permissions.*do not get these back/);
  expect(api.delete).not.toHaveBeenCalled();
});
