// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

  it("says below Submit Forms what guests may fill in", () => {
    render(<RoleEditor workspaceId="ws1" workspaceSlug="main" />);
    const note = screen.getByRole("combobox", { name: "Submit Forms scope" }).getAttribute("aria-describedby")!;
    expect(document.getElementById(note)!.textContent).toContain("only the forms that are shared with them");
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

  it("explains each choice of View Projects with the projects it opens, and what happens to assigned tasks", () => {
    render(<RoleEditor workspaceId="ws1" workspaceSlug="main" />);
    const select = screen.getByRole("combobox", { name: "View Projects scope" }) as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.text)).toEqual([
      "None: no projects",
      "Own only: projects they were added to",
      "Team: also projects of their teammates",
      "Workspace: every project",
    ]);
    const note = () => document.getElementById(select.getAttribute("aria-describedby")!)!.textContent;
    expect(note()).toContain("nobody can assign a task to them");
    fireEvent.change(select, { target: { value: "own" } });
    expect(note()).toContain("only the tasks assigned to them");
    fireEvent.change(select, { target: { value: "workspace" } });
    expect(note()).toBe("Who can see a project");
    expect(screen.getByRole("link", { name: "Who can see a project" }).getAttribute("href")).toBe("/docs/help/who-can-see-a-project");
  });
});
