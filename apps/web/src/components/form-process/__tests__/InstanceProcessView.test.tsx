import type { ComponentProps } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/api-client";
import { ToastProvider } from "../../ui/Toast";
import { InstanceProcessView } from "../instance/InstanceProcessView";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));
vi.mock("../../../lib/api-client", async (original) => ({ ...(await original<object>()), api }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "home" }) }));

const instance: ComponentProps<typeof InstanceProcessView>["instance"] = {
  id: "i1", workspaceId: "w1", templateName: "Order", status: "ACTIVE", activeNodeRefs: ["check"], completedNodes: [],
  nodes: [{ ref: "check", label: "Check", nodeType: "form", formId: "f1" }] as never,
  nodeStates: [{ ref: "check", status: "active", assigneeId: "olga", currentRevision: 1 }] as never,
};
const form = { id: "f1", name: "Check", layout: [], fields: [{ key: "note", type: "text", label: "Note", required: true }] };

/** The requests that changed something, in their order. */
let sent: unknown[];
let capabilities: Record<string, string>;
let tasks: unknown[];

beforeEach(() => {
  sent = [];
  capabilities = {};
  tasks = [];
  api.get.mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith("/forms/")) return form;
    if (path === "/users/me") return { id: "olga" };
    if (path === "/projects/p1/tasks") return tasks;
    if (path === "/projects/p1") return { id: "p1", name: "Launch", slug: "launch" };
    if (path.endsWith("/my-capabilities")) return { capabilities, personalRole: null, teamRoles: [] };
    return [];
  });
  api.patch.mockReset().mockImplementation(async (path: string, body: unknown) => void sent.push([path, body]));
  api.post.mockReset().mockImplementation(async (path: string, body: unknown) => void sent.push([path, body]));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const saved = (note: string) => ["/form-process-instances/i1/working-values", { values: { check: { note } } }];

function open(userId = "olga", more: Partial<typeof instance> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <InstanceProcessView instance={{ ...instance, ...more }} currentUserId={userId} />
    </QueryClientProvider>,
  );
}

const note = () => screen.findByLabelText(/^Note/);

function type(box: HTMLElement, text: string) {
  for (let i = 1; i <= text.length; i++) fireEvent.change(box, { target: { value: text.slice(0, i) } });
}

it("saves once, after a pause in typing", async () => {
  open();
  const box = await note();
  vi.useFakeTimers();
  type(box, "all good");
  expect(screen.getByText("Not saved")).toBeInTheDocument();
  expect(sent).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(sent).toEqual([saved("all good")]);
  expect(screen.getByText("Saved")).toBeInTheDocument();
});

it("leaving the page saves what is still waiting", async () => {
  const { unmount } = open();
  type(await note(), "left early");
  unmount();
  await waitFor(() => expect(sent).toEqual([saved("left early")]));
});

it("a stage without buttons of its own can be completed, and what was typed goes first", async () => {
  open();
  type(await note(), "done");
  fireEvent.click(await screen.findByRole("button", { name: "Complete stage" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]).toEqual(saved("done"));
  expect(sent[1]).toEqual(["/form-process-instances/i1/actions/request", expect.objectContaining({ nodeRef: "check" })]);
});

it("a refusal says what is missing and marks it, until it is filled in", async () => {
  api.post.mockRejectedValue(new ApiError("VALIDATION", "Please fill in first: Note", 400, { fields: ["note"] }));
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Complete stage" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Please fill in first: Note");
  expect(screen.getByText("Please fill in")).toBeInTheDocument();
  type(await note(), "x");
  expect(screen.queryByText("Please fill in")).toBeNull();
});

it("only those who may act on the stage get its buttons", async () => {
  capabilities = { act_on_process_stages: "own" };
  open("ben");
  await note();
  expect(screen.queryByRole("button", { name: "Complete stage" })).toBeNull();
  cleanup();
  capabilities = { act_on_process_stages: "workspace" };
  open("ben");
  expect(await screen.findByRole("button", { name: "Complete stage" })).toBeInTheDocument();
});

it("a rejected process says why, and only who started it can resume it", async () => {
  const rejected = {
    status: "REJECTED",
    triggeredBy: { id: "ben", name: "Ben", email: "ben@test.local" },
    transitionLog: [{ kind: "action", actionType: "reject", byUserId: "olga", firedAt: "2026-12-01T10:00:00.000Z", reason: "Wrong size" }],
  };
  open("olga", rejected);
  expect(await screen.findByText("Wrong size")).toBeInTheDocument();
  await note();
  expect(screen.queryByRole("button", { name: /Resume|Complete stage/ })).toBeNull();
  cleanup();
  open("ben", rejected);
  fireEvent.click(await screen.findByRole("button", { name: "Resume process" }));
  await waitFor(() => expect(sent[0]).toEqual(["/form-process-instances/i1/resume", undefined]));
});

it.each([
  ["in a project the person cannot open", { projectClosed: true }, /in a project you cannot open/, /not yet spawned/],
  ["whose project does not exist yet", {}, /not yet spawned/, /you cannot open/],
])("a stage %s says so", async (_name, state, shown, absent) => {
  open("olga", {
    nodes: [{ ref: "check", label: "Check", nodeType: "project_step" }] as never,
    nodeStates: [{ ref: "check", status: "active", assigneeId: "olga", currentRevision: 1, spawnedProjectId: null, ...state }] as never,
  });
  expect(await screen.findByText(shown)).toBeInTheDocument();
  expect(screen.queryByText(absent)).toBeNull();
});

it("a task of the stage's project is completed by who may change it, and a refusal is said (spec 088)", async () => {
  capabilities = { edit_tasks: "own" };
  const task = (id: string, creatorId: string) => ({ id, title: `Task ${id}`, status: "todo", priority: "NONE", assigneeId: null, creatorId, parentTaskId: null, dueDate: null });
  tasks = [task("mine", "olga"), task("theirs", "ben")];
  api.patch.mockRejectedValue(new ApiError("FORBIDDEN", "Not today", 403));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <InstanceProcessView
          instance={{
            ...instance,
            nodes: [{ ref: "check", label: "Check", nodeType: "project_step" }] as never,
            nodeStates: [{ ref: "check", status: "active", assigneeId: "olga", currentRevision: 1, spawnedProjectId: "p1" }] as never,
          }}
          currentUserId="olga"
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await screen.findByText("Task theirs");
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Complete" })).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Complete" }));
  expect(await screen.findByText("Not today")).toBeInTheDocument();
  expect(api.patch).toHaveBeenCalledWith("/tasks/mine", { status: "done" });
});
