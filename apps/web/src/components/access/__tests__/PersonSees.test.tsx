// @vitest-environment jsdom
/** Spec 086 T061, T068: whoever chooses a person sees what that person will see of the project. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProjectPerson } from "@axon/shared-types";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../../../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api-client")>()),
  api,
}));

import { useUpdateTask } from "../../../hooks/useTasks";
import { ApiError } from "../../../lib/api-client";
import { BulkActionBar } from "../../list/BulkActionBar";
import { CommentThread } from "../../tasks/CommentThread";
import { MemberPicker } from "../../ui/MemberPicker";
import { ToastProvider } from "../../ui/Toast";
import { AlsoSeeProject } from "../AlsoSeeProject";
import { personNote } from "../PersonSees";

const person = (userId: string, name: string, over: Partial<ProjectPerson> = {}): ProjectPerson => ({
  userId, name, avatarUrl: null, sees: "project", because: ["role"], canBeAssigned: true, ...over,
});
const PEOPLE = [
  person("all", "Ada"),
  person("task", "Tom", { sees: "assigned_tasks_only", because: [] }),
  person("none", "Nils", { sees: "nothing", because: [], canBeAssigned: false }),
];
const MEMBERS = PEOPLE.map(({ userId, name }) => ({ userId, name, avatarUrl: null }));

let myRole = "ADMIN";
let capabilities: Record<string, unknown> = {};
beforeEach(() => {
  myRole = "ADMIN";
  capabilities = { manage_members: true };
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue([]));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/users/me") return { id: "me" };
    if (path === "/projects/p1/people") return PEOPLE;
    if (path === "/workspaces/w1/members") {
      const user = (id: string, name: string) => ({ userId: id, isActive: true, user: { id, name, email: `${id}@example.test` } });
      return [{ ...user("me", "Me"), role: myRole }, ...PEOPLE.map((p) => ({ ...user(p.userId, p.name ?? ""), role: "MEMBER" }))];
    }
    if (path.endsWith("/my-capabilities")) return { capabilities };
    return [];
  });
});
afterEach(cleanup);

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
}
const row = (name: string) => screen.getByText(name).closest("li")!;

describe("choosing an assignee", () => {
  const picker = (onChange = vi.fn(), projectId: string | undefined = "p1") => {
    show(<MemberPicker members={MEMBERS} value={null} onChange={onChange} projectId={projectId} workspaceId="w1" />);
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    return onChange;
  };

  it("says who will see only this task, and does not take somebody who sees no projects", async () => {
    const onChange = picker();
    await screen.findByText("Will see only this task");
    expect(within(row("Ada")).getAllByRole("button")).toHaveLength(1);
    const nils = within(row("Nils")).getByRole("button");
    expect(nils.getAttribute("aria-disabled")).toBe("true");
    expect(nils.textContent).toContain("Cannot see projects");
    fireEvent.click(nils);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(row("Tom")).getAllByRole("button")[0]!);
    expect(onChange).toHaveBeenCalledWith("task");
  });

  it("offers to add the person to the project, without choosing them", async () => {
    const onChange = picker();
    fireEvent.click(await screen.findByRole("button", { name: "Add Tom to the project" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/projects/p1/members", { userId: "task", role: "MEMBER" }));
    expect(await screen.findByText("Tom was added to the project")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add Nils to the project" })).toBeNull();
  });

  it.each(["ADMIN", "MEMBER", "GUEST"])("offers it only to people who may manage the project's members (%s)", async (role) => {
    myRole = role;
    capabilities = {};
    picker();
    await screen.findByText("Will see only this task");
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/projects/p1/members"));
    expect(screen.queryByText("Add to project")).toBeNull();
  });

  it("asks nothing about a project that is closed to the person who chooses", async () => {
    show(<MemberPicker members={MEMBERS} value={null} onChange={vi.fn()} projectId={undefined} workspaceId="w1" defaultOpen />);
    expect(await screen.findByText("Nils")).toBeTruthy();
    expect(api.get.mock.calls.filter(([path]) => String(path).startsWith("/projects/"))).toEqual([]);
  });

  it("works for several tasks at once", async () => {
    const onAssign = vi.fn();
    const members = MEMBERS.map(({ userId, name }) => ({ userId, user: { id: userId, name, email: "" } }));
    show(<BulkActionBar selectedCount={3} members={members} projectId="p1" workspaceId="w1" mayEdit={{ allowed: true }} mayDelete={{ allowed: true }} isRunning={false} onAssign={onAssign} onSetStatus={vi.fn()} onSetPriority={vi.fn()} onDelete={vi.fn()} onClear={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));
    expect(await screen.findByText("Will see only these tasks")).toBeTruthy();
    fireEvent.click(within(row("Nils")).getByRole("button"));
    expect(onAssign).not.toHaveBeenCalled();
  });

  it("says why when the server refuses the person", async () => {
    api.patch.mockRejectedValue(new ApiError("ASSIGNEE_CANNOT_SEE", "The role of this person shows no projects", 422));
    function Change() {
      const update = useUpdateTask();
      return <button type="button" onClick={() => update.mutate({ taskId: "t1", data: { assigneeId: "none" } })}>Go</button>;
    }
    show(<Change />);
    fireEvent.click(screen.getByText("Go"));
    expect(await screen.findByText("The role of this person shows no projects")).toBeTruthy();
  });

  it("has words for every case", () => {
    expect(personNote(undefined, "task")).toBeNull();
    expect(personNote(PEOPLE[0], "mention")).toBeNull();
    expect(personNote(person("x", "X", { because: ["grant"], canBeAssigned: false }), "task")).toBe("Cannot be given tasks");
    expect(personNote(PEOPLE[1], "section")).toBe("Cannot see this project");
    expect(personNote(PEOPLE[1], "mention")).toBe("Sees only tasks assigned to them");
  });
});

describe("mentions", () => {
  it("marks people in the list, and says after the comment who was not told", async () => {
    api.post.mockImplementation(async (path: string) => (path === "/tasks/t1/comments" ? { notTold: [{ id: "task", name: "Tom" }, { id: "none", name: "Nils" }] } : {}));
    show(<CommentThread taskId="t1" workspaceId="w1" projectId="p1" activity={[]} currentUserId="me" />);
    const field = await screen.findByPlaceholderText(/Write a comment/);
    fireEvent.change(field, { target: { value: "@t", selectionStart: 2 } });
    expect((await screen.findByRole("option", { name: /Sees only tasks assigned to them/ })).textContent).toContain("Tom");
    fireEvent.change(field, { target: { value: "Hello", selectionStart: 5 } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(await screen.findByText(/Tom and Nils were not told, because they cannot open this task/)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Add Tom to the project" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add Nils to the project" })).toBeNull();
  });
});

describe("the members of a project", () => {
  it("says how many more people see it, and names them with the reason on request", () => {
    const people = [person("m", "Mia", { because: ["member", "role"] }), person("o", "Olaf", { because: ["owner"] }), person("g", "Gita", { because: ["team", "grant"] }), PEOPLE[1]!];
    show(<AlsoSeeProject people={people} memberIds={new Set(["m"])} />);
    const button = screen.getByRole("button", { name: "2 more people see this project" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    fireEvent.click(button);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Olaf: owns the workspace",
      "Gita: a teammate is a member of the project, it was shared with them or their team",
    ]);
  });

  it("says nothing when nobody else sees it", () => {
    show(<AlsoSeeProject people={[PEOPLE[1]!]} memberIds={new Set()} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
