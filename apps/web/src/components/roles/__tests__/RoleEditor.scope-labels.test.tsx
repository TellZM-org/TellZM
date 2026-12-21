// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import RoleEditor from "../RoleEditor";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
const loaded = vi.hoisted(() => ({ role: undefined as unknown }));
vi.mock("../../../hooks/useRoles", () => ({
  useRole: () => ({ data: loaded.role, isLoading: false }),
  useCreateRole: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateRole: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@edition/product", () => ({ product: { plans: true } }));

afterEach(() => {
  cleanup();
  loaded.role = undefined;
});

describe("RoleEditor scope selects", () => {
  it("names each scope select after its capability", () => {
    render(<RoleEditor workspaceId="ws1" workspaceSlug="main" />);
    expect(screen.getByRole("combobox", { name: "Edit Formulas scope" })).toBeTruthy();
  });

  it("offers only None and Workspace for the view rights of forms, reports, processes, routines and formulas", () => {
    render(<RoleEditor workspaceId="ws1" workspaceSlug="main" />);
    const options = (name: string) =>
      Array.from((screen.getByRole("combobox", { name }) as HTMLSelectElement).options).map((o) => o.value);
    for (const name of ["View Forms scope", "View Reports scope", "View Processes scope", "View Routines scope", "View Formulas scope"]) {
      expect(options(name), name).toEqual(["none", "workspace"]);
    }
    expect(options("Edit Forms scope")).toEqual(["none", "own", "team", "workspace"]);
    expect(options("View Projects scope")).toEqual(["none", "own", "team", "workspace"]);
  });

  it("shows a stored Team or Own of such a right as Workspace, which is what it does", () => {
    loaded.role = { id: "r1", name: "Member", description: "", isBuiltIn: true, capabilities: { view_forms: "team", view_reports: "own", edit_forms: "own" } };
    render(<RoleEditor workspaceId="ws1" workspaceSlug="main" roleId="r1" />);
    expect((screen.getByRole("combobox", { name: "View Forms scope" }) as HTMLSelectElement).value).toBe("workspace");
    expect((screen.getByRole("combobox", { name: "View Reports scope" }) as HTMLSelectElement).value).toBe("workspace");
    expect((screen.getByRole("combobox", { name: "Edit Forms scope" }) as HTMLSelectElement).value).toBe("own");
  });
});
