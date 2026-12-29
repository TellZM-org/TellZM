// @vitest-environment jsdom
/** Spec 086 T073, FR-015: what the server refuses for this person is not offered on the screen either. */
import type { CapabilityValue } from "@axon/shared-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeParams } from "../../../__tests__/route-params";
import { rightsAnswer } from "../../../__tests__/work-rights";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "main", projectId: "p1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/main",
  useSearchParams: () => new URLSearchParams(searchParams),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("../../buckets/BucketPicker", () => ({ BucketPicker: () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../lib/api-client")>()), api }));

import ProjectHomePage from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/page";
import TimelinePage from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/timeline/page";
import WorkPage from "../../../../app/(app)/[workspaceSlug]/work/page";
import TasksPage from "../../../../app/(app)/tasks/page";
import { useMyCapabilities } from "../../../hooks/useCapabilities";
import { useCreateProject } from "../../../hooks/useProjects";
import { ApiError } from "../../../lib/api-client";
import { EmbedEditMode } from "../../pages/embed/EmbedEditMode";
import TeamList from "../../teams/TeamList";
import { ToastProvider } from "../../ui/Toast";
import { ProjectGate } from "../ProjectUnavailable";

let searchParams = "";
const today = new Date().toISOString();
let role: "GUEST" | "MEMBER";
let capabilities: Record<string, CapabilityValue>;
const listed = (id: string, workspaceId: string) => ({
  id, title: `Task ${id}`, status: "todo", priority: "NONE", dueDate: today, projectId: "p1", projectName: "Launch", projectColor: null,
  workspaceId, workspaceName: workspaceId, workspaceSlug: workspaceId,
});

beforeEach(() => {
  role = "GUEST";
  capabilities = {};
  searchParams = "";
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces") return [{ id: "w1", slug: "main", name: "Main" }];
    if (path === "/workspaces/w1/my-capabilities") return rightsAnswer(capabilities, { isGuest: role === "GUEST" });
    if (path === "/workspaces/w2/my-capabilities") return rightsAnswer();
    if (path === "/workspaces/w1/teams") return [{ id: "t1", name: "Sales", color: null, members: [], _count: { members: 0 } }];
    if (path === "/projects/p1") return { id: "p1", name: "Launch", workspaceId: "w1", endDate: today, forecastDueDate: null, status: "ACTIVE" };
    if (path.startsWith("/projects/p1/tasks")) return [{ id: "a", title: "Plan the launch event", sectionId: null, startDate: today, dueDate: today, priority: "NONE", status: "todo" }];
    if (path.startsWith("/dashboard") || path.startsWith("/tasks")) return [listed("one", "w1"), listed("two", "w2")];
    return [];
  });
});
afterEach(cleanup);

function EditMode({ sourceType, setting }: { sourceType: string; setting: string | undefined }) {
  return <EmbedEditMode sourceType={sourceType} setting={setting}>{(mode) => <p>{`mode ${mode}`}</p>}</EmbedEditMode>;
}

async function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { render(<QueryClientProvider client={client}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>); });
}

