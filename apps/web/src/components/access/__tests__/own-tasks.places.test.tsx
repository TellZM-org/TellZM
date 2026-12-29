// @vitest-environment jsdom
/** Spec 088: the smaller places that change tasks and projects, for a member whose role reaches only their own. */
import { Suspense, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refusalText, type CapabilityValue } from "@axon/shared-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  delete: vi.fn<(path: string) => Promise<unknown>>(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/ws",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ workspaceSlug: "ws", projectId: "p1", spaceId: "sp1" }),
}));
vi.mock("../../../lib/hidden-features", () => ({ isFeatureHidden: () => false }));
vi.mock("../../buckets/BucketPicker", () => ({ BucketPicker: () => null }));
vi.mock("../../projects/ProjectDocumentEditor", () => ({ ProjectDocumentEditor: () => <p>document editor</p> }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: mocks.get, patch: mocks.patch, post: mocks.post, delete: mocks.delete } };
});

import ProjectDocumentPage from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/document/page";
import ProjectHomePage from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/page";
import ProjectSettingsPage from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/settings/page";
import RecurringPage from "../../../../app/(app)/[workspaceSlug]/settings/recurring/page";
import SpaceProjectsPage from "../../../../app/(app)/[workspaceSlug]/spaces/[spaceId]/projects/page";
import { routeParams } from "../../../__tests__/route-params";
import { rightsAnswer } from "../../../__tests__/work-rights";
import { ApiError } from "../../../lib/api-client";
import { CombinedTableView } from "../../all-work/CombinedTableView";
import { DashboardGridView } from "../../dashboard/DashboardGridView";
import { DashboardPage } from "../../dashboard/DashboardPage";
import { DeletedItemsList } from "../../deleted/DeletedItemsList";
import { EmbedEditMode } from "../../pages/embed/EmbedEditMode";
import { EmbedProjectView } from "../../pages/embed/EmbedProjectView";
import { TeamCollabHub } from "../../teams/TeamCollabHub";
import { ToastProvider } from "../../ui/Toast";
import { ProjectGate } from "../ProjectUnavailable";

const OWN = "Your role allows editing only your own tasks.";
const NO_PROJECT = refusalText("edit_projects", "none");
const today = new Date().toISOString();
const row = (id: string, title: string, creatorId: string, more = {}) => ({
  kind: "task", id, title, status: "todo", priority: "LOW", creatorId, assigneeId: null, assigneeName: null, assigneeAvatarUrl: null,
  parentTaskId: null, dueDate: today, projectId: "p1", projectName: "Launch", sectionId: null, subSectionId: null, customValues: {}, updatedAt: today, ...more,
});
const ROWS = [row("mine", "My task", "me"), row("theirs", "Lena's task", "lena")];
const TREE = {
  projects: [{ kind: "project", id: "p1", name: "Launch", slug: "launch", color: null, isProcessTemplate: false, teamId: null, totalTasks: 2, completedTasks: 0, sections: [], rootTasks: ROWS }],
  customFields: [],
};
const DASHBOARD = {
  tasks: { overdue: [], dueToday: [], upcoming: [], counts: { overdue: 0, dueToday: 0, upcoming: 0 } },
  insights: { tasksCompletedThisWeek: 0, tasksCompletedLastWeek: 0, tasksCreatedThisWeek: 0, activeRoutinesCount: 0, routineCompletionRate: 0 },
  routines: [], projectInsights: [], atRiskProcesses: [],
};
const PROJECT = {
  id: "p1", slug: "launch", name: "Launch", description: "What we launch", workspaceId: "w1", status: "ACTIVE", color: "#7C6FF7", defaultView: "BOARD",
  startDate: null, endDate: today, forecastDueDate: null, assignedToCompanyId: null, managesMembersAsAdmin: false,
};

let rights: Record<string, CapabilityValue>;
let more: Record<string, unknown>;
let answers: Record<string, unknown>;

