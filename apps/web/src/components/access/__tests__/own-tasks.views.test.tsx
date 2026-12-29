// @vitest-environment jsdom
/** Spec 088: board, list, table, timeline and section panel for a member who changes only their own tasks. */
import { Suspense } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { refusalText, type CapabilityValue } from "@axon/shared-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.push }),
  usePathname: () => "/ws/projects/p1/board",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ workspaceSlug: "ws", projectId: "p1" }),
}));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: mocks.get, patch: mocks.patch, post: mocks.post } };
});

import TableView from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/table/page";
import TimelinePage from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/timeline/page";
import { routeParams } from "../../../__tests__/route-params";
import { rightsAnswer } from "../../../__tests__/work-rights";
import { ApiError } from "../../../lib/api-client";
import { KanbanBoard } from "../../kanban/KanbanBoard";
import { ListView } from "../../list/ListView";
import { SectionDetailPanel } from "../../sections/SectionDetailPanel";
import { ToastProvider } from "../../ui/Toast";
import { ProjectGate } from "../ProjectUnavailable";

const REASON = "Your role allows editing only your own tasks.";
const today = new Date().toISOString();
const task = (id: string, title: string, more = {}) => ({
  id, title, status: "todo", priority: "LOW", sectionId: "s1", subSectionId: null, projectId: "p1", workspaceId: "w1", parentTaskId: null,
  creatorId: "l", assigneeId: "l", assignee: { id: "l", name: "Lena", email: "l@example.test" }, startDate: null, dueDate: today, sortOrder: 1,
  tags: [], customValues: [], _count: { subtasks: 0, checklistItems: 0 }, ...more,
});
const TASKS = [
  task("t1", "Lena's task"),
  task("t2", "My task", { creatorId: "me", sortOrder: 2 }),
  task("t3", "Given to me", { assigneeId: "me", sortOrder: 3 }),
  task("t4", "Step below", { parentTaskId: "t3", sortOrder: 4 }),
];
const SECTION = {
  id: "s1", name: "Doing", color: null, isMilestone: false, parentSectionId: null, sortOrder: 1, description: "What we do now",
  assigneeId: "l", dueDate: null, startDate: null, estimateMinutes: null, teamId: null, _count: { tasks: 4 },
};
const VIEW = { id: "v1", type: "BOARD", config: {} };

let rights: Record<string, CapabilityValue>;
beforeEach(() => {
  rights = { edit_tasks: "own", delete_tasks: "none", manage_sections: "none", edit_projects: "none" };
  localStorage.clear();
  mocks.push.mockReset();
  mocks.patch.mockReset().mockResolvedValue({});
  mocks.post.mockReset().mockResolvedValue({});
  mocks.get.mockReset().mockImplementation(async (path) => {
    const route = path.split("?")[0]!;
    if (route === "/users/me") return { id: "me", name: "Me" };
    if (route === "/workspaces") return [{ id: "w1", slug: "ws", name: "Work" }];
    if (route === "/workspaces/w1/members")
      return [["me", "Me"], ["l", "Lena"]].map(([id, name]) => ({ id, userId: id, status: "active", role: "MEMBER", user: { id, name, email: `${id}@example.test` } }));
    if (route === "/workspaces/w1/my-capabilities") return rightsAnswer(rights);
    if (route === "/projects/p1") return { id: "p1", name: "Offers", workspaceId: "w1" };
    if (route === "/projects/p1/sections") return [SECTION];
    if (route === "/projects/p1/views") return [VIEW];
    if (route === "/projects/p1/tasks") return path.includes("includeSubtasks=true") ? TASKS : TASKS.filter((one) => !one.parentTaskId);
    if (route.endsWith("/links")) return { outgoing: [], incoming: [] };
    return [];
  });
});
afterEach(cleanup);

async function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const shown = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <Suspense>
          <ProjectGate projectId="p1">{ui}</ProjectGate>
        </Suspense>
      </ToastProvider>
    </QueryClientProvider>,
  );
  await act(async () => {});
  return shown;
}
const params = routeParams({ workspaceSlug: "ws", projectId: "p1" });
const board = <KanbanBoard projectId="p1" workspaceSlug="ws" />;
const card = async (title: string) => (await screen.findByText(title)).closest<HTMLElement>("[role=button]")!;

