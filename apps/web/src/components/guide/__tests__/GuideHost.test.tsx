// @vitest-environment jsdom
/** When the guide opens, what it does with the screen, and what it remembers. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const DAY = 86_400_000;
const world = vi.hoisted(() => ({
  path: "/ws/work",
  push: vi.fn(),
  put: vi.fn(),
  me: {} as Record<string, unknown>,
  progress: null as unknown,
  progressFails: false,
  saveFails: false,
  projects: [] as unknown[],
  role: "OWNER",
}));
vi.mock("next/navigation", () => ({ usePathname: () => world.path, useRouter: () => ({ push: world.push }) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "acme" }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  const get = async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws", name: "Work" }];
    if (path === "/users/me") return world.me;
    if (path === "/workspaces/w1/members") return [{ userId: "u1", role: world.role }];
    if (path === "/workspaces/w1/projects") return world.projects;
    if (path.endsWith("/my-capabilities")) return { capabilities: {}, teamRoles: [], hasOpenProjects: true };
    if (path === "/user-preferences/guide") {
      if (world.progressFails) throw new Error("no answer");
      return { key: "guide", value: world.progress, updatedAt: null };
    }
    return [];
  };
  const put = async (path: string, body: { value: unknown }) => {
    world.put(path, body.value);
    if (world.saveFails) throw new Error("not saved");
    world.progress = body.value;
    return { key: "guide", value: body.value, updatedAt: null };
  };
  return { ...actual, api: { ...actual.api, get, put } };
});

import { useGuideStore } from "../../../stores/guide.store";
import { useLeaveGuard } from "../../../hooks/useLeaveGuard";
import { useLayoutStore } from "../../../stores/layout.store";
import { QuestionHost } from "../../ui/QuestionDialog";
import { GuideHost } from "../GuideHost";

function Editor({ isDirty }: { isDirty: boolean }) {
  useLeaveGuard(isDirty);
  return null;
}
const show = ({ isDirty = false } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <button data-guide="help">Help</button>
      <Editor isDirty={isDirty} />
      <GuideHost />
      <QuestionHost />
    </QueryClientProvider>,
  );
  return client;
};
const moment = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
const settled = (client: QueryClient) =>
  waitFor(() => {
    expect(client.getQueryState(["userPreference", "guide"])?.status).not.toBe("pending");
    expect(client.getQueryData(["myCapabilities", "w1"])).toBeTruthy();
    expect(client.getQueryData(["me"])).toBeTruthy();
  });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

// jsdom does not have it.
Element.prototype.scrollIntoView = () => undefined;

beforeEach(() => {
  Object.assign(world, {
    path: "/ws/work", progress: null, progressFails: false, saveFails: false, projects: [], role: "OWNER",
    me: { id: "u1", createdAt: new Date(Date.now() - DAY).toISOString(), isDemoUser: false },
  });
  world.push.mockClear();
  world.put.mockClear();
  act(() => useGuideStore.setState({ view: { kind: "closed" }, welcomedUserId: null }));
  act(() => useLayoutStore.getState().setFullScreen(false));
});
afterEach(cleanup);

it("welcomes somebody new, and never again after \"Not now\"", async () => {
  const client = show();
  await screen.findByRole("dialog", { name: "Welcome to TellZM" });
  press("Not now");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(world.put.mock.calls).toEqual([["/user-preferences/guide", { welcomed: true, done: [] }]]);
  await settled(client);
  await moment();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("welcomes the visitor of each new run of the demo", async () => {
  world.me["isDemoUser"] = true;
  show();
  await screen.findByRole("dialog", { name: "Welcome to TellZM" });
  press("Not now");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  cleanup();

  // The next run, in the same tab: another visitor, who has answered nothing yet.
  Object.assign(world, { progress: null, me: { ...world.me, id: "u2" } });
  show();
  await screen.findByRole("dialog", { name: "Welcome to TellZM" });
});

it("points at Help while it welcomes, and not when somebody opens the list", async () => {
  const at = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 700, 200, 32));
  const client = show();
  await screen.findByRole("dialog", { name: "Welcome to TellZM" });
  expect(screen.getByTestId("guide-spotlight").style.top).toBe("696px");
  press("Not now");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await settled(client);
  act(() => useGuideStore.getState().openList());
  await screen.findByRole("dialog", { name: "Show me around" });
  expect(screen.queryByTestId("guide-spotlight")).toBeNull();
  at.mockRestore();
});

it.each<[string, () => void]>([
  ["has seen it", () => { world.progress = { welcomed: true, done: [] }; }],
  ["has had an account for long", () => { world.me["createdAt"] = new Date(Date.now() - 40 * DAY).toISOString(); }],
  ["is not in a workspace, but in their account", () => { world.path = "/account/data"; }],
  ["draws in full screen", () => useLayoutStore.getState().setFullScreen(true)],
  ["may have seen it, the answer is missing", () => { world.progressFails = true; }],
])("does not open by itself for somebody who %s", async (_name, prepare) => {
  act(prepare);
  const client = show();
  await settled(client);
  await moment();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("goes through a chapter: opens the screens, goes back, ticks it at the end", async () => {
  world.progress = { welcomed: true, done: ["start"] };
  const client = show();
  await settled(client);
  act(() => useGuideStore.getState().openList());
  expect(await screen.findByText(/^1 of 8 chapters done/)).toBeTruthy();
  press("Next: Projects and tasks");
  await screen.findByRole("dialog", { name: "Projects hold your tasks" });
  expect(world.push).toHaveBeenLastCalledWith("/acme/ws/projects");
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  press("Next");
  await screen.findByRole("dialog", { name: "Make a project" });
  press("Back");
  await screen.findByRole("dialog", { name: "Projects hold your tasks" });
  for (const title of ["Make a project", "The board shows how far you are", "Add a task", "The same tasks, seen another way"]) {
    press("Next");
    await screen.findByRole("dialog", { name: title });
  }
  expect(screen.getByRole("link", { name: /Who can see a project/ }).getAttribute("target")).toBe("_blank");
  press("Done");
  await screen.findByText(/^2 of 8 chapters done/);
  expect(world.put).toHaveBeenLastCalledWith("/user-preferences/guide", { welcomed: true, done: ["start", "projects"] });
});

it("shows the board of a project that has one, and stays where it is without a project", async () => {
  world.progress = { welcomed: true, done: [] };
  world.projects = [{ id: "empty", _count: { sections: 0 } }, { id: "p2", _count: { sections: 3 } }];
  const client = show();
  await settled(client);
  act(() => useGuideStore.getState().openStep("projects", 2));
  await waitFor(() => expect(world.push).toHaveBeenLastCalledWith("/acme/ws/projects/p2/board"));
  cleanup();

  world.push.mockClear();
  world.projects = [];
  const second = show();
  await waitFor(() => expect(second.getQueryData(["projects", "w1"])).toEqual([]));
  await screen.findByRole("dialog", { name: "The board shows how far you are" });
  expect(world.push).not.toHaveBeenCalled();
});

it("ends with Escape and gives the focus back to Help", async () => {
  world.progress = { welcomed: true, done: [] };
  const client = show();
  await settled(client);
  act(() => useGuideStore.getState().openStep("start", 0));
  await screen.findByRole("dialog", { name: "This is your workspace" });
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Help" })));
});

it("does not welcome twice when the answer could not be saved", async () => {
  world.saveFails = true;
  const client = show();
  await screen.findByRole("dialog", { name: "Welcome to TellZM" });
  press("Not now");
  await waitFor(() => expect(world.put).toHaveBeenCalled());
  await settled(client);
  await moment();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("saves nothing while it does not know the stored progress", async () => {
  world.progressFails = true;
  const client = show();
  await settled(client);
  act(() => useGuideStore.getState().openStep("start", 6));
  await screen.findByRole("dialog", { name: "This guide stays here" });
  press("Done");
  await screen.findByRole("dialog", { name: "Show me around" });
  fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
  await moment();
  expect(world.put).not.toHaveBeenCalled();
});

it("asks before it leaves a page with unsaved edits, and stays where it is after \"Stay\"", async () => {
  world.progress = { welcomed: true, done: ["start"] };
  const client = show({ isDirty: true });
  await settled(client);
  act(() => useGuideStore.getState().openList());
  await screen.findByRole("dialog", { name: "Show me around" });
  press("Next: Projects and tasks");
  await screen.findByText("Leave without saving?");
  press("Stay");
  await screen.findByRole("dialog", { name: "Show me around" });
  expect(world.push).not.toHaveBeenCalled();
  press("Next: Projects and tasks");
  await screen.findByText("Leave without saving?");
  press("Leave");
  await screen.findByRole("dialog", { name: "Projects hold your tasks" });
  expect(world.push).toHaveBeenLastCalledWith("/acme/ws/projects");
});
