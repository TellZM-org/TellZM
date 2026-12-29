// @vitest-environment jsdom
/**
 * Spec 078 T221(b) — Project Settings member management controls must be
 * hidden for users who cannot manage this project's members (matching the
 * server rule in canManageProjectMembers: workspace OWNER/ADMIN, holder of
 * `manage_members`, or project OWNER/ADMIN; never a workspace GUEST).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
const apiDelete = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/ws-slug/projects/proj-1/settings",
}));

vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (...args: Parameters<typeof actual.api.get>) => apiGet(...args),
      post: (...args: Parameters<typeof actual.api.post>) => apiPost(...args),
      patch: (...args: Parameters<typeof actual.api.patch>) => apiPatch(...args),
      delete: (...args: Parameters<typeof actual.api.delete>) => apiDelete(...args),
    },
  };
});

// Stub unrelated heavy sub-components so the render test stays focused on the
// Project Settings page and its Members section.
vi.mock("../../components/teams/TeamPicker", () => ({ TeamPicker: () => null }));
vi.mock("../../components/buckets/BucketPicker", () => ({ BucketPicker: () => null }));
vi.mock("../../components/base/CrossEntityRelations", () => ({ CrossEntityRelations: () => null }));
vi.mock("../../components/ui/MarkdownField", () => ({ MarkdownField: () => null }));
vi.mock("../../components/calendar/EntityCalendarLinker", () => ({ EntityCalendarLinker: () => null }));
vi.mock("../../components/projects/ProjectDocumentEditor", () => ({ ProjectDocumentEditor: () => null }));
vi.mock("../../components/assignments/AssignedToCard", () => ({ AssignedToCard: () => null }));

import ProjectSettingsPage from "../../../app/(app)/[workspaceSlug]/projects/[projectId]/settings/page";
import { routeParams } from "../../__tests__/route-params";
import { FULL_WORK } from "../../__tests__/work-rights";

type FixtureOpts = {
  meId: string;
  wsRole: "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
  projectRole: "OWNER" | "ADMIN" | "MEMBER" | "GUEST" | null;
  manageMembersCap: boolean;
};

function setupApiMock(opts: FixtureOpts) {
  const projectMembers = [
    {
      id: "pm-other",
      userId: "u-other",
      role: "OWNER",
      user: { id: "u-other", name: "Dana Owner", email: "dana@example.com", avatarUrl: null },
    },
    ...(opts.projectRole
      ? [
          {
            id: "pm-me",
            userId: opts.meId,
            role: opts.projectRole,
            user: { id: opts.meId, name: "Current User", email: "me@example.com", avatarUrl: null },
          },
        ]
      : []),
  ];

  const wsMembers = [
    {
      id: "wm-other",
      userId: "u-other",
      role: "OWNER",
      user: { id: "u-other", name: "Dana Owner", email: "dana@example.com", avatarUrl: null },
    },
    {
      id: "wm-me",
      userId: opts.meId,
      role: opts.wsRole,
      user: { id: opts.meId, name: "Current User", email: "me@example.com", avatarUrl: null },
    },
    {
      id: "wm-third",
      userId: "u-third",
      role: "MEMBER",
      user: { id: "u-third", name: "Third Person", email: "third@example.com", avatarUrl: null },
    },
  ];

  apiGet.mockImplementation(async (path: string) => {
    if (path === "/users/me") {
      return { id: opts.meId, email: "me@example.com", name: "Current User" };
    }
    if (path === "/workspaces") {
      return [{ id: "ws-1", name: "Acme", slug: "ws-slug", plan: "FREE", logoUrl: null, companyId: "co-1" }];
    }
    if (path === "/projects/proj-1") {
      return {
        id: "proj-1",
        name: "Alpha",
        slug: "alpha",
        description: null,
        color: "#7C6FF7",
        icon: null,
        status: "ACTIVE",
        defaultView: "BOARD",
        workspaceId: "ws-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        startDate: null,
        endDate: null,
        forecastDueDate: null,
        assignedToCompanyId: null,
      };
    }
    if (path === "/projects/proj-1/members") {
      return projectMembers;
    }
    if (path === "/workspaces/ws-1/members") {
      return wsMembers;
    }
    if (path === "/workspaces/ws-1/my-capabilities") {
      return {
        capabilities: { ...FULL_WORK, manage_members: opts.manageMembersCap },
        isGuest: opts.wsRole === "GUEST",
        personalRole: { id: "role-1", name: opts.wsRole },
        teamRoles: [],
      };
    }
    if (path.startsWith("/workspaces/ws-1/base-tables/system-fields")) {
      return [];
    }
    return [];
  });
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProjectSettingsPage params={routeParams({ workspaceSlug: "ws-slug", projectId: "proj-1" })} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  apiPost.mockReset();
  apiPatch.mockReset();
  apiDelete.mockReset();
});

describe("ProjectSettingsPage — member management controls (T221b)", () => {
  it("hides Add Member, role selectors, and Remove buttons for a plain member who cannot manage", async () => {
    setupApiMock({
      meId: "u-me",
      wsRole: "MEMBER",
      projectRole: "MEMBER",
      manageMembersCap: false,
    });

    renderPage();
    await waitFor(() => expect(screen.getByText("Dana Owner")).toBeTruthy());

    expect(screen.queryByRole("button", { name: /add member/i })).toBeNull();
    expect(screen.queryByTitle("Remove from project")).toBeNull();
    // Role <select> elements for project members should not be rendered (only the Default View select exists)
    const selects = screen.getAllByRole("combobox");
    expect(selects).toHaveLength(1);
  });

  it("hides member controls for a workspace GUEST even if listed as project OWNER", async () => {
    setupApiMock({
      meId: "u-me",
      wsRole: "GUEST",
      projectRole: "OWNER",
      manageMembersCap: false,
    });

    renderPage();
    await waitFor(() => expect(screen.getByText("Dana Owner")).toBeTruthy());

    expect(screen.queryByRole("button", { name: /add member/i })).toBeNull();
    expect(screen.queryByTitle("Remove from project")).toBeNull();
  });

  it("shows member controls for a plain member who is a project OWNER", async () => {
    setupApiMock({
      meId: "u-me",
      wsRole: "MEMBER",
      projectRole: "OWNER",
      manageMembersCap: false,
    });

    renderPage();
    await waitFor(() => expect(screen.getByRole("button", { name: /add member/i })).toBeTruthy());
    expect(screen.getAllByTitle("Remove from project").length).toBeGreaterThan(0);
  });

  it("shows member controls for a workspace ADMIN who is not a project member", async () => {
    setupApiMock({
      meId: "u-me",
      wsRole: "ADMIN",
      projectRole: null,
      manageMembersCap: true,
    });

    renderPage();
    await waitFor(() => expect(screen.getByRole("button", { name: /add member/i })).toBeTruthy());
    expect(screen.getAllByTitle("Remove from project").length).toBeGreaterThan(0);
  });

  it("shows member controls for a plain member holding manage_members capability", async () => {
    setupApiMock({
      meId: "u-me",
      wsRole: "MEMBER",
      projectRole: null,
      manageMembersCap: true,
    });

    renderPage();
    await waitFor(() => expect(screen.getByRole("button", { name: /add member/i })).toBeTruthy());
    expect(screen.getAllByTitle("Remove from project").length).toBeGreaterThan(0);
  });

  it.each([
    ["an admin of the project", "ADMIN", false, false],
    ["an owner of the project", "OWNER", false, true],
    ["somebody who manages members", "ADMIN", true, true],
  ] as const)("the role Owner of a project: %s", async (_who, projectRole, manageMembersCap, may) => {
    setupApiMock({ meId: "u-me", wsRole: "MEMBER", projectRole, manageMembersCap });
    renderPage();
    const owner = (await screen.findByRole("combobox", { name: "Role for Dana Owner" })) as HTMLSelectElement;
    await waitFor(() => expect(owner.disabled).toBe(!may));
    expect((screen.getByRole("button", { name: "Remove Dana Owner from project" }) as HTMLButtonElement).disabled).toBe(!may);
    const mine = screen.getByRole("combobox", { name: "Role for Current User" });
    expect((mine.querySelector('option[value="OWNER"]') as HTMLOptionElement).disabled).toBe(!may);
  });
});
