// @vitest-environment jsdom
/** Spec 086 T073: the name of a built-in role stays, and deleting a role says which role its people get. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ role: undefined as unknown, roles: [] as unknown[], update: vi.fn(), remove: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("../../../hooks/useRoles", () => ({
  useRole: () => ({ data: hooks.role, isLoading: false }),
  useRoles: () => ({ data: hooks.roles, isLoading: false }),
  useCreateRole: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateRole: () => ({ mutate: hooks.update, isPending: false }),
  useDeleteRole: () => ({ mutate: hooks.remove, isPending: false, error: null }),
}));
vi.mock("@edition/product", () => ({ product: { plans: true } }));

import RoleEditor from "../RoleEditor";
import RolesList from "../RolesList";

const role = (over: object) => ({ id: "r1", name: "Member", description: "Works here", isBuiltIn: true, memberCount: 2, teamCount: 0, capabilities: {}, ...over });
beforeEach(() => [hooks.update, hooks.remove].forEach((fn) => fn.mockReset()));
afterEach(cleanup);

it("a built-in role shows its name as text, and saves without one", () => {
  hooks.role = role({});
  render(<RoleEditor workspaceId="w1" workspaceSlug="main" roleId="r1" />);
  expect(screen.queryByLabelText("Role name")).toBeNull();
  expect(screen.getByText("The name of a built-in role cannot be changed.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Everybody" } });
  fireEvent.click(screen.getByRole("button", { name: /save/i }));
  const { patch } = hooks.update.mock.calls[0]![0] as { patch: Record<string, unknown> };
  expect(patch).not.toHaveProperty("name");
  expect(patch["description"]).toBe("Everybody");
});

it("a role of the workspace can be renamed", () => {
  hooks.role = role({ name: "Lead", isBuiltIn: false });
  render(<RoleEditor workspaceId="w1" workspaceSlug="main" roleId="r1" />);
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "Team lead" } });
  fireEvent.click(screen.getByRole("button", { name: /save/i }));
  expect(hooks.update.mock.calls[0]![0]).toMatchObject({ roleId: "r1", patch: { name: "Team lead" } });
});

it("deleting a role says which role its people get, and says nothing for a role nobody has", () => {
  hooks.roles = [role({ id: "r2", name: "Lead", isBuiltIn: false }), role({ id: "r3", name: "Empty", isBuiltIn: false, memberCount: 0 })];
  render(<RolesList workspaceId="w1" workspaceSlug="main" />);
  fireEvent.click(screen.getByRole("button", { name: "Delete role Lead…" }));
  const confirm = screen.getByRole("button", { name: "Delete role Lead" });
  expect(document.getElementById(confirm.getAttribute("aria-describedby")!)!.textContent).toContain("get the role Member and see the projects it shows");
  fireEvent.click(confirm);
  expect(hooks.remove.mock.calls[0]![0]).toBe("r2");
  fireEvent.click(screen.getByRole("button", { name: "Delete role Empty…" }));
  expect(screen.queryByText(/get the role Member/)).toBeNull();
});
