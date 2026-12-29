// @vitest-environment jsdom
/** Spec 088: the screens give the answer of the server, for each reach of each right, and allow what they cannot know. */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { rightsAnswer } from "../../__tests__/work-rights";
import { api } from "../../lib/api-client";
import { useWorkRights, workRightsOf, type TaskOwners } from "../useWorkRights";

vi.mock("../../lib/api-client", () => ({ api: { get: vi.fn() } }));

const rights = (caps: Parameters<typeof rightsAnswer>[0], more = {}) => workRightsOf(rightsAnswer(caps, more), "me");
const task = (creatorId: string | null | undefined, assigneeId: string | null | undefined, more: Partial<TaskOwners> = {}): TaskOwners => ({ creatorId, assigneeId, parentTaskId: null, ...more });

describe("editing a task", () => {
  it.each([
    ["workspace", [true, true, true, true]],
    ["team", [true, true, true, false]],
    ["own", [true, true, false, false]],
    ["none", [false, false, false, false]],
  ] as const)("%s: mine, given to me, a teammate's, a stranger's", (scope, expected) => {
    const { mayEditTask } = rights({ edit_tasks: scope }, { teammateIds: ["mate"] });
    const asked = [task("me", null), task("x", "me"), task("mate", null), task("x", "y")];
    expect(asked.map((one) => mayEditTask(one).allowed)).toEqual(expected);
  });

  it("says why, in the words of the server", () => {
    expect(rights({ edit_tasks: "own" }).mayEditTask(task("x", "y")).reason).toBe("Your role allows editing only your own tasks.");
    expect(rights({ edit_tasks: "none" }).mayEditTask(task("me", "me")).reason).toBe("Your role does not include editing tasks.");
  });

  it("a step below a task that is mine to do, however deep", () => {
    const { mayEditTask } = rights({ edit_tasks: "own" });
    const among = new Map([["top", task("x", "me")], ["middle", task("x", "y", { parentTaskId: "top" })], ["other", task("x", "y")]]);
    expect(mayEditTask(task("x", null, { parentTaskId: "middle" }), among).allowed).toBe(true);
    expect(mayEditTask(task("x", null, { parentTaskId: "other" }), among).allowed).toBe(false);
    expect(mayEditTask(task("x", null, { parentTaskId: "p", aboveAssigneeIds: ["me"] })).allowed).toBe(true);
    expect(mayEditTask(task("x", null, { parentTaskId: "p", aboveAssigneeIds: ["y"] })).allowed).toBe(false);
  });

  it("leaves to the server what the screen does not know", () => {
    const { mayEditTask, mayDeleteTask } = rights({ edit_tasks: "own", delete_tasks: "own" });
    expect(mayEditTask(task(undefined, "y")).allowed).toBe(true);
    expect(mayEditTask(task("x", null, { parentTaskId: "not loaded" }), new Map()).allowed).toBe(true);
    expect(mayDeleteTask({ assigneeId: "me" }).allowed).toBe(true);
  });
});

it("deleting a task asks for its maker, not for the assignee", () => {
  const { mayDeleteTask } = rights({ delete_tasks: "own" });
  expect([mayDeleteTask(task("me", null)).allowed, mayDeleteTask(task("x", "me")).allowed]).toEqual([true, false]);
});

it("projects and sections follow the owners of the project", () => {
  const more = { teammateIds: ["mate"], myProjectIds: ["mine"], teamProjectIds: ["mates"] };
  const may = rights({ edit_projects: "own", delete_projects: "none", manage_sections: "team" }, more);
  expect(["mine", "mates", "other"].map((id) => may.mayEditProject(id).allowed)).toEqual([true, false, false]);
  expect(["mine", "mates", "other"].map((id) => may.mayDeleteProject(id).allowed)).toEqual([false, false, false]);
  expect(["mine", "mates", "other"].map((id) => may.mayManageSections(id).allowed)).toEqual([true, true, false]);
});

it("choosing tasks needs a right to edit or to delete", () => {
  expect(rights({ edit_tasks: "none", delete_tasks: "own" }).mayChooseTasks).toBe(true);
  expect(rights({ edit_tasks: "none", delete_tasks: "none" }).mayChooseTasks).toBe(false);
});

it("a guest may nothing, whatever a role adds; before the answer everything is allowed", () => {
  const guest = rights({}, { isGuest: true });
  expect([guest.mayCreateTask.allowed, guest.mayEditTask(task("me", "me")).allowed, guest.mayManageSections("p").allowed]).toEqual([false, false, false]);
  expect(workRightsOf(undefined, "me").mayEditTask(task("x", "y")).allowed).toBe(true);
  expect(workRightsOf(rightsAnswer({ edit_tasks: "own" }), undefined).mayEditTask(task("x", "y")).allowed).toBe(true);
});

it("stays the same object until the rights change, and asks the server once", async () => {
  let scope: "own" | "workspace" = "own";
  vi.mocked(api.get).mockImplementation(async (path: string) => (path === "/users/me" ? { id: "me" } : rightsAnswer({ edit_tasks: scope })));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, rerender } = renderHook(() => useWorkRights("w1"), { wrapper });
  await waitFor(() => expect(result.current.mayEditTask(task("x", "y")).allowed).toBe(false));
  const first = result.current;
  rerender();
  await act(async () => { await client.invalidateQueries({ queryKey: ["myCapabilities"] }); });
  expect(result.current).toBe(first);
  scope = "workspace";
  await act(async () => { await client.invalidateQueries({ queryKey: ["myCapabilities"] }); });
  await waitFor(() => expect(result.current.mayEditTask(task("x", "y")).allowed).toBe(true));
  expect(vi.mocked(api.get).mock.calls.filter(([path]) => path.endsWith("/my-capabilities"))).toHaveLength(3);
});
