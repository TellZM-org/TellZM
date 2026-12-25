// @vitest-environment jsdom
/** Spec 086 T065, FR-015: a guest views a project and its tasks, and finds nothing there that would change them. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/ws/projects/p1/board",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ workspaceSlug: "ws", projectId: "p1" }),
}));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("../../blocks/TiptapEditor", () => ({
  TiptapEditor: ({ editable = true }: { editable?: boolean }) => <div data-testid="editor">{editable ? "can be edited" : "read only"}</div>,
}));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: (path: string) => mocks.get(path) } };
});

import { KanbanBoard } from "../../kanban/KanbanBoard";
import { ListView } from "../../list/ListView";
import type { TaskDetailData } from "../../../hooks/useTasks";
import { TaskDetail } from "../../tasks/TaskDetail";
import { ToastProvider } from "../../ui/Toast";
import { ProjectGate } from "../ProjectUnavailable";

const FIELD = { id: "f1", name: "Cost centre", type: "TEXT", config: null, sortOrder: 0, isRequired: false };
const TASK: TaskDetailData & Record<string, unknown> = {
  id: "t1", title: "Check the offer", status: "in_progress", priority: "HIGH", sectionId: "s1", subSectionId: null, projectId: "p1",
  workspaceId: "w1", assigneeId: "l", assignee: { id: "l", name: "Lena", email: "l@example.test", avatarUrl: null }, dueDate: null, startDate: null, sortOrder: 1, description: null,
  parentTaskId: null, tags: [], customValues: [{ customFieldId: "f1", value: "4711" }], _count: { subtasks: 0, checklistItems: 1 },
  checklistItems: [{ id: "c1", title: "Call them", isCompleted: false, isRecurring: false, sortOrder: 1 }],
  subtasks: [{ id: "t2", title: "Ask the supplier", status: "todo" }],
  links: [{ id: "l1", linkType: "BLOCKS", target: { id: "t3", title: "Offer received" } }],
  linkedFrom: [],
};
const FILE = { id: "a1", name: "offer.pdf", url: "/uploads/offer.pdf", mimeType: "application/pdf", sizeBytes: 5 };

let role: string;
beforeEach(() => {
  localStorage.clear();
  // Files are read with fetch.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: [FILE] }))));
  mocks.get.mockReset().mockImplementation(async (path) => {
    const route = path.split("?")[0]!;
    if (route === "/users/me") return { id: "me", name: "Me" };
    if (route === "/workspaces") return [{ id: "w1", slug: "ws", name: "Work" }];
    if (route === "/workspaces/w1/members") {
      const user = (id: string, name: string) => ({ id, userId: id, status: "active", user: { id, name, email: `${id}@example.test` } });
      return [{ ...user("me", "Me"), role }, { ...user("l", "Lena"), role: "MEMBER" }];
    }
    if (route === "/projects/p1") return { id: "p1", name: "Offers", workspaceId: "w1" };
    if (route === "/projects/p1/sections") return [{ id: "s1", name: "Doing", color: null, parentSectionId: null, sortOrder: 1 }];
    if (route === "/projects/p1/tasks") return [TASK];
    if (route === "/projects/p1/custom-fields") return [FIELD];
    if (route === "/tasks/t1") return TASK;
    if (route === "/tasks/t1/attachments") return [FILE];
    if (route === "/tasks/t1/comments") return [{ id: "k1", body: "Looks good", createdAt: "2026-12-01T10:00:00Z", isEdited: false, author: { id: "me", name: "Me" } }];
    if (route === "/tasks/t1/time-entries") return { totalMinutes: 5, byUser: [], entries: [{ id: "e1", taskId: "t1", userId: "l", duration: 5, description: "Call", createdAt: "2026-12-01T10:00:00Z", user: { id: "l", name: "Lena" } }] };
    return [];
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
}
/** What a person can use on the screen, by the words on it. */
const controls = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]):not([type=file]), select:not([disabled]), textarea:not([disabled]), [draggable=true]")].map(
    (el) => el.getAttribute("aria-label") ?? el.getAttribute("title") ?? el.getAttribute("placeholder") ?? (el.textContent?.trim() || el.tagName),
  );
const detail = <TaskDetail task={TASK} onOpenTask={vi.fn()} onClose={vi.fn()} />;
const inProject = (ui: React.ReactNode) => <ProjectGate projectId="p1">{ui}</ProjectGate>;

describe("a guest", () => {
  beforeEach(() => { role = "GUEST"; });

  it("reads everything of a task, and can only follow it, open others and look at files", async () => {
    const { container } = show(detail);
    await waitFor(() => expect(screen.getByTestId("editor").textContent).toBe("read only"));
    for (const text of ["Check the offer", "In Progress", "High", "Call them", "Ask the supplier", "Offer received", "Cost centre", "4711", "offer.pdf", "Looks good", "Call"]) {
      expect((await screen.findAllByText(text)).length, text).toBeGreaterThan(0);
    }
    expect(screen.getAllByText("Lena").length).toBeGreaterThan(0);
    expect(controls(container)).toEqual([
      "Subtasks(1)", "Ask the supplier", "Offer received", "Custom Fields (1)", "Follow", "Comments (1)", "Activity",
    ]);
  });

  it("gets a board without anything to add, select or move", async () => {
    const { container } = show(inProject(<KanbanBoard projectId="p1" workspaceSlug="ws" />));
    await screen.findByText("Check the offer");
    await waitFor(() => expect(screen.queryByText("Select")).toBeNull());
    expect(screen.queryByText("Add section")).toBeNull();
    expect(container.querySelector("[aria-label^='Drag']")).toBeNull();
    expect(container.querySelector(".cursor-grab")).toBeNull();
  });

  it("gets a list without anything to add, select, rename or move", async () => {
    const { container } = show(inProject(<ListView projectId="p1" />));
    await screen.findByText("Check the offer");
    await waitFor(() => expect(screen.queryByText("Add section")).toBeNull());
    expect(screen.queryByText("+ Add task")).toBeNull();
    expect(container.querySelector("input[type=checkbox]:not([disabled])")).toBeNull();
    expect(container.querySelector("input[type=date]:not([disabled])")).toBeNull();
    expect(container.querySelector(".cursor-grab")).toBeNull();
  });
});

describe("a member", () => {
  beforeEach(() => { role = "MEMBER"; });

  it("keeps every way to change a task, the board and the list", async () => {
    const task = show(detail);
    await screen.findByText("Looks good");
    expect(screen.getByTestId("editor").textContent).toBe("can be edited");
    expect(controls(task.container)).toEqual(expect.arrayContaining(["Add item", "Add subtask", "Add", "Start Timer", "Upload", "Add field"]));
    cleanup();
    show(inProject(<KanbanBoard projectId="p1" workspaceSlug="ws" />));
    await screen.findByText("Check the offer");
    expect(screen.getByText("Select")).toBeTruthy();
    expect(screen.getByText("Add section")).toBeTruthy();
    cleanup();
    show(inProject(<ListView projectId="p1" />));
    await screen.findByText("Check the offer");
    expect(screen.getByText("Add section")).toBeTruthy();
    expect(screen.getByText("+ Add task")).toBeTruthy();
  });
});
