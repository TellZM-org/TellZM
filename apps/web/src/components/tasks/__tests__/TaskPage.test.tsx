// @vitest-environment jsdom
/** Spec 086 T045, T046: one address for a task; somebody who has only the task gets it alone, without the project. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>(), push: vi.fn(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  usePathname: () => "/acme/ws/tasks/t1",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ workspaceSlug: "ws", taskId: "t1" }),
}));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "acme" }));
vi.mock("../../blocks/TiptapEditor", () => ({ TiptapEditor: () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: (path: string) => mocks.get(path) } };
});

import { ApiError } from "../../../lib/api-client";
import { ToastProvider } from "../../ui/Toast";
import { TaskPage } from "../TaskPage";

const TASK = {
  id: "t1", title: "Check the offer", status: "waiting_for_client", priority: "HIGH", sectionId: "s1", subSectionId: null,
  projectId: "p1", workspaceId: "w1", assigneeId: null, assignee: null, dueDate: null, sortOrder: 1, description: null,
  project: {
    id: "p1", name: "Budget 2027", processTemplateId: null,
    fields: [{ id: "f1", name: "Cost centre", type: "TEXT", config: null, sortOrder: 0, isRequired: false }],
    statuses: [{ value: "todo", label: "To do" }, { value: "waiting_for_client", label: "Waiting for client" }],
  },
  subtasks: [{ id: "t2", title: "Ask the supplier", status: "todo" }],
  links: [{ id: "l1", linkType: "BLOCKS", closed: true }],
  linkedFrom: [{ id: "l2", linkType: "BLOCKS", source: { id: "t3", title: "Offer received" } }],
};

function show(answer: () => Promise<unknown>) {
  mocks.get.mockImplementation((path) => {
    if (path === "/tasks/t1") return answer();
    return Promise.resolve(path.endsWith("/time-entries") ? { entries: [] } : []);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider><TaskPage workspaceSlug="ws" taskId="t1" /></ToastProvider>
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the address of a task", () => {
  it("leads to the board for somebody who can open the project", async () => {
    show(() => Promise.resolve({ ...TASK, access: "project" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/acme/ws/projects/p1/board?taskId=t1"));
    expect(screen.queryByText("Check the offer")).toBeNull();
  });

  it("shows the task alone to somebody who has only the task", async () => {
    show(() => Promise.resolve({ ...TASK, access: "assignment" }));
    expect(await screen.findByText("Check the offer")).toBeTruthy();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(screen.getByText("Budget 2027").closest("a")).toBeNull();
    expect(screen.getByText("Waiting for client")).toBeTruthy();
    expect(screen.getByText("Cost centre")).toBeTruthy();
    // Nothing that belongs to the project.
    expect(screen.queryByText("No section")).toBeNull();
    expect(screen.queryByText("Add field")).toBeNull();
    expect(mocks.get.mock.calls.map(([path]) => path).filter((path) => path.startsWith("/projects/"))).toEqual([]);
  });

  it("shows a relation to a closed task without a button, and opens subtasks and open relations at their own address", async () => {
    show(() => Promise.resolve({ ...TASK, access: "assignment" }));
    expect((await screen.findByText("A task in a project you cannot open")).closest("button")).toBeNull();
    fireEvent.click(screen.getByText("Ask the supplier"));
    fireEvent.click(screen.getByText("Offer received"));
    expect(mocks.push.mock.calls).toEqual([["/acme/ws/tasks/t2"], ["/acme/ws/tasks/t3"]]);
  });

  it.each([403, 404])("explains a task that is closed or gone with the same text (%i)", async (status) => {
    show(() => Promise.reject(new ApiError("NOT_FOUND", "Task not found", status)));
    expect(await screen.findByText("This task is not available")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to My Work" }).getAttribute("href")).toBe("/acme/ws/work");
  });

  it("takes the task away when it closes while it is open", async () => {
    const client = show(() => Promise.resolve({ ...TASK, access: "assignment" }));
    await screen.findByText("Check the offer");
    mocks.get.mockRejectedValue(new ApiError("NOT_FOUND", "Task not found", 404));
    await client.invalidateQueries({ queryKey: ["task", "t1"] });
    expect(await screen.findByText("This task is not available")).toBeTruthy();
    expect(screen.queryByText("Check the offer")).toBeNull();
  });

  it("does not call a lost connection a closed task", async () => {
    show(() => Promise.reject(new Error("offline")));
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
  });
});