describe.each([["GUEST", false], ["MEMBER", true]] as const)("for the type %s", (type, may) => {
  beforeEach(() => { role = type; });

  it("the bars of the timeline", async () => {
    await show(<ProjectGate projectId="p1"><TimelinePage params={routeParams({ projectId: "p1" })} /></ProjectGate>);
    const bar = await screen.findByTitle(/^Plan the launch event \|/);
    await waitFor(() => expect(bar.style.cursor).toBe(may ? "grab" : "pointer"));
    expect(bar.querySelectorAll(".cursor-ew-resize")).toHaveLength(may ? 2 : 0);
    fireEvent.mouseDown(bar, { clientX: 0 });
    fireEvent.mouseMove(window, { clientX: 300 });
    fireEvent.mouseUp(window);
    await act(async () => {});
    expect(api.patch).toHaveBeenCalledTimes(may ? 1 : 0);
  });

  it("the start page of a project", async () => {
    capabilities = { manage_processes: may };
    await show(<ProjectGate projectId="p1"><ProjectHomePage params={routeParams({ workspaceSlug: "main", projectId: "p1" })} /></ProjectGate>);
    expect(await screen.findByText(/^Deadline/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Settings") !== null).toBe(may));
    expect(screen.getByText(/^Deadline/).closest("a") !== null).toBe(may);
    await waitFor(() => expect(screen.queryByText("Mark as process") !== null).toBe(may));
  });

  it.each(["project", "base_table"])("an embedded %s that the page lets people edit", async (sourceType) => {
    await show(<EditMode sourceType={sourceType} setting="editable" />);
    // Read only is also what stands there before anything is known, so the answer about the person comes first.
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/workspaces/w1/my-capabilities"));
    await act(async () => { await Promise.all(api.get.mock.results.map((result) => result.value)); });
    await waitFor(() => expect(screen.getByText(/^mode/).textContent).toBe(may ? "mode editable" : "mode readonly"));
  });
});

it.each([[true, "mode editable"], [false, "mode readonly"]])("the steps of an embedded routine need the right to manage routines: %s", async (may, mode) => {
  capabilities = { manage_routines: may };
  await show(<EditMode sourceType="routine" setting="editable" />);
  await waitFor(() => expect(screen.getByText(/^mode/).textContent).toBe(mode));
});

it("an embed that is read only stays so", async () => {
  role = "MEMBER";
  await show(<EditMode sourceType="project" setting={undefined} />);
  expect(screen.getByText("mode readonly")).toBeTruthy();
  expect(api.get).not.toHaveBeenCalled();
});

it("a member without the right to processes cannot mark the project as one", async () => {
  role = "MEMBER";
  await show(<ProjectGate projectId="p1"><ProjectHomePage params={routeParams({ workspaceSlug: "main", projectId: "p1" })} /></ProjectGate>);
  expect(await screen.findByText("Settings")).toBeTruthy();
  expect(screen.queryByText("Mark as process")).toBeNull();
});

it("the list of all tasks asks for each workspace, and says when a task was not completed", async () => {
  api.patch.mockRejectedValue(new ApiError("FORBIDDEN", "Insufficient permissions", 403));
  await show(<TasksPage />);
  expect(await screen.findByText("Task one")).toBeTruthy();
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Complete task" })).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Complete task" }));
  expect(await screen.findByText("Insufficient permissions")).toBeTruthy();
  expect(api.patch).toHaveBeenCalledWith("/tasks/two", { status: "done" });
});

it("a role that changes no tasks completes none: list of all tasks and My Work (spec 088)", async () => {
  role = "MEMBER";
  capabilities = { edit_tasks: "none" };
  await show(<TasksPage />);
  expect(await screen.findByText("Task one")).toBeTruthy();
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Complete task" })).toHaveLength(1));
  cleanup();

  const answers = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (path: string) =>
    path === "/workspaces/w1/work-feed"
      ? { items: [{ id: "a", type: "task", title: "Plan", parentName: "Launch", parentHref: "", status: "ready", dueAt: null, priority: "NONE", completeAction: "/tasks/a" }] }
      : answers(path),
  );
  searchParams = "tab=items";
  await show(<WorkPage params={routeParams({ workspaceSlug: "main" })} />);
  expect(await screen.findByRole("link", { name: "Open" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Complete" })).toBeNull();
});

it("a new project of mine is mine at once", async () => {
  function Creates() {
    useMyCapabilities("w1");
    const create = useCreateProject("w1");
    return <button onClick={() => create.mutate({ name: "New" })}>Make</button>;
  }
  await show(<Creates />);
  const asked = () => api.get.mock.calls.filter(([path]) => path === "/workspaces/w1/my-capabilities").length;
  await waitFor(() => expect(asked()).toBe(1));
  fireEvent.click(screen.getByText("Make"));
  await waitFor(() => expect(asked()).toBe(2));
});

it.each([["none", false], ["own", true], ["workspace", true]] as const)("a role that shows projects: %s, may create them: %s", async (scope, may) => {
  capabilities = { create_projects: true, view_projects: scope };
  function Asks() {
    const caps = useMyCapabilities("w1");
    return caps.isSuccess ? <p>{caps.mayCreateProjects ? "yes" : "no"}</p> : null;
  }
  await show(<Asks />);
  expect(await screen.findByText(may ? "yes" : "no")).toBeTruthy();
});

it("a double click deletes a team once", async () => {
  role = "MEMBER";
  capabilities = { manage_teams: true };
  api.delete.mockReturnValue(new Promise(() => {}));
  await show(<TeamList workspaceId="w1" workspaceSlug="main" />);
  const card = (await screen.findByText("Sales")).closest(".group")!;
  fireEvent.click(card.querySelector("button")!);
  fireEvent.click(await screen.findByText(/Delete/));
  const yes = await screen.findByRole<HTMLButtonElement>("button", { name: "Delete" });
  fireEvent.click(yes);
  await waitFor(() => expect(yes.disabled).toBe(true));
  fireEvent.click(yes);
  expect(api.delete).toHaveBeenCalledTimes(1);
});
