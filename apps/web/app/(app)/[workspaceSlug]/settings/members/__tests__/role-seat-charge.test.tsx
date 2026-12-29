// @vitest-environment jsdom
/** Spec 086 T062: a guest who gets another role becomes a member, which can cost a seat. The cost is confirmed first. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { routeParams } from "../../../../../../src/__tests__/route-params";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "main" }) }));
vi.mock("@edition/shell", () => ({
  SeatNotice: () => null,
  SeatConfirm: ({ details, confirmLabel, onConfirm }: { details: { seatsAdded: number } | null; confirmLabel?: string; onConfirm: () => void }) =>
    details ? <button onClick={onConfirm}>{`${confirmLabel}: ${details.seatsAdded}`}</button> : null,
  parseSeatChargeDetails: (details: unknown) => details,
  seatLimitInviteTitle: "",
}));
vi.mock("@edition/company-auth", () => ({ InviteLinkShownOnce: () => null }));
vi.mock("../../../../../../src/components/optional-services/ServiceMissing", () => ({ ServiceMissing: () => null }));
vi.mock("../../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../../src/lib/api-client")>()),
  api,
}));

import { ApiError } from "../../../../../../src/lib/api-client";
import MembersPage from "../page";

beforeEach(() => {
  api.patch.mockReset();
  api.get.mockReset().mockImplementation(async (path: string) => {
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: { invite_members: true, manage_members: true } };
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces") return [{ id: "w1", slug: "main", name: "Main", companyId: null }];
    if (path === "/workspaces/w1/roles") return [{ id: "guest", name: "Guest", isBuiltIn: true }, { id: "member", name: "Member", isBuiltIn: true }];
    if (path === "/workspaces/w1/members") {
      return ["Gina", "Hugo"].map((name, i) => ({
        id: `m${i + 1}`, userId: `g${i + 1}`, role: "GUEST", roleId: "guest", status: "active", isActive: true, invitedAt: null, inviteExpiresAt: null,
        deactivatedAt: null, joinedAt: "2026-12-01T00:00:00Z", user: { id: `g${i + 1}`, name, email: `${name}@example.test`, avatarUrl: null },
      }));
    }
    return [];
  });
});
afterEach(cleanup);

it("asks before the seat is added, and sends the change again with the yes", async () => {
  api.patch
    .mockRejectedValueOnce(new ApiError("SEAT_CHARGE_CONFIRMATION_REQUIRED", "One seat more", 409, { seatsAdded: 1 }))
    .mockResolvedValueOnce({});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MembersPage params={routeParams({ workspaceSlug: "main" })} /></QueryClientProvider>);

  fireEvent.change(await screen.findByLabelText("Role of Gina"), { target: { value: "member" } });
  fireEvent.click(await screen.findByRole("button", { name: "Change the role and add the charge: 1" }));

  await waitFor(() => expect(screen.queryByRole("button", { name: /Change the role and add the charge/ })).toBeNull());
  const path = "/workspaces/w1/members/m1/role";
  expect(api.patch.mock.calls).toEqual([[path, { roleId: "member" }], [path, { roleId: "member", confirmSeatCharge: true }]]);
});

it("no second change starts before the first has its answer, so that its question is not lost", async () => {
  let refuse: (error: unknown) => void = () => {};
  api.patch.mockImplementationOnce(() => new Promise((_resolve, reject) => (refuse = reject)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MembersPage params={routeParams({ workspaceSlug: "main" })} /></QueryClientProvider>);

  fireEvent.change(await screen.findByLabelText("Role of Gina"), { target: { value: "member" } });
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("Role of Hugo").disabled).toBe(true));
  expect(screen.getByLabelText<HTMLSelectElement>("Role of Gina").disabled).toBe(false);
  refuse(new ApiError("SEAT_CHARGE_CONFIRMATION_REQUIRED", "One seat more", 409, { seatsAdded: 1 }));
  expect(await screen.findByRole("button", { name: "Change the role and add the charge: 1" })).toBeTruthy();
  expect(screen.getByLabelText<HTMLSelectElement>("Role of Hugo").disabled).toBe(false);
});
