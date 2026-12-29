// @vitest-environment jsdom
/** Spec 088: only roles that the person may give can be chosen, with the reason, and an owner has no select. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { routeParams } from "../../../../../../src/__tests__/route-params";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "main" }) }));
vi.mock("@edition/shell", () => ({ SeatNotice: () => null, SeatConfirm: () => null, parseSeatChargeDetails: () => null, seatLimitInviteTitle: "" }));
vi.mock("@edition/company-auth", () => ({ InviteLinkShownOnce: () => null }));
vi.mock("../../../../../../src/components/optional-services/ServiceMissing", () => ({ ServiceMissing: () => null }));
vi.mock("../../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../../src/lib/api-client")>()),
  api,
}));

import MembersPage from "../page";

afterEach(cleanup);

const role = (id: string, name: string, mayGive: boolean, mayTake = mayGive) => ({ id, name, isBuiltIn: true, mayGive, mayTake });
const people = [["Olaf", "OWNER", "owner"], ["Ada", "ADMIN", "admin"], ["Mia", "MEMBER", "member"], ["Odd", "MEMBER", "owner"]] as const;

function open(roles: ReturnType<typeof role>[], capabilities: Record<string, boolean> = { invite_members: true, manage_members: true }) {
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces/w1/my-capabilities") return { capabilities };
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces") return [{ id: "w1", slug: "main", name: "Main", companyId: null }];
    if (path === "/workspaces/w1/roles") return roles;
    if (path === "/workspaces/w1/members") {
      return people.map(([name, type, roleId], i) => ({
        id: `m${i}`, userId: `u${i}`, role: type, roleId, status: "active", isActive: true, invitedAt: null, inviteExpiresAt: null, deactivatedAt: null,
        joinedAt: "2026-12-01T00:00:00Z", user: { id: `u${i}`, name, email: `${name}@example.test`, avatarUrl: null },
      }));
    }
    return [];
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MembersPage params={routeParams({ workspaceSlug: "main" })} /></QueryClientProvider>);
}
const options = (select: HTMLElement) => [...select.querySelectorAll("option")].map((o) => `${o.textContent}${o.disabled ? " (off)" : ""}`);
const locked = (name: string) => screen.getByLabelText<HTMLSelectElement>(`Role of ${name}`).disabled;

it("offers only what the role allows: nothing without rights, the invitation with the right to invite", async () => {
  const roles = [role("member", "Member", true)];
  open(roles, {});
  await screen.findByText("Mia");
  expect(screen.queryByLabelText("Role for the invitation")).toBeNull();
  expect(screen.queryByLabelText("Role of Mia")).toBeNull();
  expect(screen.queryByLabelText("Member actions for Mia")).toBeNull();
  expect(screen.getByRole("note").textContent).toContain("You can see names only.");
  cleanup();
  open(roles, { invite_members: true, view_members: true });
  expect(await screen.findByLabelText("Role for the invitation")).toBeTruthy();
  expect(screen.queryByText(/You can see names only/)).toBeNull();
  expect(screen.queryByLabelText("Member actions for Mia")).toBeNull();
});

it("somebody with few rights: stronger roles are off with the reason, in the list and in the invitation", async () => {
  open([role("owner", "Owner", false), role("admin", "Admin", false), role("member", "Member", false), role("guest", "Guest", true)]);
  expect(options(await screen.findByLabelText("Role of Mia"))).toContain("Admin (Built-in), not yours to give (off)");
  expect(locked("Ada")).toBe(true);
  expect(screen.queryByLabelText("Role of Olaf")).toBeNull();

  const invite = screen.getByLabelText("Role for the invitation");
  expect(options(invite)).toEqual(["Member, not yours to give (off)", "Admin, not yours to give (off)", "Guest"]);
  fireEvent.change(screen.getByLabelText("E-mail address to invite"), { target: { value: "new@example.test" } });
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Invite" });
  expect(button.disabled).toBe(true);
  fireEvent.change(invite, { target: { value: "GUEST" } });
  expect(button.disabled).toBe(false);
});

it("an owner takes the role Owner from somebody who has it by mistake, and gives it to nobody", async () => {
  open([role("owner", "Owner", false, true), role("admin", "Admin", true), role("member", "Member", true), role("guest", "Guest", true)]);
  await screen.findByLabelText("Role of Odd");
  expect(locked("Odd")).toBe(false);
  expect(options(screen.getByLabelText("Role of Mia")).filter((text) => text.endsWith("(off)"))).toEqual(["Owner (Built-in), not yours to give (off)"]);
});

it("an admin who gets another role is no admin any more, and the page says so", async () => {
  open([role("owner", "Owner", false, true), role("admin", "Admin", true), role("lead", "Team Leader", true), role("member", "Member", true)]);
  api.patch.mockResolvedValue({});
  fireEvent.change(await screen.findByLabelText("Role of Mia"), { target: { value: "lead" } });
  await vi.waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("status")).toBeNull();
  await vi.waitFor(() => expect(locked("Ada")).toBe(false));
  fireEvent.change(screen.getByLabelText("Role of Ada"), { target: { value: "lead" } });
  expect((await screen.findByRole("status")).textContent).toBe("Ada is no longer an admin.");
});