it("board: only own cards can be dragged; sections stay as they are; a task can be added", async () => {
  await show(board);
  await waitFor(async () => expect((await card("Lena's task")).className).not.toContain("cursor-grab"));
  for (const mine of ["My task", "Given to me"]) expect((await card(mine)).className).toContain("cursor-grab");
  expect(screen.queryByText("Add section")).toBeNull();
  expect(screen.queryByLabelText("Drag column to reorder")).toBeNull();
  expect(screen.getByLabelText("Add a task to Doing")).toBeTruthy();
});

it("board: the way of grouping stays in this browser for who may not change the project", async () => {
  await show(board);
  await waitFor(() => expect(screen.queryByText("Add section")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: /Section/ }));
  fireEvent.click(await screen.findByText("Priority"));
  expect(localStorage.getItem("board_groupBy_p1")).toBe("priority");
  expect(mocks.patch).not.toHaveBeenCalled();
  // The cards of a grouped board can be opened too.
  fireEvent.click(await card("Lena's task"));
  expect(mocks.push).toHaveBeenCalled();
});

it("board: many at once go in one request, and those left out stay chosen", async () => {
  mocks.post.mockResolvedValue({ requested: 2, processed: 1, failed: [{ taskId: "t1", code: "FORBIDDEN", message: REASON }] });
  await show(board);
  await waitFor(() => expect(screen.queryByText("Add section")).toBeNull());
  fireEvent.click(screen.getByText("Select"));
  fireEvent.click(await card("Lena's task"));
  const priority = () => screen.getByRole<HTMLButtonElement>("button", { name: "Change priority" });
  expect(priority().disabled).toBe(true);
  expect(priority().closest("[title]")?.getAttribute("title")).toBe(REASON);
  fireEvent.click(await card("My task"));
  expect(priority().disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Delete" }).disabled).toBe(true);
  fireEvent.click(priority());
  fireEvent.click(screen.getByRole("button", { name: "HIGH" }));
  expect(await screen.findByText("1 task changed. 1 was left out: your role allows editing only your own tasks.")).toBeTruthy();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(mocks.post.mock.calls[0]!.slice(0, 2)).toEqual(["/tasks/bulk", { action: "set_priority", taskIds: ["t1", "t2"], payload: { priority: "HIGH" } }]);
  expect(screen.getByText("1 selected")).toBeTruthy();
});

it("list: values on a colleague's row, cells on an own one and on a step below a task given to me", async () => {
  await show(<ListView projectId="p1" />);
  await screen.findByText("Lena's task");
  await waitFor(() => expect(screen.queryByText("Add section")).toBeNull());
  const row = (title: string) => screen.getByText(title).closest<HTMLElement>(".group.border-b")!;
  const date = (title: string) => row(title).querySelector<HTMLInputElement>("input[type=date]")!;
  expect(date("Lena's task").disabled).toBe(true);
  expect(row("Lena's task").title).toBe(REASON);
  for (const mine of ["My task", "Given to me", "Step below"]) expect(date(mine).disabled, mine).toBe(false);
  expect(screen.queryByLabelText("Drag section to reorder")).toBeNull();
  expect(screen.getByText("+ Add task")).toBeTruthy();
  // Choosing is no change; what can be done with the chosen is.
  fireEvent.click(within(row("Lena's task")).getByRole("checkbox"));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Set Status" }).disabled).toBe(true);
});

it("table: a colleague's cells open no editor, own ones do; no section can be added", async () => {
  await show(<TableView params={params} />);
  await screen.findByText("Lena's task");
  await waitFor(() => expect(screen.queryByText("Add section")).toBeNull());
  fireEvent.click(screen.getByText("Lena's task"));
  expect(screen.queryByDisplayValue("Lena's task")).toBeNull();
  fireEvent.click(screen.getByText("My task"));
  expect(screen.getByDisplayValue("My task")).toBeTruthy();
  expect(screen.getAllByLabelText("Open task")).toHaveLength(1);
  expect(screen.queryByTitle("Add milestone")).toBeNull();
  expect(screen.getAllByLabelText("Drag to reorder").filter((handle) => !handle.closest(".hidden"))).toHaveLength(3);
});

it("table: a new task and a new milestone go into the section of the row", async () => {
  rights = {};
  mocks.post.mockResolvedValue({ id: "n", name: "New milestone", color: null, isMilestone: true, parentSectionId: "s1" });
  await show(<TableView params={params} />);
  await screen.findByText("Lena's task");
  fireEvent.click(screen.getAllByTitle("Add task here")[0]!);
  fireEvent.click(screen.getByTitle("Add milestone"));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
  expect(mocks.post).toHaveBeenCalledWith("/tasks", expect.objectContaining({ sectionId: "s1" }));
  expect(mocks.post).toHaveBeenCalledWith("/projects/p1/sections", expect.objectContaining({ parentSectionId: "s1" }));
});

it("table: another section leaves the milestone, a milestone brings its section, and closing the cell changes nothing", async () => {
  rights = {};
  const base = mocks.get.getMockImplementation()!;
  const more = [{ ...SECTION, id: "s2", name: "Later" }, { ...SECTION, id: "m1", name: "First", parentSectionId: "s1" }, { ...SECTION, id: "m2", name: "Second", parentSectionId: "s2" }];
  mocks.get.mockImplementation(async (path) => {
    if (path.startsWith("/projects/p1/sections")) return [SECTION, ...more];
    if (path.startsWith("/projects/p1/tasks")) return [task("t2", "My task", { subSectionId: "m1" })];
    return base(path);
  });
  await show(<TableView params={params} />);
  const row = (await screen.findByText("My task")).closest("tr")!;
  const open = async (shown: string) => {
    fireEvent.click(within(row).getByText(shown));
    return within(row).findByRole<HTMLSelectElement>("combobox");
  };
  fireEvent.blur(await open("Doing"));
  await waitFor(() => expect(within(row).queryByRole("combobox")).toBeNull());
  expect(mocks.patch).not.toHaveBeenCalled();
  fireEvent.change(await open("Doing"), { target: { value: "s2" } });
  await waitFor(() => expect(mocks.patch).toHaveBeenLastCalledWith("/tasks/t2", { sectionId: "s2", subSectionId: null }));
  await waitFor(() => expect(within(row).queryByText("First")).toBeTruthy());
  fireEvent.change(await open("First"), { target: { value: "m2" } });
  await waitFor(() => expect(mocks.patch).toHaveBeenLastCalledWith("/tasks/t2", { subSectionId: "m2", sectionId: "s2" }));
});

it("timeline: a colleague's bar has no handles and opens the task; refused dates go back to the stored ones", async () => {
  await show(<TimelinePage params={params} />);
  const bar = (title: string) => document.querySelector<HTMLElement>(`[title^="${title} |"], [title^="${title} →"]`)!;
  await waitFor(() => expect(bar("Lena's task")).toBeTruthy());
  await waitFor(() => expect(bar("Lena's task").querySelectorAll(".cursor-ew-resize")).toHaveLength(0));
  fireEvent.click(bar("Lena's task"));
  expect(mocks.push).toHaveBeenCalled();

  expect(bar("My task").querySelectorAll(".cursor-ew-resize")).toHaveLength(2);
  const before = bar("My task").title;
  expect(before).not.toContain("|");
  mocks.patch.mockRejectedValue(new ApiError("FORBIDDEN", REASON, 403));
  fireEvent.mouseDown(bar("My task"), { clientX: 0 });
  fireEvent.mouseMove(window, { clientX: 200 });
  await act(async () => { fireEvent.mouseUp(window, { clientX: 200 }); });
  expect(mocks.patch).toHaveBeenCalled();
  expect(bar("My task").title).toBe(before);
  expect(await screen.findByText(REASON)).toBeTruthy();
});

const panel = <SectionDetailPanel section={{ ...SECTION, projectId: "p1" }} onClose={vi.fn()} />;

it("section panel: read only with the reason", async () => {
  await show(panel);
  expect((await screen.findAllByText(refusalText("manage_sections", "none"))).length).toBeGreaterThan(0);
  expect(screen.getByDisplayValue<HTMLInputElement>("Doing").readOnly).toBe(true);
  expect(screen.getByDisplayValue<HTMLTextAreaElement>("What we do now").readOnly).toBe(true);
  expect(screen.getByText("Delete section").closest(".hidden")).not.toBeNull();
});

it("section panel: a refused name goes back and says why", async () => {
  rights = {};
  mocks.patch.mockRejectedValue(new ApiError("FORBIDDEN", "Not now.", 403));
  await show(panel);
  const name = screen.getByDisplayValue<HTMLInputElement>("Doing");
  fireEvent.change(name, { target: { value: "Later" } });
  fireEvent.blur(name);
  expect(await screen.findByText("Not now.")).toBeTruthy();
  expect(name.value).toBe("Doing");
});