beforeEach(() => {
  rights = { edit_tasks: "own" };
  more = {};
  answers = {};
  Object.values(mocks).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  mocks.get.mockImplementation(async (path) => {
    const known = Object.entries(answers).find(([start]) => path.startsWith(start));
    if (known) return known[1];
    if (path === "/users/me") return { id: "me", name: "Me", email: "me@example.test" };
    if (path === "/workspaces") return [{ id: "w1", slug: "ws", name: "Work", companyId: "c1" }];
    if (path === "/workspaces/w1/my-capabilities") return rightsAnswer(rights, more);
    if (path === "/workspaces/w1/members") return [{ id: "m1", userId: "me", role: "MEMBER", user: { id: "me", name: "Me", email: "me@example.test", avatarUrl: null } }];
    if (path.startsWith("/workspaces/w1/all-work")) return TREE;
    if (path === "/projects/p1/document") return { sections: [{ key: "goal", title: "Goal", content: "To launch well" }] };
    if (path === "/projects/p1") return PROJECT;
    return [];
  });
});
afterEach(cleanup);

async function show(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    render(<QueryClientProvider client={client}><ToastProvider><Suspense>{ui}</Suspense></ToastProvider></QueryClientProvider>);
  });
  await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/workspaces/w1/my-capabilities"));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
}
const rowOf = (text: string) => screen.getByText(text).closest("tr")!;

describe("tasks", () => {
  it("the table of all work opens a field of an own task only, and says why something was refused", async () => {
    mocks.patch.mockRejectedValue(new ApiError("FORBIDDEN", OWN, 403));
    await show(<CombinedTableView workspaceSlug="ws" tree={TREE as never} isLoading={false} />);
    fireEvent.click(within(rowOf("Lena's task")).getByText("todo"));
    fireEvent.click(within(rowOf("Lena's task")).getByText("LOW"));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(within(rowOf("Lena's task")).getAllByTitle(OWN)).toHaveLength(2);

    fireEvent.click(within(rowOf("My task")).getByText("todo"));
    const field = screen.getByRole("combobox");
    fireEvent.change(field, { target: { value: "done" } });
    fireEvent.blur(field);
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledWith("/tasks/mine", { status: "done" }));
    expect((await screen.findAllByText(OWN)).some((text) => !text.closest("table"))).toBe(true);
  });

  it("the grid marks own tasks and private entries as done, and no others", async () => {
    answers["/base-tables/gtd1/records"] = { items: [{ id: "g1", values: { t: "Private entry" } }] };
    answers["/base-tables/gtd1"] = { fields: [{ id: "t", name: "Title" }, { id: "s", name: "Status" }] };
    answers["/my-gtd"] = { tableId: "gtd1" };
    rights = { edit_tasks: "none" };
    await show(<DashboardGridView workspaceId="w1" workspaceSlug="ws" />);
    // At first only what is assigned to me stands there.
    fireEvent.click(screen.getByRole("button", { name: /Me \(Me\)|^Me/ }));
    fireEvent.click(await screen.findByText("All Users"));
    const button = (title: string) => within(screen.getByText(title).parentElement!).getByRole<HTMLButtonElement>("button");
    await screen.findByText("Lena's task");
    expect(button("Lena's task").disabled).toBe(true);
    expect(button("Lena's task").title).toBe(refusalText("edit_tasks", "none"));
    expect(button("Private entry").disabled).toBe(false);
  });

  it("a project on a page: an own task can be changed, others are values; adding needs its own right", async () => {
    rights = { edit_tasks: "own", create_tasks: false };
    const embed = <EmbedEditMode sourceType="project" setting="editable">{(mode) => <EmbedProjectView records={ROWS} editMode={mode} sourceId="p1" />}</EmbedEditMode>;
    await show(embed);
    await waitFor(() => expect(screen.getAllByTitle(/click to cycle/)).toHaveLength(1));
    fireEvent.click(screen.getByText("Lena's task"));
    expect(screen.queryByDisplayValue("Lena's task")).toBeNull();
    fireEvent.click(screen.getByText("My task"));
    expect(screen.getByDisplayValue("My task")).toBeTruthy();
    expect(screen.queryByText("Add task")).toBeNull();
    cleanup();

    rights = {};
    mocks.patch.mockRejectedValue(new ApiError("FORBIDDEN", "Not today", 403));
    await show(embed);
    expect(await screen.findByText("Add task")).toBeTruthy();
    fireEvent.click(screen.getAllByTitle(/click to cycle/)[1]!);
    expect(await screen.findByText("Not today")).toBeTruthy();
  });

  it("the rules for repeated tasks are paused and deleted by who may change the task", async () => {
    const rule = (id: string, title: string, creatorId: string) => ({
      id, frequency: "DAILY", interval: 1, nextRunAt: "2099-01-01T00:00:00.000Z", occurrenceCount: 0, maxOccurrences: null,
      tasks: [{ id: `t-${id}`, title, projectId: "p1", status: "todo", creatorId, assigneeId: null, parentTaskId: null }],
    });
    answers["/workspaces/w1/recurring"] = [rule("r1", "My task", "me"), rule("r2", "Lena's task", "lena")];
    await show(<RecurringPage params={routeParams({ workspaceSlug: "ws" })} />);
    await waitFor(() => expect(within(rowOf("Lena's task")).queryAllByRole("button")).toHaveLength(0));
    expect(within(rowOf("My task")).getAllByRole("button")).toHaveLength(2);
  });
});

