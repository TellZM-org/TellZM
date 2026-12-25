// @vitest-environment jsdom
/** Spec 086 T065, FR-017: a person without an open project reads why, and who can help. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/ws/projects" }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: (path: string) => mocks.get(path) } };
});

import { CommandPalette } from "../../layout/CommandPalette";
import { NoProjects } from "../NoProjects";

const member = (userId: string, name: string | null, role: string, status = "active") => ({
  id: userId, userId, role, status, user: { id: userId, name, email: `${userId}@example.test`, avatarUrl: null },
});
let rights: Record<string, unknown>;
let hasOpenProjects: boolean;
let members: ReturnType<typeof member>[];

beforeEach(() => {
  localStorage.clear();
  rights = { view_projects: "own", create_projects: false };
  hasOpenProjects = false;
  members = [
    member("me", "Me", "MEMBER"),
    member("o", "Olaf", "OWNER"),
    member("a", null, "ADMIN"),
    member("gone", "Gone", "ADMIN", "suspended"),
    member("l", "Lena", "MEMBER"),
  ];
  mocks.get.mockReset().mockImplementation(async (path) => {
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/members") return members;
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: rights, teamRoles: [], hasOpenProjects };
    return [];
  });
});
afterEach(cleanup);

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("the text for a person without an open project", () => {
  it("own: added to none yet; names owners and admins, never an email address", async () => {
    const { container } = show(<NoProjects workspaceId="w1" onCreate={vi.fn()} />);
    expect(await screen.findByText("You see a project when you are added to it. Ask Olaf.")).toBeTruthy();
    expect(screen.getByText("No project is open to you yet")).toBeTruthy();
    expect(container.textContent).not.toMatch(/@|Gone|Lena/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("team: a project of the team counts too, and who may create one can do it here", async () => {
    rights = { view_projects: "team", create_projects: true };
    const onCreate = vi.fn();
    show(<NoProjects workspaceId="w1" onCreate={onCreate} />);
    await screen.findByText("You see a project when you or somebody of your team is added to it. Ask Olaf, or create your own.");
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it("none: the role shows no projects, and there is nothing to create", async () => {
    rights = { view_projects: "none", create_projects: true };
    show(<NoProjects workspaceId="w1" onCreate={vi.fn()} />);
    await screen.findByText("If you need to see projects, ask Olaf.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("workspace: there is no project at all; without a name it says who in words", async () => {
    rights = { view_projects: "workspace", create_projects: false };
    members = [member("me", "Me", "MEMBER"), member("a", null, "ADMIN")];
    show(<NoProjects workspaceId="w1" />);
    await screen.findByText("Nobody has created a project yet. Ask an admin of this workspace.");
  });

  it("shows nothing to somebody who can open a project", async () => {
    hasOpenProjects = true;
    const { container } = show(<NoProjects workspaceId="w1" />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/workspaces/w1/my-capabilities"));
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });
});

describe("the command palette", () => {
  it("says so too, and offers no task and no project to create", async () => {
    show(<CommandPalette workspaceSlug="ws" workspaceId="w1" />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await screen.findByText(/No project is open to you yet/);
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "project" } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByText("New project")).toBeNull();
    fireEvent.change(input, { target: { value: "create" } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByText("Create task")).toBeNull();
  });
});
