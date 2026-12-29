// @vitest-environment jsdom
/** Spec 088: whoever is removed from a company loses its workspaces too, and the list is shown before anything happens. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), delete: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useParams: () => ({ companySlug: "acme" }) }));
vi.mock("@edition/product", () => ({ product: { severalCompanies: true, plans: false, offersSource: true } }));
vi.mock("@edition/shell", () => ({ SeatNotice: () => null, SeatConfirm: () => null, parseSeatChargeDetails: () => null, seatLimitInviteTitle: "" }));
vi.mock("@edition/company-auth", () => ({ CompanyMemberSignInActions: () => null, InviteLinkShownOnce: () => null }));
vi.mock("../../../../../../../src/hooks/useOptionalServices", () => ({ useOptionalServices: () => ({ data: { mail: null } }) }));
vi.mock("../../../../../../../src/hooks/useCompanyBySlug", () => ({
  useCompanyBySlug: () => ({ data: { id: "c1", name: "Acme", slug: "acme", callerRole: "OWNER" } }),
}));
vi.mock("../../../../../../../src/components/ui/Toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("../../../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../../../src/lib/api-client")>()),
  api,
}));

import { ApiError } from "../../../../../../../src/lib/api-client";
import CompanyMembersPage from "../page";

const DORA = {
  id: "m1", companyId: "c1", userId: "u1", role: "MEMBER", isActive: true, pending: false, joinedAt: "2026-12-01T00:00:00Z", inviteExpiresAt: null,
  user: { id: "u1", name: "Dora", email: "dora@example.test" },
};
const list = (fingerprint: string, names: string[]) =>
  new ApiError("LEAVES_WORKSPACES", "Leaving", 409, { fingerprint, workspaces: names.map((name) => ({ id: name, name })) });

async function removeDora(): Promise<void> {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CompanyMembersPage /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Remove dora@example.test" }));
}
beforeEach(() => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  api.get.mockResolvedValue([DORA]);
  api.delete.mockReset();
  toast.mockReset();
});
afterEach(cleanup);

it("sends the confirmation of exactly the list that was shown, and asks again when it changed", async () => {
  api.delete.mockRejectedValueOnce(list("f1", ["Design"])).mockRejectedValueOnce(list("f2", ["Design", "Sales"])).mockResolvedValueOnce({ ok: true });
  await removeDora();
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("Design");
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(await screen.findByText("Sales")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(api.delete.mock.calls.map(([path]) => path)).toEqual([
    "/companies/c1/members/u1", "/companies/c1/members/u1?confirmWorkspaces=f1", "/companies/c1/members/u1?confirmWorkspaces=f2",
  ]);
  expect(toast).not.toHaveBeenCalled();
});

it("does nothing more when the person says no", async () => {
  api.delete.mockRejectedValueOnce(list("f1", ["Design"]));
  await removeDora();
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(toast).not.toHaveBeenCalled();
});