describe("new tasks on the start page", () => {
  const workspace = (id: string, mayCreateTasks: boolean) => ({
    id, name: `Workspace ${id}`, slug: id, plan: "FREE", projectCount: 1, memberCount: 1, mayCreateTasks, projects: [{ id: `p-${id}`, slug: "x", name: `Project ${id}`, color: null }],
  });

  it("are offered in the workspaces where the role allows them", async () => {
    answers["/dashboard"] = { ...DASHBOARD, workspaces: [workspace("w1", false), workspace("w2", true)] };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><ToastProvider><DashboardPage /></ToastProvider></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /New Task/i }));
    const options = [...screen.getByLabelText<HTMLSelectElement>("Workspace").options].map((option) => option.text);
    expect(options).toEqual(["Workspace w2"]);
  });

  it("are not offered where no workspace allows them", async () => {
    answers["/dashboard"] = { ...DASHBOARD, workspaces: [workspace("w1", false)] };
    rights = { create_tasks: false, create_projects: true, view_projects: "workspace" };
    await show(<DashboardPage workspaceId="w1" workspaceSlug="ws" />);
    expect(await screen.findByRole("button", { name: /New Project/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /New Task/i })).toBeNull();
  });
});

describe("a project", () => {
  const settings = <ProjectGate projectId="p1"><ProjectSettingsPage params={routeParams({ workspaceSlug: "ws", projectId: "p1" })} /></ProjectGate>;
  const start = <ProjectGate projectId="p1"><ProjectHomePage params={routeParams({ workspaceSlug: "ws", projectId: "p1" })} /></ProjectGate>;
  const documentPage = <ProjectGate projectId="p1"><ProjectDocumentPage params={routeParams({ workspaceSlug: "ws", projectId: "p1" })} /></ProjectGate>;

  it("without a right for it there are no settings, and nothing leads to them", async () => {
    rights = { edit_projects: "none", delete_projects: "none" };
    await show(settings);
    expect(await screen.findByText(NO_PROJECT)).toBeTruthy();
    expect(screen.queryByText("General")).toBeNull();
    cleanup();

    await show(start);
    const deadline = await screen.findByText(/^Deadline/);
    expect(deadline.closest("a")).toBeNull();
    expect(screen.queryByText("Settings")).toBeNull();
    // The start page asks nothing more than before to know it.
    expect(mocks.get.mock.calls.filter(([path]) => path === "/projects/p1/members")).toHaveLength(0);
    cleanup();

    await show(documentPage);
    expect(await screen.findByText("To launch well")).toBeTruthy();
    expect(screen.queryByText("Edit document")).toBeNull();
  });

  it("who only manages its members reads the rest", async () => {
    rights = { edit_projects: "none", delete_projects: "none" };
    answers["/projects/p1/members"] = [{ id: "pm1", userId: "me", role: "ADMIN", user: { id: "me", name: "Me", email: "me@example.test", avatarUrl: null } }];
    answers["/projects/p1/people"] = [];
    answers["/projects/p1/document"] = { sections: [{ key: "goal", title: "Goal", content: "To launch well" }] };
    answers["/projects/p1/calendars"] = [];
    answers["/projects/p1"] = { ...PROJECT, managesMembersAsAdmin: true };
    await show(settings);
    expect(await screen.findByRole("button", { name: /add member/i })).toBeTruthy();
    expect(screen.getByDisplayValue<HTMLInputElement>("Launch").readOnly).toBe(true);
    expect(screen.getByText("What we launch")).toBeTruthy();
    expect(screen.getByText("To launch well")).toBeTruthy();
    expect(screen.getAllByText(NO_PROJECT).length).toBeGreaterThan(0);
    expect(screen.queryByText("document editor")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull();
    expect(screen.queryByText("Danger Zone")).toBeNull();
  });

  it("an own project can be changed, and a refusal puts the stored name back", async () => {
    rights = { edit_projects: "own", delete_projects: "own" };
    more = { myProjectIds: ["p1"] };
    mocks.patch.mockRejectedValue(new ApiError("FORBIDDEN", NO_PROJECT, 403));
    await show(settings);
    const name = await screen.findByDisplayValue<HTMLInputElement>("Launch");
    expect(name.readOnly).toBe(false);
    expect(screen.getByText("Danger Zone")).toBeTruthy();
    fireEvent.change(name, { target: { value: "Another name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(await screen.findByText(NO_PROJECT)).toBeTruthy();
    expect(screen.getByDisplayValue("Launch")).toBeTruthy();
  });

  it("projects of a space: linking and unlinking needs the right for the project, a new one the right to make projects", async () => {
    rights = { edit_projects: "own", create_projects: false, view_projects: "workspace" };
    more = { myProjectIds: ["p1", "p2"] };
    answers["/spaces/sp1/projects"] = [{ id: "p1", slug: "a", name: "Mine linked" }, { id: "p3", slug: "c", name: "Theirs linked" }];
    answers["/spaces/sp1"] = { id: "sp1", workspaceId: "w1", name: "Space", viewerAccess: { canContribute: true, canManage: true } };
    answers["/workspaces/w1/projects"] = [
      { id: "p1", name: "Mine linked" }, { id: "p2", name: "Mine free" }, { id: "p3", name: "Theirs linked" }, { id: "p4", name: "Theirs free" },
    ];
    await show(<SpaceProjectsPage />);
    await screen.findByText("Theirs linked");
    await waitFor(() => expect(screen.getAllByTitle(/^Unlink from this space/)).toHaveLength(1));
    expect(screen.queryByText("New project")).toBeNull();
    fireEvent.click(screen.getByText("Link existing"));
    expect(await screen.findByText("Mine free")).toBeTruthy();
    expect(screen.queryByText("Theirs free")).toBeNull();
  });
});

it("what the server says cannot be restored or unpinned has no button", () => {
  const client = new QueryClient();
  const item = (id: string, mayRestore: boolean) => ({
    id, entityType: "task", title: id, workspaceId: "w1", workspaceName: "Work", deletedAt: today, daysUntilPurge: 30, mayRestore,
  });
  const board = (mayPin: boolean) => ({
    members: [], blockers: [], mayPin, pinnedTasks: [{ id: "x", taskId: "t", title: "Pinned", projectName: "Launch", status: "todo", priority: "LOW" }],
  });
  render(
    <QueryClientProvider client={client}><ToastProvider>
      <DeletedItemsList items={[item("yes", true), item("no", false)]} total={2} isLoading={false} typeFilter="" searchQuery="" onTypeFilterChange={vi.fn()} onSearchChange={vi.fn()} />
      <TeamCollabHub dashboard={board(false) as never} teamId="t1" />
    </ToastProvider></QueryClientProvider>,
  );
  expect(within(rowOf("yes")).getByRole("button", { name: "Restore" })).toBeTruthy();
  expect(within(rowOf("no")).queryByRole("button")).toBeNull();
  expect(screen.queryByTitle("Unpin task")).toBeNull();
  cleanup();
  render(<QueryClientProvider client={client}><TeamCollabHub dashboard={board(true) as never} teamId="t1" /></QueryClientProvider>);
  expect(screen.getByTitle("Unpin task")).toBeTruthy();
});
